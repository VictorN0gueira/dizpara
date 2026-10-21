# Servidor MCP da DizPara — Plano 2/N: Manifesto de Tools + Gateway de Protocolo + Filas Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fazer um assistente de IA real (Claude Code via Bearer) conseguir falar `initialize` → `tools/list` → `tools/call` com a DizPara e executar uma ação de verdade (ex.: buscar leads), com o MESMO rate limit, escopo, idempotência e auditoria que a API REST já tem — sem nenhum motor paralelo.

**Architecture:** Uma Edge Function nova (`mcp-v1`) entra fina, igual `api-v1/index.ts`. `_shared/mcp/gateway.ts` reaproveita literalmente `_shared/api/{auth,rate-limit,idempotency,http}.ts` pra correr a MESMA cadeia de segurança (chave de borda → Bearer `kind='mcp'` → assinatura ativa → `mcp_enabled_for` → rate limit) ANTES de tocar em JSON-RPC; só então faz parsing JSON-RPC e despacha `initialize`/`tools/list`/`tools/call`. `tools/call` resolve o nome da tool pra uma `RouteDef` do catálogo REST (gerado de `src/features/api/lib/reference/*`, a MESMA fonte do `openapi.json`), monta um `ApiContext` sintético a partir dos argumentos JSON-RPC e chama `def.handler(ctx)` — o handler é IDÊNTICO ao da rota REST, então cota, trava de concorrência (ex.: `takeDispatchLock` em disparo de campanha), auditoria e isolamento por org saem de graça.

**Tech Stack:** Deno (Edge Functions, sem SDK Node de MCP — protocolo implementado à mão), TypeScript, Vitest (gerador do manifesto, lado frontend/Node), Deno test (gateway e dispatch).

**Spec:** `docs/superpowers/specs/2026-10-18-mcp-server-design.md` (ver também `docs/superpowers/plans/2026-10-18-mcp-server-plan.md`, Fases 3/4/9, e o ledger `.superpowers/sdd/2026-10-18-mcp-server-plan/progress.md` do Plano 1/N — já aplicado em produção: `api_tokens.kind`, `mcp_config`, `mcp_enabled_for(org)`, `create_mcp_connection`/`list_mcp_connections`/`get_mcp_status`/`set_mcp_enabled`, `plan_resource_limit(plan,'mcp_connections')`).

## Global Constraints

- **Princípio inegociável (spec, "Arquitetura"):** o servidor MCP é só um novo transporte sobre os handlers já existentes de `_shared/api/routes/*`. `tools/call` DEVE chamar o mesmo `def.handler(ctx)` da rota REST — nunca duplicar lógica de negócio.
- **Era do protocolo (spec, "Pesquisa"):** alvo é a era clássica `2025-06-18` (handshake `initialize`→`notifications/initialized`→`tools/list`/`tools/call`, POST único, resposta `application/json`, sem streaming). `resources/list`/`prompts/list` respondem lista vazia (não implementamos resources/prompts ricos).
- **Separação HTTP vs JSON-RPC (decisão desta pesquisa, ver Review Focus):** chave de borda, Bearer, assinatura ativa, `mcp_enabled_for` e qualquer erro ANTES de identificar qual tool foi chamada são respostas HTTP puras (401/403/503), nunca envelope JSON-RPC — mesma ordem e os MESMOS códigos HTTP do gateway REST (`_shared/api/gateway.ts`). Já dentro de um `tools/call` identificado, TODO erro (escopo insuficiente, rate limit, idempotência, erro do handler) vira um `CallToolResult` com `isError: true` dentro de uma resposta JSON-RPC de SUCESSO (`result`), nunca o campo `error` do JSON-RPC — esse fica reservado a violação de protocolo (`tools/call` sem `name`, método desconhecido, JSON malformado).
- **`kind` do token:** toda credencial MCP é `dzp_mcp_` + 64 hex (`api_tokens.kind='mcp'`, migration 613, já em produção). O gateway MCP exige `kind==='mcp'`; o gateway REST (`api-v1`) continua exigindo `kind==='api'` — nenhuma alteração de comportamento no REST além de uma generalização por parâmetro (ver Task 1).
- **Fonte única do catálogo de tools (spec, "Fonte única sempre"):** o manifesto de tools é gerado de `RESOURCE_DOCS` (`src/features/api/lib/reference/*`, agregado em `reference/index.ts`) — a MESMA estrutura que `buildOpenApiDocument` já consome (`src/features/api/lib/openapi.ts`). Nunca reescrever à mão a lista de tools.
- **Categoria de tool = `kind` do escopo:** `src/features/api/lib/apiScopes.ts` já tem `ApiScopeDef.kind: 'read'|'write'|'action'|'danger'|'admin'` — essa é a categoria (Ler/Criar-editar/Disparar-pago/Apagar/Webhooks) do catálogo da spec. Escopo `null` (ex. `GET /me`) é categoria `'read'`.
- **Nome de tool:** `'dizpara_' + endpoint.id.replace(/-/g, '_')` (ex.: `leads-search` → `dizpara_leads_search`). `referenceParity.test.ts` já garante `id` único e kebab-case — a conversão preserva unicidade.
- **Rate limit/idempotência reaproveitados SEM modificação:** `enforceRateLimit`/`beginIdempotency`/`completeIdempotency`/`releaseIdempotency`/`hashRequest` (`_shared/api/{rate-limit,idempotency}.ts`) são chamados tal como existem — `tokenId` já é único entre `kind='api'` e `kind='mcp'` (mesma coluna `id` de `api_tokens`), então não há colisão de contador NO BALDE POR TOKEN entre os dois gateways. **CORREÇÃO (achado da revisão final, 2026-10-20):** essa ausência de colisão vale só pro balde por TOKEN (`api:t:<tokenId>:<classe>`) — o balde agregado por ORG (`api:o:<orgId>`) é COMPARTILHADO entre REST e MCP de propósito (é o teto agregado da organização inteira, não de uma credencial específica), então um agente MCP em loop pode, sim, consumir parte da cota compartilhada que uma integração REST legítima (N8N/Make) da mesma org também usa. Isso é uma decisão de capacidade (orçamento agregado por org vs. orçamento separado por superfície), não um bug — fica registrado como consideração de produto pro dono, não corrigido neste plano.
- **Idempotência em `tools/call`:** quando a tool tem `idempotency==='required'`, se os argumentos JSON-RPC trouxerem uma chave string em `arguments._idempotency_key` ela é usada; senão o gateway DERIVA a chave via SHA-256 de `toolName + JSON.stringify(argumentos ordenados por chave)` — nunca falha pedindo uma chave que o agente de IA não tem motivo pra saber gerar. Tool com `idempotency==='optional'` só usa se `_idempotency_key` vier explícita. `'none'` nunca usa.
- **Padrão de teste:** mirror de `_shared/api/gateway.test.ts` (cliente supabase falso, sem rede) para o gateway MCP; mirror de `openapi.test.ts`/`snapshot.test.ts` (padrão `UPDATE_X=1` regenera o arquivo commitado) para o manifesto de tools.
- **Definition of Done:** nenhuma task fecha com achado MAJOR/MINOR de revisor em aberto (CLAUDE.md); fechamento confirmado por nova rodada do revisor ou teste, nunca por releitura do próprio código.
- **Fora de escopo nesta entrega (Plano 2/N):** OAuth 2.1 (Fase 2 — plano futuro), aba de frontend em `/api` (Fase 5), Billing/Landing/e-mails (Fase 6), `docs/mcp/` (Fase 7), subdomínio `mcp.dizpara.com`/Cloudflare (Fase 8 — infra do dono), painel de superadmin (Fase 10). Este plano entrega o protocolo funcionando de ponta a ponta por Bearer direto contra a URL real da Edge Function. **CORREÇÃO (achado da revisão final, 2026-10-20):** a afirmação original aqui ("suficiente pra um cliente real conectar, mesmo sem o subdomínio dedicado") está ERRADA — a Transform Rule já existente do `api.dizpara.com` injeta `x-app-key=API_EDGE_SECRET` incondicionalmente em QUALQUER caminho daquele host, então uma requisição a `api.dizpara.com/functions/v1/mcp-v1` sempre chega com a chave de borda ERRADA e recebe 401, não importa o valor de `MCP_EDGE_SECRET`. Um cliente MCP real só consegue conectar depois que a Fase 8 (`mcp.dizpara.com` com sua própria Transform Rule) existir. O teste ao vivo deste plano precisa de uma conexão direta à origem (contornando o Cloudflare), não de `api.dizpara.com`. Nunca "resolver" isso igualando `MCP_EDGE_SECRET` a `API_EDGE_SECRET`.

