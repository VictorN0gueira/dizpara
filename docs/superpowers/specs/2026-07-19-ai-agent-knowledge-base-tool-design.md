# Ferramenta "Base de Conhecimento" (RAG via Supabase) para o Agente de IA — Design

## Contexto

Segunda ferramenta da série de expansão do catálogo do Agente de IA (a primeira, Calculadora, já está em produção). O usuário quer que o Agente de IA consiga responder perguntas usando conteúdo específico da empresa (políticas, catálogo de produtos, FAQ) — um pipeline clássico de RAG (Retrieval-Augmented Generation): documentos entram, viram pedaços (chunks) com embedding vetorial, e na hora de responder a IA busca os pedaços mais parecidos com a pergunta.

**Fora de escopo deste spec**: Wikipedia (descartada pelo usuário) e MCP com handshake completo (fica pra depois).

## Estado atual relevante

- `ai_agent_credentials` (migration `232_ai_agent.sql`): já existe, `provider IN ('anthropic','openai','gemini','groq','openrouter','deepseek','grok')`, chave real no Supabase Vault (nunca em texto puro), RPC `get_ai_agent_key(credential_id, org_id)` já valida ownership antes de decifrar. **Reaproveitada tal e qual** — nenhuma tabela de credencial nova.
- `pgvector`: extensão disponível no Postgres self-hosted (confirmado via SSH, v0.8.0), **ainda não instalada** — a migration desta feature precisa rodar `CREATE EXTENSION vector`.
- Padrão de ferramenta do agente já estabelecido pela Calculadora: `ToolNode` (união discriminada por `type`) em `ai-agent-handler.ts`, dispatch por tipo nos 3 providers, node visual + seleção no modal "Selecionar Ferramenta" no frontend.

## Arquitetura

### Banco de dados (nova migration)

1. `CREATE EXTENSION IF NOT EXISTS vector;`
2. `public.knowledge_base_documents`: `id uuid pk, org_id uuid fk organizations, title text, content text, created_by uuid fk profiles, created_at timestamptz` — o texto colado pelo usuário, guardado por completo (permite reprocessar/editar depois).
3. `public.knowledge_base_chunks`: `id uuid pk, document_id uuid fk knowledge_base_documents(on delete cascade), org_id uuid (denormalizado, pra RLS sem join), chunk_index int, chunk_text text, embedding vector(1536), created_at timestamptz`.
4. Índice `hnsw` (`vector_cosine_ops`) em `knowledge_base_chunks.embedding` — busca rápida por similaridade sem precisar re-treinar conforme os dados crescem (ao contrário de `ivfflat`).
5. RLS em ambas as tabelas, mesmo padrão `org_id = public.my_org_id()` já usado em toda tabela org-scoped deste projeto.
6. RPC `public.match_knowledge_base_chunks(p_org_id uuid, p_query_embedding vector(1536), p_match_count int)` — `SECURITY DEFINER`, retorna `chunk_text`/`similarity` ordenado por distância de cosseno, restrito a `org_id = p_org_id` (nunca cruza organizações).

### Ingestão (nova Edge Function `knowledge-base-ingest`)

Recebe `{title, content, credential_id}` (JWT de usuário autenticado, `org_id` derivado do JWT — mesmo padrão de auth do `flow-processor`). Passos:
1. Valida que `credential_id` pertence à org do usuário e é `provider = 'openai'` (única provider suportada pra embeddings nesta v1 — `text-embedding-3-small`, 1536 dimensões, já bate com a coluna `vector(1536)`).
2. Quebra `content` em pedaços de ~800 caracteres com ~100 de sobreposição (heurística simples, sem dependência de tokenizer externo).
3. Chama a API de embeddings da OpenAI pra cada pedaço (em lote, se a API permitir múltiplas strings por chamada — reduz custo/latência).
4. Grava 1 linha em `knowledge_base_documents` + N linhas em `knowledge_base_chunks`.

### Consulta (no fluxo, `ai-agent-handler.ts` — mesmo padrão da Calculadora)

