# Base de Conhecimento — Upload de Arquivos + Limites — Design

## Contexto

A ferramenta Base de Conhecimento (RAG) só suporta colar texto manualmente. O usuário quer também poder enviar arquivos (`.pdf`, `.txt`, `.md`) para alimentar a base, e quer limites de tamanho de texto e de quantidade de documentos/arquivos para não sobrecarregar o sistema (cada ~800 caracteres de texto gera uma chamada paga de embeddings). Este é o sub-projeto #2 adiado durante o brainstorming original da expansão de múltiplos providers de embeddings.

O único lugar da UI com formulário de cadastro de documento é `KnowledgeBaseSection.tsx` (Configurações). O painel do nó no editor de fluxos (`KnowledgeBaseToolConfigPanel.tsx`) só configura provider/credencial da ferramenta, não cadastra documentos — não precisa de mudança.

## Decisões validadas com o usuário

- O arquivo original é **guardado** (não só o texto extraído) — precisa de um bucket novo, **privado**, no Supabase Storage.
- A extração de texto do PDF acontece **no servidor** (Edge Function em Deno), não no navegador.
- Limite de texto (colado OU extraído do arquivo): **50.000 caracteres**.
- Limite de tamanho de arquivo: **5MB**.
- Limite de documentos por organização (colados + enviados, somados): **20**.

## Pesquisa técnica (verificada, não suposição)

- **`unpdf`** (pacote npm, `npm:unpdf`) extrai texto de PDF e é feito especificamente pra funcionar em runtimes edge/Deno (ao contrário de `pdf-parse`, que depende de APIs só de Node e não funciona bem fora dele). Confirmado via busca.
- Especificadores `npm:` já funcionam nesta mesma runtime de Edge Functions self-hosted em produção — `nodemailer` (pacote bem mais complexo que `unpdf`) já é importado assim em 7 Edge Functions ativas (`flow-processor`, `invite-member`, `send-email`, etc.). Isso reduz bastante o risco de `unpdf` não importar corretamente.

## Arquitetura

### Banco de dados (nova migration `260_knowledge_base_file_upload.sql`)

- `knowledge_base_documents` ganha `storage_path text` e `file_name text` (ambos nullable — documentos de texto colado continuam sem eles).
- Novo bucket privado no Storage: `knowledge-base-files` (`public = false`, sem `allowed_mime_types` fixo — a validação de tipo é por extensão, não por MIME, já que navegadores reportam o MIME de `.md` de forma inconsistente).
- Policies em `storage.objects` pra esse bucket: `INSERT`/`SELECT`/`DELETE` restritos a usuários autenticados cujo `org_id` (via `profiles`) bate com o primeiro segmento do path do arquivo (`(storage.foldername(name))[1] = my_org_id()::text`) — mesmo padrão de escopo por organização já usado no resto do projeto (RLS em `mcp_servers`, `knowledge_base_documents`, etc.), adaptado pro formato de `storage.objects`.

### Backend

**`knowledge-base-ingest` (modificar)**: passa a aceitar `{ title, content?, storage_path?, file_name?, credential_id }` — exatamente um de `content`/`storage_path` deve vir preenchido (validação explícita, erro claro se vierem os dois ou nenhum).

Novo fluxo, na ordem:
1. **Limite de documentos**: `SELECT count(*) FROM knowledge_base_documents WHERE org_id = ?` — se já tem 20, rejeita com 400 antes de tocar em Storage/embeddings.
2. Validação de credencial/provider/travamento de provider — inalterado.
3. Se `storage_path` vier preenchido: baixa o arquivo do bucket via `service_role` (`supabase.storage.from('knowledge-base-files').download(storage_path)`), confere o tamanho real do blob (defesa em profundidade, além da checagem client-side) contra 5MB, extrai o texto conforme a extensão de `file_name`:
   - `.txt`/`.md`: decodifica o `Blob` como UTF-8 direto.
   - `.pdf`: usa `unpdf` (`extractText(buffer, { mergePages: true })`).
   - Qualquer outra extensão: rejeita com erro claro (não deveria chegar aqui já que o frontend valida, mas defesa em profundidade).
   - Detecção de extensão é case-insensitive (`.PDF`/`.Pdf`/`.pdf` tratados igual).