## Review Focus

1. **Vazamento de distinção HTTP vs JSON-RPC:** um erro de rate-limit/escopo DURANTE `tools/call` que escapa como HTTP 429/403 cru (em vez de `isError:true` dentro de um JSON-RPC 200) quebra clientes reais (Claude Code trata isso como falha de transporte, não como resultado de tool, e não mostra a mensagem ao usuário) — teste: `tools/call` de uma tool sem o escopo necessário devolve HTTP 200 + JSON-RPC `result.isError===true`, nunca HTTP 403.
2. **`tools/list` vazando tool fora do escopo da conexão:** uma conexão MCP só com `leads:read` não pode listar (nem permitir chamar) `dizpara_leads_delete` — teste: `tools/list` com escopos limitados devolve só as tools cujo `scope` está em `auth.scopes` (ou `scope===null`).
3. **MCP desligado no meio da sessão:** uma conexão válida, mas com `mcp_enabled_for(org)===false` (dono desligou, ou downgrade de plano) agora, precisa ser recusada em TODA requisição JSON-RPC (inclusive `tools/call` de uma tool que já tinha sido listada antes) — teste: `initialize`/`tools/list`/`tools/call` todos recusam com o MCP desligado, mesmo com token válido.
4. **Idempotência derivada colidindo/não colidindo certo:** duas chamadas de `tools/call` com o MESMO nome de tool e MESMOS argumentos (retry de agente) devem executar o handler só uma vez e devolver o mesmo resultado; com argumentos DIFERENTES (ordem de chaves diferente no JSON não conta como diferente) devem ser tratadas como chamadas distintas — teste: dois `tools/call` idênticos (ordem de chaves do objeto de argumentos embaralhada) numa tool `idempotency==='required'` resultam em UMA só chamada ao handler.
5. **Erro do handler vazando detalhe interno pro `content` da tool:** o texto dentro de `CallToolResult.content` tem que vir só de `ApiError.message`/`details` (mesma mensagem que a API REST mostra), nunca `String(e)`/stack de um erro inesperado — teste: um handler que lança um `Error` genérico (não `ApiError`) vira `isError:true` com uma mensagem genérica de erro interno + `request_id`, igual ao branch 500 do gateway REST, sem vazar a mensagem crua do erro.

---

### Task 1: `_shared/api/auth.ts` — parametrizar `kind` (api | mcp)

**Files:**
- Modify: `supabase/functions/_shared/api/auth.ts`
- Modify: `supabase/functions/_shared/api/auth.test.ts`

