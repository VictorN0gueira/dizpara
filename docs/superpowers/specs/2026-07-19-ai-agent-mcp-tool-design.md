# Ferramenta "MCP" (Model Context Protocol, com handshake completo) para o Agente de IA — Design

## Contexto

Terceira e última ferramenta planejada da série de expansão do catálogo do Agente de IA no Fluxos Plus (a primeira, Calculadora, e a segunda, Base de Conhecimento, já estão em produção). O usuário quer que o Agente de IA consiga se conectar a servidores MCP (Model Context Protocol) externos e usar suas ferramentas — "totalmente funcional, inclusive com handshake" (pedido verbatim). Wikipedia foi explicitamente adiada pelo usuário nesta série.

## Estado atual relevante

- Padrão de ferramenta do agente já estabelecido pela Calculadora e pela Base de Conhecimento: `ToolNode` (união discriminada por `type`) em `ai-agent-handler.ts`, dispatch por tipo nos 3 providers (OpenAI/Anthropic/Gemini), node visual + seleção no modal "Selecionar Ferramenta", painel de configuração quando a ferramenta precisa de dados (a Base de Conhecimento foi a primeira a precisar de um seletor de credencial).
- `ai_agent_credentials`/Vault/`get_ai_agent_key` (migration `232_ai_agent.sql`) é o padrão já usado para guardar segredos de forma segura, reaproveitado tal e qual pela Base de Conhecimento — a ferramenta MCP segue o mesmo modelo, mas com uma tabela própria (`mcp_servers`), já que um servidor MCP não é um "provider de IA" no sentido do enum já existente.
- Padrão de credencial inline (cadastrar direto no painel do nó, sem tela de gestão separada em Configurações) confirmado e corrigido nesta sessão para a Base de Conhecimento (bug reportado pelo usuário ao vivo: dropdown nativo em vez de `CustomSelect`, e nenhuma forma de cadastrar credencial OpenAI direto na seção — corrigido replicando o padrão de `LlmModelConfigPanel.tsx`). A ferramenta MCP segue esse mesmo padrão inline desde o início.
- `flow-processor` é uma Edge Function Deno sem estado (nenhuma conexão persistente entre requisições) — só servidores MCP remotos alcançáveis via HTTP são viáveis; um servidor MCP local via stdio não pode ser executado a partir deste ambiente.

## Arquitetura

### Banco de dados (nova migration)

1. `public.mcp_servers`: `id uuid pk, org_id uuid fk organizations, created_by uuid fk profiles, name text, url text, vault_key text (nullable), created_at timestamptz`. `vault_key` nulo significa servidor sem autenticação.
2. RLS: `org_id = public.my_org_id()`, mesmo padrão de todas as tabelas org-scoped do projeto.
3. RPC `public.get_mcp_server_key(p_server_id uuid, p_org_id uuid)` — cópia exata do padrão de `get_ai_agent_key`: `SECURITY DEFINER`, valida que o servidor pertence à org antes de decifrar, restrita a `service_role` via `REVOKE`/`GRANT`. Retorna `null` se o servidor não tiver `vault_key` (sem autenticação necessária).

### Backend

**Módulo compartilhado `supabase/functions/_shared/mcpClient.ts`** (evita duplicar a lógica de protocolo entre a função de descoberta e o `flow-processor`, mesmo padrão de `_shared/cors.ts` já usado no projeto):
- `mcpListTools(url, token?)`: roda o handshake completo (`initialize` → `notifications/initialized` → `tools/list`) via JSON-RPC 2.0 sobre HTTP POST (transporte "Streamable HTTP" do MCP), trata resposta em `application/json` puro ou em `text/event-stream` (um único evento `data: {...}`). Retorna a lista de ferramentas (`{name, description, inputSchema}`).
- `mcpCallTool(url, token, toolName, args)`: mesmo handshake completo, seguido de `tools/call` com os argumentos fornecidos pela IA. Retorna o resultado bruto (`content: [{type:'text', text:...}, ...]`).
- Sem cache de sessão entre chamadas — cada invocação roda o handshake do zero, coerente com a Edge Function sem estado. Custo: uma ida-e-volta extra por chamada de ferramenta; benefício: sempre correto, sem gerenciamento de estado.

