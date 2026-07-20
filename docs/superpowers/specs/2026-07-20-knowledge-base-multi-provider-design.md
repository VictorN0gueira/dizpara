# Base de Conhecimento — Múltiplos Providers de Embeddings — Design

## Contexto

A ferramenta Base de Conhecimento (RAG), já em produção, só suporta credenciais OpenAI pra gerar embeddings. O usuário testou ao vivo e achou incompleto — quer o mesmo leque de providers já disponível no seletor "Modelo de IA" do Agente de IA (Anthropic, OpenAI, Google Gemini, Groq, OpenRouter, DeepSeek, Grok/xAI).

## Pesquisa técnica (verificada via busca, não suposição)

Nem todo provider da lista de 7 tem API de embeddings:

| Provider | Tem API de embeddings? |
|---|---|
| OpenAI | ✅ (já suportado) |
| Google Gemini | ✅ nativa |
| Groq | ✅ (`nomic-embed-text-v1_5`) |
| OpenRouter | ✅ formato compatível OpenAI, roteia pra OpenAI/Cohere/Google/Mistral |
| DeepSeek | ✅ formato compatível OpenAI |
| Anthropic | ❌ não oferece embeddings próprios — recomenda Voyage AI (terceiro) |
| Grok (xAI) | ❌ não expõe API pública de embeddings ainda |

**Decisão validada com o usuário**: suportar os 5 providers com API real; Anthropic e Grok ficam fora do seletor da Base de Conhecimento (continuam disponíveis normalmente pro Modelo de IA do agente, que usa chat, não embeddings).

## Arquitetura

### O problema central: dimensões de vetor incompatíveis entre providers

Embeddings de providers/modelos diferentes têm dimensões diferentes (OpenAI ~1536, Gemini 768–3072, Groq 768, etc.) e não são comparáveis entre si por similaridade de cosseno. Isso tem 2 consequências de design, ambas validadas com o usuário:

1. **Uma organização fica travada num único provider de embeddings por vez.** Ao tentar cadastrar um documento com um provider diferente do já usado pelos documentos existentes da organização, a ingestão é bloqueada com uma mensagem clara — o usuário precisa apagar os documentos existentes antes de trocar de provider.
2. **A coluna `knowledge_base_chunks.embedding` deixa de ter dimensão fixa** (`vector(1536)` → `vector`, sem tamanho declarado), e o **índice HNSW é removido** (pgvector exige dimensão fixa pra construir esse tipo de índice). A busca passa a ser uma comparação exata por distância de cosseno, sempre escopada por `org_id` primeiro — dado que a base de cada organização tende a ser pequena (documentos colados manualmente, não um corpus massivo), o impacto de performance é esperado como desprezível.

### Banco de dados (nova migration)

1. `ALTER TABLE knowledge_base_chunks ALTER COLUMN embedding TYPE vector;` (remove a dimensão fixa) e `DROP INDEX idx_kb_chunks_embedding_hnsw;`.
2. `knowledge_base_documents` ganha `embedding_provider text NOT NULL` e `embedding_dimension int NOT NULL` (denormalizado, pra checar rapidamente qual provider/dimensão a organização já usa sem precisar olhar os chunks).
3. A Edge Function de ingestão, antes de embedar, consulta `SELECT DISTINCT embedding_provider FROM knowledge_base_documents WHERE org_id = ?` — se já existe um provider diferente do escolhido, rejeita com uma mensagem clara.
4. A RPC de busca (`match_knowledge_base_chunks`) ganha um filtro extra por `vector_dims(embedding) = vector_dims(p_query_embedding)`, como defesa em profundidade (mesmo com o travamento na ingestão, garante que a comparação nunca lança erro de dimensão incompatível).

### Backend — chamada de embeddings por provider

- `embedOpenAiCompatible(baseUrl, apiKey, model, input)`: função genérica reaproveitada por **OpenAI, Groq, OpenRouter e DeepSeek** (todos expõem o mesmo formato de request/response `/embeddings` no estilo OpenAI — só mudam a URL base e o nome do modelo).
- `embedGemini(apiKey, model, input)`: função separada pro formato próprio do Gemini.
- As URLs base e nomes de modelo padrão de cada provider precisam ser confirmados durante o plano de implementação (pesquisa técnica), não são adivinhados nesta spec.
- `knowledge-base-ingest` e `executeKnowledgeBaseTool` (no `flow-processor`) passam a despachar pra uma dessas duas funções conforme o `provider` da credencial escolhida (lido de `ai_agent_credentials.provider`, já existente).

### Frontend

- `KnowledgeBaseToolConfigPanel.tsx` (painel do nó) e `KnowledgeBaseSection.tsx` (Configurações) ganham o mesmo par de dropdowns "Provedor → Credencial" que `LlmModelConfigPanel.tsx` já usa pro Agente de IA, com o "+ Adicionar credencial" inline reaproveitando o mesmo fluxo já corrigido nesta sessão — só que filtrado aos 5 providers com suporte a embeddings, não aos 7.
- Se a organização já tem documentos cadastrados, o seletor de provider fica travado (somente leitura, mostrando o provider já em uso) em vez de deixar escolher outro — com uma nota explicando por quê.

## Segurança

Nenhuma mudança ao modelo de segurança já estabelecido — token de cada credencial continua no Vault, decifrado só server-side via `get_ai_agent_key`, nunca em texto puro em lugar nenhum.

## Testes

- Testes de unidade pras 2 funções de chamada de embeddings continuam impossíveis de rodar contra a API real neste ambiente (sem rede) — mesma limitação já aceita nas ferramentas anteriores.
- Teste de unidade pra lógica de "provider já travado" (função pura que recebe o provider existente da org + o provider da nova tentativa, retorna permitido/bloqueado).
- Teste manual pós-deploy: cadastrar credencial de cada um dos 5 providers, confirmar que a ingestão funciona pra cada um (em orgs de teste separadas, já que uma mesma org só aceita um provider), confirmar que a busca funciona corretamente pra cada dimensão, confirmar que tentar cadastrar um segundo provider na mesma org é bloqueado com mensagem clara.

## Deploy

Mesmo procedimento manual via SSH (migration ALTER TABLE + DROP INDEX, `flow-processor` e `knowledge-base-ingest` atualizados) + frontend via git push + Easypanel.

## Escopo explicitamente fora deste projeto

- Anthropic e Grok — sem API de embeddings disponível, não suportados.
- Misturar múltiplos providers de embeddings na mesma organização — v1 trava em um só.
- Re-embedar documentos existentes automaticamente ao trocar de provider — o usuário precisa apagar e recadastrar manualmente.