**Interfaces:**
- Consumes: nada novo (arquivo já existe, já deployado — ver CLAUDE.md "armadilha" de `kind` nesta mesma sessão).
- Produces: `extractBearerToken(req, expectedKind: 'api' | 'mcp' = 'api'): string`; `authenticateToken(sb, token, expectedKind: 'api' | 'mcp' = 'api'): Promise<AuthenticatedToken>`. Assinatura com valor-padrão `'api'` preserva 100% o comportamento atual pros dois call sites existentes em `_shared/api/gateway.ts` (nenhuma mudança nesse arquivo).

- [ ] **Step 1: Escrever os testes que falham**

Em `auth.test.ts`, adicionar (nomes exatos, mirror do estilo Deno já usado no arquivo):
```ts
Deno.test('extractBearerToken(req, "mcp") aceita dzp_mcp_<64hex> e rejeita dzp_live_<64hex>', ...)
Deno.test('authenticateToken(sb, token, "mcp") aceita kind="mcp" e rejeita kind="api" (mesma mensagem 401)', ...)
Deno.test('authenticateToken default (sem 3º argumento) continua exigindo kind="api" — regressão', ...)
Deno.test('plan_token_limit com kind="mcp" e expectedKind="mcp" devolve 402 com texto de "conexões MCP"', ...)
```

- [ ] **Step 2: Rodar e confirmar falha**

Run: `deno test --allow-env supabase/functions/_shared/api/auth.test.ts`
Expected: FAIL (função ainda não aceita 2º/3º argumento; mensagem de "conexões MCP" não existe).

- [ ] **Step 3: Implementar**

Em `extractBearerToken`: trocar a constante única `TOKEN_RE` por um mapa `{ api: /^dzp_live_[0-9a-f]{64}$/, mcp: /^dzp_mcp_[0-9a-f]{64}$/ }` indexado por `expectedKind`.

Em `authenticateToken`: trocar `const kind = result?.kind ?? 'api'` + `kind !== 'api'` por `kind !== expectedKind` (mantendo o fallback `?? 'api'` — o comentário já existente sobre banco sem migration 613 continua válido). No branch `plan_token_limit` (hoje `result.kind === 'api'`), trocar para `result.kind === expectedKind`, e tornar a mensagem parametrizável por kind: um pequeno mapa `{ api: 'token(s) de API', mcp: 'conexão(ões) MCP' }` usado na interpolação da mensagem (preservando literalmente o resto do texto e `details.reason` — para `mcp` use `reason: 'mcp_connections_over_plan_limit'`, nunca reaproveitar `api_tokens_over_plan_limit`).

- [ ] **Step 4: Rodar e confirmar sucesso**

Run: `deno test --allow-env supabase/functions/_shared/api/auth.test.ts`
Expected: PASS, incluindo a suíte inteira (não só os testes novos — confirma zero regressão nos ~7 testes existentes).

- [ ] **Step 5: Rodar a suíte completa de `_shared/api/`**