**Edge Function nova `save-mcp-server`**: recebe `{name, url, auth_token?}` (JWT de usuário, `org_id` derivado do perfil, role `owner`/`admin` obrigatória — mesmo boilerplate de auth/CORS de `save-ai-credential`). Valida que `url` é `http:`/`https:`. Se `auth_token` fornecido, grava no Vault via `create_ai_vault_secret` (mesma RPC já usada por `save-ai-credential`) e guarda o nome do secret em `vault_key`; senão, `vault_key` fica nulo. Insere em `mcp_servers`.

**Edge Function nova `mcp-discover-tools`**: recebe `{mcp_server_id}` (JWT de usuário, sem exigência de `owner`/`admin` — qualquer membro que edita fluxos pode descobrir ferramentas de um servidor já cadastrado, mesmo nível de acesso que escolher uma credencial existente num nó). Busca o servidor por `id`+`org_id`, decifra o token via `get_mcp_server_key` (se houver), chama `mcpListTools`, devolve a lista de ferramentas pro frontend montar o seletor.

**`ai-agent-handler.ts`** (mesmo padrão de extensão usado pela Calculadora e pela Base de Conhecimento):
- `McpToolPayload`: `{ tool_name?, tool_description?, mcp_server_id: string, mcp_tool_name: string, mcp_input_schema: Record<string, unknown> }` — o schema da ferramenta remota é capturado (snapshot) no momento em que o usuário escolhe a ferramenta no painel de configuração, não rebuscado a cada turno do agente. Isso mantém a montagem do system prompt/lista de ferramentas uma operação síncrona e em memória, como hoje — com um botão "recarregar ferramentas" no painel caso o servidor mude depois.
- `McpToolNode`: `{ id, type: 'mcp_tool', payload: McpToolPayload }`.
- `ToolNode = HttpToolNode | CalculatorToolNode | KnowledgeBaseToolNode | McpToolNode`.
- `formatMcpToolResult(content)`: função pura que junta os blocos de texto (`content: [{type:'text', text}, ...]`) retornados pela chamada MCP num único texto — mesmo espírito de `formatKnowledgeBaseMatches`.
- `translateJsonSchemaToGeminiSchema(schema)`: função pura recursiva que converte um JSON-Schema padrão (usado por MCP, OpenAI e Anthropic direto) para a grafia de tipos exigida pelo Gemini (`string`→`STRING`, `object`→`OBJECT`, `array`→`ARRAY`, `number`→`NUMBER`, `boolean`→`BOOLEAN`), recursando em `properties`/`items`.
- `executeMcpTool(tool, toolArgs, supabase, orgId)`: busca a URL do servidor (`mcp_servers` por `id`+`org_id`) e o token decifrado (`get_mcp_server_key`), chama `mcpCallTool`, formata o resultado com `formatMcpToolResult`, retorna JSON (mesmo padrão `try/catch → {error}` das outras ferramentas).
- Roteamento nos 3 pontos de dispatch (OpenAI/Anthropic/Gemini) — de 3 pra 4 ramos, mesmo padrão incremental usado pela Base de Conhecimento. Nos 3 schema builders: para OpenAI/Anthropic, `payload.mcp_input_schema` é usado direto (ambos aceitam JSON-Schema puro); para Gemini, passa por `translateJsonSchemaToGeminiSchema` antes.
- `index.ts`'s filtro de `toolNodes` ampliado para aceitar `mcp_tool` também.

### Frontend

Sem seção nova em Configurações — servidores MCP seguem o padrão de credencial (cadastro inline no painel do nó), não o padrão de documento da Base de Conhecimento (que precisa de listagem/gestão de conteúdo).

1. Novo nó `mcp_tool` (visual), ícone e cor de destaque próprios (nenhuma ferramenta anterior usa roxo).
2. Novo painel de configuração `McpToolConfigPanel.tsx` em 2 passos:
   - **Passo 1 — Servidor**: dropdown de servidores MCP já cadastrados na org (`CustomSelect`, mesmo padrão de sempre) + formulário inline "+ Adicionar servidor" (nome, URL, token opcional) chamando `save-mcp-server`, mesma UX corrigida nesta sessão pra Base de Conhecimento.
   - **Passo 2 — Ferramenta**: assim que um servidor é escolhido, chama `mcp-discover-tools` automaticamente e popula um segundo dropdown com as ferramentas descobertas (nome + descrição). Ao escolher uma, captura `{mcp_tool_name, mcp_input_schema}` no payload do nó. Botão "Recarregar ferramentas" para rebuscar a lista se o servidor mudar depois.