- `KnowledgeBaseToolNode`: `{ id, type: 'knowledge_base_tool', payload: { tool_name?, tool_description?, credential_id: string } }` — **este é o primeiro tipo de ferramenta que precisa de um campo de configuração de verdade** (qual credencial OpenAI usar pra embedar a pergunta), diferente da Calculadora (zero config).
- `executeKnowledgeBaseTool(tool, toolArgs, supabase, orgId)`: lê `toolArgs.query` (pergunta da IA), chama a API de embeddings da OpenAI (usando a credencial do `payload.credential_id`, decifrada via `get_ai_agent_key` já existente) pra gerar o vetor da pergunta, chama `match_knowledge_base_chunks` via RPC, formata os top-K trechos retornados como texto e devolve pra IA. Erro de embedding/credencial ausente/nenhum resultado relevante → `{error: ...}`, mesmo padrão das outras ferramentas.
- Entra na união `ToolNode = HttpToolNode | CalculatorToolNode | KnowledgeBaseToolNode`, roteada nos 3 pontos de dispatch (OpenAI/Anthropic/Gemini) do mesmo jeito que a Calculadora foi adicionada.

### Frontend

1. Novo nó `knowledge_base_tool` (visual) — **precisa de painel de configuração** (seletor de credencial OpenAI, reaproveitando o mesmo padrão de query/UI que `llm_model`'s painel já usa pra listar credenciais da org).
2. Nova opção "Base de Conhecimento" no modal "Selecionar Ferramenta" (`PortNodeSelectorPanel.tsx`), ao lado de HTTP Request e Calculadora.
3. **Nova aba em Configurações** (`Settings.tsx`) pra gestão de documentos: colar título + texto, listar documentos existentes (com contagem de chunks), apagar um documento (cascade apaga os chunks). Chama a Edge Function `knowledge-base-ingest` ao salvar um documento novo.

## Segurança

- Nenhuma chave de API em texto puro em lugar nenhum — reaproveita o Vault já usado por `ai_agent_credentials`.
- Toda busca por similaridade é escopada por `org_id` na própria RPC (`SECURITY DEFINER` com filtro embutido) — impossível uma org buscar chunks de outra, mesmo com um `credential_id` válido de outra tabela.
- `knowledge-base-ingest` valida ownership da credencial (`org_id` do credential bate com o `org_id` do usuário autenticado) antes de usá-la.

## Testes

- **Backend** (`ai-agent-handler.ts`): teste do parser/formatador de resultado de `executeKnowledgeBaseTool` com uma resposta mockada da RPC (não chama a API de embeddings de verdade em teste automatizado — custaria dinheiro real e exigiria rede).
- **Chunking**: função pura de quebra de texto (`chunkText(content, size, overlap)`) testável isoladamente — casos: texto menor que o tamanho do chunk, texto exato, texto com sobreposição, texto vazio.
- **Manual, após deploy**: colar um documento de teste (ex: política de trocas fictícia), confirmar que os chunks foram gerados, conectar a ferramenta num Agente de IA, perguntar algo respondível só com aquele documento, confirmar que a IA usa a ferramenta e responde certo.

## Deploy

- Migration (extensão + 2 tabelas + índice + RPC) via SSH, mesmo procedimento manual de sempre.
- Nova Edge Function `knowledge-base-ingest` — deploy manual via SSH (novo diretório em `supabase/functions/`).
- `flow-processor` atualizado (novo tipo de ferramenta) — deploy manual via SSH.
- Frontend — `git push` + "Implantar" no Easypanel.

## Escopo explicitamente fora deste projeto

- Múltiplas bases de conhecimento nomeadas por organização — decisão do usuário: uma única base por org.
- Upload de arquivo (PDF/txt) — decisão do usuário: só colar texto na v1.
- Embeddings via provider diferente de OpenAI (Gemini, etc.) — pode ser adicionado depois seguindo o mesmo padrão de `credential_id`+`provider` já usado.
- Reprocessar/editar um documento já ingerido (troca de embedding) — v1 só permite criar e apagar; editar seria apagar+recriar manualmente.
- Wikipedia, MCP — sub-projetos separados.