Run: `deno test --allow-env --allow-read --allow-write supabase/functions/_shared/api/`
Expected: PASS (411+ testes, nenhuma regressão — mesmo número reportado no fechamento do Plano 1/N).

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/api/auth.ts supabase/functions/_shared/api/auth.test.ts
git commit -m "feat(mcp): parametriza auth.ts por kind (api|mcp), preservando o comportamento REST por padrão"
```

---

### Task 2: `_shared/mcp/jsonrpc.ts` — envelope JSON-RPC 2.0 e `CallToolResult`

**Files:**
- Create: `supabase/functions/_shared/mcp/jsonrpc.ts`
- Test: `supabase/functions/_shared/mcp/jsonrpc.test.ts`

**Interfaces:**
- Consumes: nada (módulo isolado, zero dependência de rede/banco).
- Produces:
  - `export const MCP_PROTOCOL_VERSION = '2025-06-18'`
  - `export interface JsonRpcRequest { jsonrpc: '2.0'; id: string | number | null; method: string; params?: Record<string, unknown> }`
  - `export type JsonRpcErrorCode = -32700 | -32600 | -32601 | -32602 | -32603` com constantes nomeadas `PARSE_ERROR`, `INVALID_REQUEST`, `METHOD_NOT_FOUND`, `INVALID_PARAMS`, `INTERNAL_ERROR`.
  - `export function parseJsonRpcRequest(raw: string): JsonRpcRequest` — lança `JsonRpcProtocolError` (classe nova, com `code`/`message`, SEM `status` HTTP — isso é framing JSON-RPC, não HTTP) em JSON inválido (`PARSE_ERROR`) ou shape inválido: `jsonrpc!=='2.0'`, `method` ausente/não-string, `id` de tipo errado (`INVALID_REQUEST`).
  - `export function jsonRpcResult(id: JsonRpcRequest['id'], result: unknown): Record<string, unknown>` → `{ jsonrpc: '2.0', id, result }`.
  - `export function jsonRpcError(id: JsonRpcRequest['id'], code: JsonRpcErrorCode, message: string): Record<string, unknown>` → `{ jsonrpc: '2.0', id, error: { code, message } }`.
  - `export interface CallToolResult { content: Array<{ type: 'text'; text: string }>; isError?: boolean }`
  - `export function toolSuccess(data: unknown): CallToolResult` → `{ content: [{ type: 'text', text: JSON.stringify(data) }] }` (serializa `data` cru — o MESMO `data` que a API REST devolveria em `result.data`, sem o envelope `{data,error,meta}`: o cliente MCP já sabe que é sucesso pelo `isError` ausente).
  - `export function toolErrorFromApiError(err: { code: string; message: string; details?: unknown }): CallToolResult` → `{ content: [{ type: 'text', text: JSON.stringify({ error: { code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) } }) }], isError: true }`.
  - `export function toolErrorInternal(requestId: string): CallToolResult` → mensagem genérica fixa + `request_id`, mirror exato do texto usado em `_shared/api/gateway.ts` pro branch 500 (`'Erro interno. Se persistir, informe o request_id ao suporte.'`).

- [ ] **Step 1: Escrever os testes que falham** (nomes exatos)

```ts
Deno.test('parseJsonRpcRequest: JSON inválido -> JsonRpcProtocolError código PARSE_ERROR', ...)
Deno.test('parseJsonRpcRequest: jsonrpc !== "2.0" -> INVALID_REQUEST', ...)
Deno.test('parseJsonRpcRequest: method ausente ou não-string -> INVALID_REQUEST', ...)
Deno.test('parseJsonRpcRequest: objeto válido com params ausente -> params undefined, sem lançar', ...)
Deno.test('jsonRpcResult/jsonRpcError: shape exato { jsonrpc, id, result|error }', ...)
Deno.test('toolSuccess: content é um único bloco text com JSON.stringify(data) cru (sem envelope data/error/meta)', ...)
Deno.test('toolErrorFromApiError: isError true, texto contém code e message, details omitido quando undefined', ...)
Deno.test('toolErrorInternal: nunca contém o texto de um erro arbitrário passado — só request_id fixo', ...)
```

- [ ] **Step 2: Rodar e confirmar falha**

Run: `deno test --allow-env supabase/functions/_shared/mcp/jsonrpc.test.ts`
Expected: FAIL (módulo não existe).

- [ ] **Step 3: Implementar `jsonrpc.ts`**

Sem chamada de rede/banco — puro. `JsonRpcProtocolError extends Error` com `readonly code: JsonRpcErrorCode`.

- [ ] **Step 4: Rodar e confirmar sucesso**

Run: `deno test --allow-env supabase/functions/_shared/mcp/jsonrpc.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/mcp/jsonrpc.ts supabase/functions/_shared/mcp/jsonrpc.test.ts
git commit -m "feat(mcp): envelope JSON-RPC 2.0 e CallToolResult, sem dependência de rede"
```

---

### Task 3: Manifesto de tools gerado (Fase 4) — `mcpTools.ts` + `tools.generated.ts`

**Files:**
- Create: `src/features/api/lib/mcpTools.ts`
- Test: `src/features/api/lib/__tests__/mcpTools.test.ts`
- Create (gerado, commitado): `supabase/functions/_shared/mcp/tools.generated.ts`

**Interfaces:**
- Consumes: `RESOURCE_DOCS` (`src/features/api/lib/reference/index.ts`), `schemaForType` (exportado de `src/features/api/lib/openapi.ts`), `getScopeDef` (`src/features/api/lib/apiScopes.ts`).
- Produces: `export interface McpToolDef { name: string; description: string; inputSchema: Record<string, unknown>; category: 'read' | 'write' | 'action' | 'danger' | 'admin'; scope: string | null; rateClass: 'read' | 'write' | 'send'; idempotency: 'none' | 'optional' | 'required'; method: string; path: string }` e `export function buildMcpToolManifest(resources: ApiResourceDoc[]): McpToolDef[]`. `tools.generated.ts` exporta a MESMA interface (definida localmente, self-contained — sem importar de `src/`, Deno não enxerga esse diretório) + `export const MCP_TOOLS: McpToolDef[]`.

- [ ] **Step 1: Escrever o teste que falha**

Em `mcpTools.test.ts` (mirror de `openapi.test.ts`):
```ts
it('todo endpoint de RESOURCE_DOCS vira exatamente uma tool, com nome dizpara_<id com _>')
it('categoria da tool bate com getScopeDef(scope)?.kind, ou "read" quando scope é null')
it('inputSchema é um object schema com as propriedades de path+query+body (schemaForType reaproveitado)')
it('nomes de tool são únicos')
it('o arquivo supabase/functions/_shared/mcp/tools.generated.ts commitado é idêntico ao gerado') // padrão UPDATE_MCP_TOOLS=1
```

- [ ] **Step 2: Rodar e confirmar falha**

Run: `pnpm exec vitest run src/features/api/lib/__tests__/mcpTools.test.ts`
Expected: FAIL (`mcpTools.ts` não existe).

- [ ] **Step 3: Implementar `buildMcpToolManifest`**

Para cada `endpoint` de cada `resource.endpoints`: `name = 'dizpara_' + endpoint.id.replaceAll('-', '_')`; `description = [endpoint.summary, endpoint.quotaNote].filter(Boolean).join(' ')`; `category = endpoint.scope ? (getScopeDef(endpoint.scope)?.kind ?? 'read') : 'read'`; `inputSchema` = `{ type: 'object', properties: Object.fromEntries(endpoint.params.map(p => [p.name, { ...schemaForType(p.type), description: p.description }])), required: endpoint.params.filter(p => p.required).map(p => p.name) }` (path+query+body todos achatados no MESMO objeto de propriedades — um tool call não distingue onde cada argumento "mora" na URL, só o dispatcher da Task 4 sabe remontar); `method`/`path`/`scope`/`rateClass`/`idempotency` copiados direto do endpoint.

- [ ] **Step 4: Implementar a escrita do arquivo gerado (padrão `UPDATE_MCP_TOOLS=1`)**

No próprio `mcpTools.test.ts`, serializar `buildMcpToolManifest(RESOURCE_DOCS)` como texto TS (cabeçalho com o comando de regeneração, a interface `McpToolDef` local, `export const MCP_TOOLS: McpToolDef[] = ${JSON.stringify(manifest, null, 2)}`) e, com `process.env.UPDATE_MCP_TOOLS === '1'`, `writeFileSync` em `supabase/functions/_shared/mcp/tools.generated.ts`; senão comparar o conteúdo lido contra o gerado e falhar pedindo a regeneração.

- [ ] **Step 5: Rodar com `UPDATE_MCP_TOOLS=1` para gerar o arquivo pela primeira vez**

Run: `UPDATE_MCP_TOOLS=1 pnpm exec vitest run src/features/api/lib/__tests__/mcpTools.test.ts`
Expected: cria `supabase/functions/_shared/mcp/tools.generated.ts`.

- [ ] **Step 6: Rodar de novo sem a flag e confirmar sucesso**

Run: `pnpm exec vitest run src/features/api/lib/__tests__/mcpTools.test.ts`
Expected: PASS (arquivo commitado == gerado).

- [ ] **Step 7: Conferir manualmente que `tools.generated.ts` compila em Deno isolado (sem importar nada de `src/`)**

Run: `deno check supabase/functions/_shared/mcp/tools.generated.ts`
Expected: sem erro.

- [ ] **Step 8: Commit**

```bash
git add src/features/api/lib/mcpTools.ts src/features/api/lib/__tests__/mcpTools.test.ts supabase/functions/_shared/mcp/tools.generated.ts
git commit -m "feat(mcp): gera o manifesto de tools a partir da mesma referência do openapi.json"
```

---

### Task 4: `_shared/mcp/dispatch.ts` — resolve tool → `RouteDef`, monta `ApiContext` sintético

**Files:**
- Create: `supabase/functions/_shared/mcp/dispatch.ts`
- Test: `supabase/functions/_shared/mcp/dispatch.test.ts`

**Interfaces:**
- Consumes: `MCP_TOOLS`/`McpToolDef` (Task 3, `./tools.generated.ts`); `CompiledRoute`/`matchRoute`/`normalizePath` (`_shared/api/router.ts`); `ApiContext`/`ApiResult`/`ApiError`/`AuditEntry` (`_shared/api/types.ts`); `hashRequest` (`_shared/api/idempotency.ts`).
- Produces:
  - `export function findTool(tools: McpToolDef[], name: string): McpToolDef | undefined`
  - `export function visibleTools(tools: McpToolDef[], scopes: ReadonlySet<string>): McpToolDef[]` — filtra `scope===null || scopes.has(scope)`.
  - `export async function deriveIdempotencyKey(tool: McpToolDef, args: Record<string, unknown>): Promise<string | null>` — `null` se `idempotency==='none'`; `args._idempotency_key` se string presente; senão (quando `required`) SHA-256 de `tool.name + JSON.stringify(args, Object.keys(args).sort())` via `hashRequest` reaproveitado (chamando com `method='MCP'`, `pathAndQuery=tool.name`, `rawBody=JSON.stringify(ordenado)`); `optional` sem `_idempotency_key` explícita devolve `null`.
  - `export function buildSyntheticContext(args: { tool: McpToolDef; routes: CompiledRoute[]; toolArgs: Record<string, unknown>; auth: AuthenticatedToken; sb: SupabaseLike; requestId: string }): { ctx: ApiContext; auditEntries: AuditEntry[] }` — usa `matchRoute(routes, tool.method, tool.path interpolado com toolArgs)` SÓ pra reaproveitar a extração/validação de `:params` já existente no roteador (substitui cada `:nome` do `tool.path` pelo valor de `toolArgs[nome]` antes de chamar `matchRoute`, já que o roteador espera um pathname real, não um template); separa o resto de `toolArgs` (que não virou `:param`) em query (quando o endpoint original tinha esse nome como `in: 'query'`) vs body (os demais) — a Task 3 grava em cada `McpToolDef` as 3 listas (`pathParams`/`queryParams`/`bodyParams`, nomes apenas) especificamente para a Task 4 não precisar adivinhar; `ctx.body()` resolve pro objeto body já calculado (`Promise.resolve(...)`, sem `readBodyText`/`parseJsonObject` — o corpo já chegou como JSON dentro do JSON-RPC).

> Nota pro Task 3: ajustar `McpToolDef` para incluir `pathParams: string[]`, `queryParams: string[]`, `bodyParams: string[]` (derivados de `endpoint.params` por `.in`), e regenerar o manifesto (`UPDATE_MCP_TOOLS=1`) antes de começar esta task — sem isso `buildSyntheticContext` não tem como separar os argumentos.

- [ ] **Step 1: Escrever os testes que falham**

```ts
Deno.test('visibleTools: filtra por escopo, scope=null sempre visível')
Deno.test('deriveIdempotencyKey: "none" -> null; "required" sem _idempotency_key -> hash determinístico; mesmos args em ordem diferente -> MESMO hash; args diferentes -> hash diferente')
Deno.test('deriveIdempotencyKey: "optional" sem _idempotency_key explícita -> null; com -> usa o valor literal')
Deno.test('buildSyntheticContext: :params do path preenchidos a partir de toolArgs, resto distribuído em query/body conforme pathParams/queryParams/bodyParams do McpToolDef')
Deno.test('buildSyntheticContext: path/:param inválido (ex. contém "/") -> ApiError 400, igual ao matchRoute da API REST')
```

- [ ] **Step 2: Rodar e confirmar falha**

Run: `deno test --allow-env supabase/functions/_shared/mcp/dispatch.test.ts`
Expected: FAIL.

- [ ] **Step 3: Ajustar Task 3 (campos novos) e regenerar o manifesto**

Adicionar `pathParams`/`queryParams`/`bodyParams` em `McpToolDef` (Task 3) e rodar `UPDATE_MCP_TOOLS=1 pnpm exec vitest run src/features/api/lib/__tests__/mcpTools.test.ts` de novo.

- [ ] **Step 4: Implementar `dispatch.ts`**

- [ ] **Step 5: Rodar e confirmar sucesso**

Run: `deno test --allow-env supabase/functions/_shared/mcp/dispatch.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/mcp/dispatch.ts supabase/functions/_shared/mcp/dispatch.test.ts src/features/api/lib/mcpTools.ts src/features/api/lib/__tests__/mcpTools.test.ts supabase/functions/_shared/mcp/tools.generated.ts
git commit -m "feat(mcp): resolve tool -> RouteDef e monta ApiContext sintético a partir dos argumentos JSON-RPC"
```

---

### Task 5: `_shared/mcp/gateway.ts` — pipeline HTTP + despacho JSON-RPC

**Files:**
- Create: `supabase/functions/_shared/mcp/gateway.ts`
- Test: `supabase/functions/_shared/mcp/gateway.test.ts`

**Interfaces:**
- Consumes: `verifyEdgeKey`/`extractBearerToken`/`authenticateToken`/`requireActiveSubscription` (Task 1, `_shared/api/auth.ts`, chamados com `'mcp'`); `enforceRateLimit` (`_shared/api/rate-limit.ts`, inalterado); `beginIdempotency`/`completeIdempotency`/`releaseIdempotency` (`_shared/api/idempotency.ts`, inalterado); `buildErrorResponse`/`readBodyText`/`newRequestId` (`_shared/api/http.ts`, inalterado — usados só pros erros HTTP de PRÉ-JSON-RPC); `compileRoutes`/`matchRoute` (`_shared/api/router.ts`); `MCP_TOOLS` (Task 3); `findTool`/`visibleTools`/`deriveIdempotencyKey`/`buildSyntheticContext` (Task 4); `parseJsonRpcRequest`/`jsonRpcResult`/`jsonRpcError`/`toolSuccess`/`toolErrorFromApiError`/`toolErrorInternal`/`JsonRpcProtocolError`/`MCP_PROTOCOL_VERSION` (Task 2); `ApiError`/`ApiResult` (`_shared/api/types.ts`); `logError` (`_shared/log-error.ts`, mesmo import de `_shared/api/gateway.ts`).
- Produces: `export interface McpGatewayDeps { sb: SupabaseLike; routes: CompiledRoute[]; tools: McpToolDef[]; appSecret: string }` e `export function createMcpGateway(deps: McpGatewayDeps): (req: Request) => Promise<Response>`.

- [ ] **Step 1: Escrever os testes que falham** (mirror de `gateway.test.ts`, nomes exatos)

```ts
Deno.test('OPTIONS -> 204 sem tocar o banco')
Deno.test('sem x-app-key ou errado -> 401 HTTP puro, sem tocar o banco')
Deno.test('Bearer ausente/malformado/formato dzp_live_ (não dzp_mcp_) -> 401 HTTP puro, sem RPC')
Deno.test('validate_api_token kind="api" (token de API, não MCP) -> 401 HTTP puro, mesma mensagem de token inválido')
Deno.test('assinatura inativa -> 403 HTTP puro, igual check_subscription_active da API REST')
Deno.test('mcp_enabled_for=false -> 403 HTTP puro ("Conexões MCP não estão disponíveis para esta organização no momento.")')
Deno.test('JSON-RPC malformado (não é objeto, ou method ausente) -> 200 HTTP + envelope JSON-RPC error (INVALID_REQUEST/PARSE_ERROR), nunca 400 HTTP cru')
Deno.test('initialize -> result.protocolVersion, capabilities.tools, serverInfo')
Deno.test('tools/list -> só tools visíveis pelo escopo do token (Review Focus #2)')
Deno.test('tools/call de tool inexistente -> JSON-RPC error INVALID_PARAMS (nome de tool não é um parâmetro de protocolo válido)')
Deno.test('tools/call sem o escopo da tool -> HTTP 200 + result.isError=true, NUNCA HTTP 403 cru (Review Focus #1)')
Deno.test('tools/call com rate limit estourado -> HTTP 200 + result.isError=true com mensagem de rate limit (Review Focus #1)')
Deno.test('tools/call com sucesso -> HTTP 200 + result.content[0].text é JSON.stringify(data do handler), isError ausente')
Deno.test('tools/call cujo handler lança Error genérico -> result.isError=true com mensagem GENÉRICA + request_id, nunca a message crua (Review Focus #5)')
Deno.test('tools/call idempotente: dois calls idênticos (args em ordem de chave diferente) -> UM só handlerRuns (Review Focus #4)')
Deno.test('mcp_enabled_for muda para false ENTRE duas chamadas da mesma conexão -> a segunda tools/call recusa (Review Focus #3)')
Deno.test('ping -> result vazio ({})')
Deno.test('notifications/initialized (sem id, é notification) -> HTTP 202 sem corpo, nunca uma resposta JSON-RPC (notification não tem resposta)')
```

- [ ] **Step 2: Rodar e confirmar falha**

Run: `deno test --allow-env supabase/functions/_shared/mcp/gateway.test.ts`
Expected: FAIL (`gateway.ts` não existe).

- [ ] **Step 3: Implementar `createMcpGateway`**

Pipeline (mirror comentado de `_shared/api/gateway.ts`, adaptado):
1. OPTIONS → 204 (mesmo header `Allow`, sem CORS).
2. `verifyEdgeKey(req, appSecret)`.
3. `extractBearerToken(req, 'mcp')` → `authenticateToken(sb, token, 'mcp')` → `requireActiveSubscription(sb, auth.orgId)`.
4. `sb.rpc('mcp_enabled_for', { p_org_id: auth.orgId })` → `false`/erro RPC → `ApiError(403, 'forbidden', 'Conexões MCP não estão disponíveis para esta organização no momento.')` (fail-closed: erro de RPC também nega, igual ao padrão de `requireActiveSubscription`).
5. Ler o corpo (`readBodyText`, mesmo teto de bytes) e `parseJsonRpcRequest` — erro aqui vira RESPOSTA JSON-RPC (200 HTTP + `jsonrpcError`), não HTTP cru (único ponto em que um erro de parsing abandona o padrão "erro pré-JSON-RPC é HTTP puro", porque o JSON-RPC exige isso mesmo malformado: sem conseguir ler um `id`, a spec aceita `id: null` na resposta de erro).
6. Rate limit **antes** de saber qual tool (classe `'read'`, fixa) para `initialize`/`notifications/initialized`/`ping`/`tools/list` — reaproveita `enforceRateLimit` com `routeClass:'read'`.
7. Despacho por `method`:
   - `'initialize'` → `jsonRpcResult(id, { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: 'dizpara', version: '1.0.0' } })`.
   - `'notifications/initialized'` → sem `id` (é notification) → `Response(null, { status: 202 })`, sem tentar montar resposta JSON-RPC.
   - `'ping'` → `jsonRpcResult(id, {})`.
   - `'tools/list'` → `jsonRpcResult(id, { tools: visibleTools(deps.tools, auth.scopes).map(toolToMcpSchema) })` (função pequena que projeta `McpToolDef` pro formato `{name, description, inputSchema, annotations}` da spec MCP; `annotations = { readOnlyHint: category==='read', destructiveHint: category==='danger', idempotentHint: idempotency!=='none' }`).
   - `'resources/list'` / `'prompts/list'` → `jsonRpcResult(id, { resources: [] })` / `{ prompts: [] }` (não-objetivo da spec, mas responder vazio em vez de "method not found" é o que torna o servidor um cliente clássico bem-comportado perante um host que sempre pergunta).
   - `'tools/call'` → validar `params.name` string e `params.arguments` objeto (senão `INVALID_PARAMS`); `findTool` → não achou → `INVALID_PARAMS`; achou e NÃO está em `visibleTools` (escopo) → `toolErrorFromApiError(errors.insufficientScope(tool.scope))` dentro de `jsonRpcResult` (isError, NUNCA jsonRpcError); rate-limit **pela classe da tool** (`enforceRateLimit` com `tool.rateClass` — esta é a SEGUNDA chamada de rate limit da requisição, intencional, mirror exato da ordem "rate limit (token+org) → escopo" do REST, só que agora key'd pela tool); `deriveIdempotencyKey` + `beginIdempotency`/replay; `buildSyntheticContext`; `def.handler(ctx)` → sucesso 2xx vira `toolSuccess(result.data)` + `completeIdempotency` + flush de auditoria (reaproveita `flushAudit` de `_shared/api/effects.ts`); `ApiError` lançado vira `toolErrorFromApiError` + `releaseIdempotency`; erro NÃO-`ApiError` vira `toolErrorInternal(requestId)` + log via `logError` (mesmo padrão do branch 500 da API REST) + `releaseIdempotency`.
   - método desconhecido → `jsonRpcError(id, METHOD_NOT_FOUND, ...)`.
8. Toda resposta JSON-RPC (sucesso ou erro) sai como HTTP 200 com o mesmo `Content-Type application/json; charset=utf-8` de `http.ts` — reaproveitar o `BASE_HEADERS`/`X-Request-Id` por composição direta (não dá pra usar `buildResponse`/`buildErrorResponse` como estão: eles montam o envelope `{data,error,meta}` da API REST, não o envelope JSON-RPC — escrever um `buildJsonRpcHttpResponse(body, requestId)` local em `gateway.ts` que só reaproveita as CONSTANTES de header, não as funções de montagem de corpo).

- [ ] **Step 4: Rodar e confirmar sucesso**

Run: `deno test --allow-env supabase/functions/_shared/mcp/gateway.test.ts`
Expected: PASS, todos os 18 testes do Step 1.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/mcp/gateway.ts supabase/functions/_shared/mcp/gateway.test.ts
git commit -m "feat(mcp): gateway JSON-RPC 2.0 reaproveitando auth/rate-limit/idempotencia da API REST"
```