3. Nova opção "MCP" no modal "Selecionar Ferramenta" (`PortNodeSelectorPanel.tsx`).
4. Wiring em `FlowEditor.tsx` (`NODE_TYPES`, `handlePortNodeSelect`) e `FlowConfigPanel.tsx` (renderiza `McpToolConfigPanel` quando `type === 'mcp_tool'`).

## Segurança

- Token nunca em texto puro — reaproveita o Vault já usado por `ai_agent_credentials`, via a RPC nova `get_mcp_server_key` (mesmo padrão de `SECURITY DEFINER` + `service_role`-only de `get_ai_agent_key`).
- `save-mcp-server` restrita a `owner`/`admin` (mesmo padrão de `save-ai-credential`); `mcp-discover-tools` liberada pra qualquer membro que edita fluxos (não expõe o token em si, só nomes/descrições/schemas das ferramentas).
- URL do servidor validada como `http:`/`https:`. Como quem cadastra é sempre owner/admin da própria organização (não um input de usuário externo/anônimo), o risco de SSRF é o mesmo já aceito pelo nó HTTP Request existente — não é uma categoria de risco nova introduzida por esta ferramenta.
- `get_mcp_server_key` nunca retorna o token pro frontend — só é chamada server-side, dentro de `mcp-discover-tools` e `executeMcpTool`.

## Testes

- `translateJsonSchemaToGeminiSchema`: função pura, testável isoladamente — casos: tipos primitivos (string/number/boolean), objeto com propriedades aninhadas, array de objetos, schema vazio.
- `formatMcpToolResult`: função pura, testável isoladamente — casos: lista de conteúdo vazia, um bloco de texto, múltiplos blocos de texto concatenados.
- Parser de resposta JSON-RPC (JSON puro vs. SSE de um único evento): função pura, testável com strings fixas — casos: corpo JSON válido, corpo SSE com uma linha `data: {...}`, resposta de erro JSON-RPC (`{error: {...}}`).
- O handshake de verdade contra um servidor MCP real (`mcpListTools`/`mcpCallTool` fazendo a chamada de rede completa) só pode ser validado manualmente depois do deploy, contra um servidor MCP real — mesma limitação já aceita para a chamada real da API de embeddings da OpenAI na Base de Conhecimento.
- **Teste manual, após deploy**: cadastrar um servidor MCP público de teste (ex.: um servidor MCP de referência conhecido), confirmar que a descoberta de ferramentas funciona, escolher uma ferramenta, conectar num Agente de IA, perguntar algo que exija aquela ferramenta, confirmar que a IA chama a ferramenta MCP corretamente e usa o resultado na resposta.

## Deploy

- Migration (`mcp_servers` + RPC `get_mcp_server_key`) via SSH, mesmo procedimento manual de sempre.
- Módulo novo `_shared/mcpClient.ts` + 2 Edge Functions novas (`save-mcp-server`, `mcp-discover-tools`) — deploy manual via SSH.
- `flow-processor` atualizado (novo tipo de ferramenta) — deploy manual via SSH.
- Frontend — `git push` + "Implantar" no Easypanel.

## Escopo explicitamente fora deste projeto

- Servidores MCP locais via stdio — inviável nesta arquitetura (Edge Function sem estado, sem processo persistente).
- Múltiplos estilos de autenticação (OAuth, header customizado) — v1 só suporta `Authorization: Bearer <token>`.
- Um nó expondo todas as ferramentas de um servidor MCP de uma vez — v1 é um-nó-uma-ferramenta, mesmo padrão já usado por HTTP/Calculadora/Base de Conhecimento. Múltiplos nós do mesmo servidor exigem descoberta repetida (aceitável, já que a descoberta é rápida e não tem custo de API como a OpenAI).
- Cache de sessão MCP entre chamadas — cada chamada roda o handshake completo do zero.
- Wikipedia — sub-projeto separado, adiado pelo usuário anteriormente nesta série.