4. Confere o limite de 50.000 caracteres no texto (colado OU extraído) — rejeita com erro claro se exceder.
5. Segue o pipeline já existente (chunking, embeddings, insert em `knowledge_base_documents`/`knowledge_base_chunks`), agora também gravando `storage_path`/`file_name` na linha de `knowledge_base_documents` quando vieram de um arquivo.
6. **Limpeza em qualquer falha após o upload**: se `storage_path` foi informado e a ingestão falhar em qualquer etapa depois disso (limite de texto excedido, erro na API de embeddings, erro no insert), apaga o arquivo órfão do Storage antes de retornar o erro.

### Frontend (`KnowledgeBaseSection.tsx`, modificar)

- O formulário ganha um seletor de arquivo (`<input type="file" accept=".pdf,.txt,.md">`) ao lado do textarea de colar texto — usar apenas um dos dois por envio (selecionar um arquivo limpa/desabilita o textarea e vice-versa).
- Validação client-side antes de enviar: extensão (`.pdf`/`.txt`/`.md`), tamanho (≤5MB), contador de caracteres visível pro texto colado (bloqueia acima de 50.000).
- Ao enviar com arquivo: primeiro `supabase.storage.from('knowledge-base-files').upload(path, file)` (path `${org.id}/${crypto.randomUUID()}-${file.name}`), depois chama `knowledge-base-ingest` com `{ title, storage_path: path, file_name: file.name, credential_id }`.
- Lista de documentos: cada item com `storage_path` ganha um botão "Baixar arquivo original", que gera uma signed URL (`supabase.storage.from('knowledge-base-files').createSignedUrl(path, 60)`) e abre em nova aba.
- Ao apagar um documento (`handleDelete`): se o documento tinha `storage_path`, remove o arquivo do bucket também (`supabase.storage.from('knowledge-base-files').remove([path])`), mesmo padrão já usado em `Leads.tsx` pra limpeza de fotos de lead.
- Mensagem de erro clara quando o limite de 20 documentos é atingido (o botão "Adicionar documento" pode continuar visível, mas o `handleSave` mostra o erro retornado pela Edge Function).

## Segurança

- Bucket privado — nenhum arquivo acessível por URL pública; download só via signed URL de curta duração (60s), gerada só para quem tem RLS de leitura no path da própria org.
- Extração de texto roda inteiramente server-side com `service_role` — o arquivo bruto nunca é exposto nem processado no navegador.
- Limites (tamanho de arquivo, tamanho de texto, contagem de documentos) sempre validados no servidor, nunca só confiando na validação client-side.

## Testes

- Teste de unidade pra função pura de detecção de extensão/dispatcher de extração (mockável sem rede real).
- Teste de unidade pro contador de limite de 20 documentos e de 50.000 caracteres (funções puras).
- **Teste funcional real pós-deploy** (não só smoke test de boot 401): login na conta de teste real do app, upload de um `.txt` pequeno e de um `.pdf` real através da UI, confirmar chunks criados, confirmar download do arquivo original funciona, confirmar que passar de 50.000 caracteres/5MB/20 documentos é bloqueado com mensagem clara.

## Deploy

Mesmo procedimento manual via SSH (migration + `knowledge-base-ingest` atualizado) + frontend via git push + Easypanel.

## Escopo explicitamente fora deste projeto

- Outros formatos de arquivo (`.docx`, `.csv`, imagens escaneadas com OCR) — só PDF/txt/md.
- Editar/reprocessar um documento existente — continua exigindo apagar e recadastrar.
- Aumentar os limites por plano/tier de assinatura — limites fixos e iguais para todas as organizações nesta v1.