---

### Task 6: `supabase/functions/mcp-v1/index.ts` — entrada da Edge Function

**Files:**
- Create: `supabase/functions/mcp-v1/index.ts`

**Interfaces:**
- Consumes: `createMcpGateway` (Task 5); `compileRoutes`/`allRoutes` (`_shared/api/router.ts`/`_shared/api/routes/index.ts`, REAPROVEITADOS sem nenhuma mudança — o MCP despacha pras MESMAS rotas compiladas que a API REST usa); `MCP_TOOLS` (Task 3).
- Produces: `Deno.serve(handle)` ligado ao ambiente (mirror exato de `api-v1/index.ts`).

- [ ] **Step 1: Implementar** (mirror literal de `api-v1/index.ts`, trocando `createGateway`→`createMcpGateway`, `appSecret: Deno.env.get('API_EDGE_SECRET')` → `Deno.env.get('MCP_EDGE_SECRET') ?? ''` — segredo de borda PRÓPRIO do MCP, nunca reaproveitar `API_EDGE_SECRET`, mesmo princípio de isolamento de `MCP_EDGE_SECRET` citado na spec)

```ts
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { createMcpGateway } from '../_shared/mcp/gateway.ts'
import { MCP_TOOLS } from '../_shared/mcp/tools.generated.ts'
import { allRoutes } from '../_shared/api/routes/index.ts'
import { compileRoutes } from '../_shared/api/router.ts'

const sb = createClient(/* igual api-v1 */)
const handle = createMcpGateway({
  sb,
  routes: compileRoutes(allRoutes),
  tools: MCP_TOOLS,
  appSecret: Deno.env.get('MCP_EDGE_SECRET') ?? '',
})
Deno.serve(handle)
```

- [ ] **Step 2: Checar compilação Deno isolada**

Run: `deno check supabase/functions/mcp-v1/index.ts`
Expected: sem erro (compila com os MESMOS `routes` que `api-v1` — prova em compile-time que não há motor paralelo: literalmente o mesmo `compileRoutes(allRoutes)`).

- [ ] **Step 3: Commit**

```bash
git add supabase/functions/mcp-v1/index.ts
git commit -m "feat(mcp): Edge Function mcp-v1, entrada fina igual api-v1"
```

---

### Task 7: Fim a fim — concorrência, idempotência e backpressure numa tool paga/destrutiva real (Fase 9)

**Files:**
- Test: `supabase/functions/_shared/mcp/gateway.test.ts` (extensão da suíte da Task 5, não um arquivo novo)

**Interfaces:**
- Consumes: tudo das Tasks 1–6; a rota real `POST /campaigns/:id/dispatch` (`dizpara_campaigns_dispatch`, `_shared/api/routes/campaigns.ts`, já tem `takeDispatchLock`/`check_rate_limit` dentro do PRÓPRIO handler) e uma rota de delete real (`DELETE /leads/:id`, `dizpara_leads_delete`) como representantes das categorias "Disparar/pago" e "Apagar".
- Produces: nada novo de produção — só prova, com o cliente supabase falso devolvendo os MESMOS RPCs que as rotas reais chamam (`check_rate_limit`, `try_count_whatsapp_campaign_dispatch`, etc. — mockados como em `campaigns.test.ts`), que o caminho MCP herda a trava de concorrência e o rate limit da PRÓPRIA rota, sem nenhum código novo no gateway MCP pra isso.

- [ ] **Step 1: Escrever os testes que falham**

```ts
Deno.test('tools/call dizpara_campaigns_dispatch duas vezes em sequência rápida -> a 2ª cai no mesmo 409 conflict que a API REST (takeDispatchLock herdado), como isError=true')
Deno.test('tools/call dizpara_leads_delete sem o escopo leads:delete -> isError=true, NUNCA chega a tocar a tabela leads (fakeSb sem handler de delete gravado, calls não registra DELETE)')
Deno.test('rajada de 10 tools/call de dizpara_leads_search (classe read) além do limite por minuto do plano -> as excedentes voltam isError=true com a mensagem de rate_limited, a conexão nunca é bloqueada globalmente (as de outras tools continuam passando)')
```

- [ ] **Step 2: Rodar e confirmar falha**

Run: `deno test --allow-env supabase/functions/_shared/mcp/gateway.test.ts`
Expected: FAIL nos 3 testes novos (handlers reais ainda não estão ligados no `routes` de teste — este teste usa `allRoutes` de verdade, não a tabela de rotas fake da Task 5, então precisa do `fakeSb` cobrir os RPCs que `campaigns.ts`/`leads.ts` chamam de verdade).

- [ ] **Step 3: Ajustar o `fakeSb` do teste pra cobrir os RPCs reais necessários**

Reaproveitar o padrão de mock já usado em `_shared/api/routes/campaigns.test.ts`/`leads-actions.test.ts` (ver esses arquivos como referência direta de quais `rpc()`/`from()` mockar).

- [ ] **Step 4: Rodar e confirmar sucesso**

Run: `deno test --allow-env supabase/functions/_shared/mcp/gateway.test.ts`
Expected: PASS.

- [ ] **Step 5: Rodar a suíte Deno inteira (regressão)**

Run: `deno test --allow-env --allow-read --allow-write supabase/functions/`
Expected: PASS, nenhuma regressão em `_shared/api/*` nem nas Edge Functions existentes.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/mcp/gateway.test.ts
git commit -m "test(mcp): prova que tools pagas/destrutivas herdam a trava de concorrência e o rate limit do handler REST, sem motor paralelo"
```

---

## Definition of Done

- Todas as 7 tasks com testes passando (Deno: `_shared/mcp/*`, `_shared/api/auth.test.ts`, suíte completa de `supabase/functions/`; Vitest: `mcpTools.test.ts`).
- `deno check` limpo em `mcp-v1/index.ts` e em todo `_shared/mcp/*.ts`.
- Revisão de segurança (`security-reviewer`) focada nos 5 itens de Review Focus + no Task 1 (arquivo de auth já em produção) — todo achado MAJOR/MINOR corrigido e reconfirmado por nova rodada, nunca só releitura.
- Revisão de banco (`database-reviewer`) só se alguma task precisar tocar SQL novo (nenhuma task deste plano cria migration — `mcp_enabled_for` já existe do Plano 1/N).
- Revisão de código (`code-reviewer`) na branch inteira ao final, mesmo padrão de fechamento do Plano 1/N (dispatch único de correções, re-revisão escopada).
- Deploy real (fora deste plano, gatilho humano ou autorização explícita equivalente): subir `_shared/api/auth.ts` (Task 1) + `_shared/mcp/*` + `mcp-v1/index.ts` nessa ordem (CLAUDE.md: `_shared` antes do `index.ts`), `MCP_EDGE_SECRET` configurado no ambiente, boot-health-check (`initialize` sem auth → 401; com Bearer `dzp_mcp_` real de uma conexão de teste → 200 + `protocolVersion`), e teste ao vivo real com um cliente MCP de verdade (Claude Code via `claude mcp add --transport http`) batendo na org do dono.
