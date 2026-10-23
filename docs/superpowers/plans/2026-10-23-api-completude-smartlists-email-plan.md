# API/MCP completude — Smart Lists (CRUD) e Conexões de e-mail (leitura) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fechar as duas lacunas de menor risco da auditoria de completude da API/MCP de 2026-10-23: permitir criar/editar/excluir Smart Lists via API (hoje só leitura) e permitir descobrir conexões de e-mail (SMTP) via API (hoje não existe nenhuma rota) — pra que uma campanha de e-mail criada via `POST /campaigns` consiga saber qual `email_config_id` usar sem abrir a tela.

**Architecture:** Seguir exatamente os padrões já estabelecidos no gateway `api-v1`: `defineRoute` + `s.object` (`_shared/api/validate.ts`) pra validação, `unwrap`/`mapRpcError` pra erros de banco, escopos por recurso espelhados em `_shared/api/types.ts` (backend, `API_SCOPES`) e `src/features/api/lib/apiScopes.ts` (frontend, `ScopePicker`), e os três artefatos GERADOS do código (`docs/api/routes.snapshot.json`, `docs/api/openapi.json`, `supabase/functions/_shared/mcp/tools.generated.ts` + `docs/mcp/tools.json`) regenerados por teste — nunca editados à mão. `GET /smart-lists*` já existe (`smart-lists.ts`); este plano adiciona `POST`/`PATCH`/`DELETE` ao mesmo arquivo. `GET /email-configs*` é rota nova, modelada byte-a-byte em `whatsapp.ts` (mesmo padrão de "listar conexão sem credencial").

**Tech Stack:** Deno (Edge Functions, `supabase/functions/_shared/api/`), TypeScript, Vitest (testes de documentação/OpenAPI/MCP em `src/`), PostgreSQL (migrations).

**Spec:** Nenhum spec separado em `docs/superpowers/specs/` — o escopo foi validado diretamente com o dono na conversa que originou este plano (auditoria de completude API/MCP vs. app, 3 forks de pesquisa em paralelo, 2026-10-23). Decisões de produto já tomadas pelo dono: **raio de busca de leads continua bloqueado** e **rotação de segredos não entra neste plano** — nenhum dos dois é tocado aqui.

## Global Constraints

- Toda query de rota nova filtra por `org_id` explicitamente (`ctx.sb` é `service_role` e ignora RLS — RLS não protege nada aqui).
- Toda rota de escrita chama `ctx.audit({...})` no caminho de sucesso.
- Nenhuma rota reimplementa checagem de permissão em TypeScript: a permissão é imposta pela lista de ESCOPOS EFETIVOS do token (`validate_api_token`, que já reavalia a permissão do dono a cada requisição) — a rota só declara `scope: '...'` no `defineRoute` e confia nisso, nunca faz uma query extra em `profiles.permissions`.
- Toda migration que reescreve uma função já existente (`CREATE OR REPLACE FUNCTION`) parte da definição VIVA no banco (`pg_get_functiondef`, lida por SSH/dry-run), nunca da migration mais antiga que a criou.
- `color` de smart list usa o mesmo padrão já usado 2x no projeto (`groups.ts`, `forms.ts`): `HEX_COLOR_RE` redefinido LOCALMENTE no arquivo da rota, nunca importado de outro módulo de rota.
- Nenhuma coluna de credencial de `email_configs` (senha/segredo SMTP) pode aparecer em uma resposta da API — a lista de colunas é uma whitelist fixa, nunca `select('*')`.
- Dry-run de toda migration em transação (`BEGIN;`/`ROLLBACK;`) via SSH antes de aplicar de verdade, conforme runbook do projeto.

## Review Focus

- **Criar/editar smart list numa org no plano Básico** — hoje, sem tratamento, o trigger `check_smart_list_plan_limit` lançaria `RAISE EXCEPTION 'SMART_LIST_NOT_ALLOWED'` (SQLSTATE `P0001`), que `mapRpcError` traduziria para um `400 invalid_request` com a mensagem crua `SMART_LIST_NOT_ALLOWED` — confuso e com o código HTTP errado. A rota precisa checar `ctx.plan === 'basico'` ANTES do insert/update e responder `402 plan_limit_reached` com mensagem legível, igual ao padrão já usado em `campaigns-actions.ts` (`SEQUENCE_PLANS.includes(ctx.plan)`).
- **Excluir uma smart list referenciada por uma campanha recorrente** — `campaign_schedules.audience_smart_list_id` é uma FK `REFERENCES smart_lists(id) ON DELETE SET NULL`, mas existe um CHECK (`campaign_schedules_audience_shape`, ver `groups.ts:186-204` pro padrão análogo com `audience_lead_group_id`) que provavelmente exige o campo preenchido quando `audience_kind='smart_list'` — o que faria o `DELETE` estourar um `23514` genérico do banco em vez de uma mensagem clara. Precisa do mesmo tratamento preventivo que `groups.ts` já tem (`assertNoRecurringSchedule`), adaptado pra `audience_smart_list_id`.
- **Nome duplicado de smart list** — confirmar se existe uma constraint de unicidade por organização (como `lead_groups_org_lower_name_key` em `lead_groups`) antes de assumir que duplicar é permitido ou proibido; não adivinhar.
- **Escopo novo (`smartlists:write`/`email:read`) some quando o dono do token perde a permissão** — o mecanismo já existe (`validate_api_token` reavalia a cada requisição), mas cada escopo NOVO precisa do próprio teste provando isso, não herdar por suposição de que "o mecanismo geral funciona".
- **`filters` inválido num `PATCH` parcial** — se o corpo do PATCH só manda `{name: "novo nome"}` sem `filters`, a rota não pode validar/reescrever `filters` à toa (regra não tocada continua como estava); mas se `filters` VIER no corpo, tem que passar pela mesma validação de `parseSmartListRules` que o `GET` já usa, senão a API aceitaria uma smart list que ela mesma não consegue avaliar depois.

---

## Task 1: Escopo `smartlists:write` — banco, backend e frontend

**Files:**
- Create: `supabase/migrations/<próximo-número>_api_smartlists_write_scope.sql`
- Modify: `supabase/functions/_shared/api/types.ts` (array `API_SCOPES`, linha ~22)
- Modify: `src/features/api/lib/apiScopes.ts` (linha ~98, ao lado de `smartlists:read`)
- Test: localizar o teste de paridade escopos-TS vs escopos-banco (grep por `API_SCOPES` em `*.test.ts` dentro de `supabase/functions/_shared/api/`) e rodá-lo

**Interfaces:**
- Produces: string de escopo `'smartlists:write'`, reconhecida por `API_SCOPES`/`ApiScope` (backend), pela função SQL de escopos permitidos e pela função SQL de mapeamento escopo→permissão, e selecionável no `ScopePicker` do frontend.

- [ ] **Step 1: Ler a definição viva das duas funções SQL envolvidas**

Via SSH/dry-run: `SELECT pg_get_functiondef('public.api_token_allowed_scopes'::regproc)` (lista de escopos válidos) e a função que mapeia escopo→permissão dentro de `validate_api_token` (confirmar o nome exato — migrations 565/571/624 mostram o padrão `WHEN 'smartlists:read' THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_smart_lists')`, mas a migration 624 é só a mais recente que toquei — pode já ter mudado). Não copiar de nenhuma migration antiga sem confirmar contra a definição viva.

- [ ] **Step 2: Escrever a migration**

`CREATE OR REPLACE FUNCTION` das DUAS funções, colando a definição viva inteira +:
- `'smartlists:write'` na lista de escopos válidos, ao lado de `'smartlists:read'`.
- `WHEN 'smartlists:write' THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_smart_lists')` no mapeamento (mesma permissão de `smartlists:read` — é a mesma tela/feature).

Preservar comentário de cabeçalho explicando a mudança, no estilo das migrations já existentes deste projeto (ex.: `590_cycle_frozen_until_paid.sql`).

- [ ] **Step 3: Dry-run em transação via SSH**

`BEGIN;` + a migration + `SELECT has_function_privilege('service_role', 'public.api_token_allowed_scopes()', 'EXECUTE')` (e o equivalente pra outra função) + `ROLLBACK;`. Confirmar que os GRANTs não mudaram em relação a antes.

- [ ] **Step 4: Adicionar o escopo em `types.ts`**

Em `API_SCOPES` (linha ~22): trocar `'smartlists:read',` por `'smartlists:read', 'smartlists:write',`.

- [ ] **Step 5: Adicionar o escopo em `apiScopes.ts`**

Ao lado da entrada `smartlists:read` (linha ~98): `{ id: 'smartlists:write', group: 'smartlists', kind: 'write', label: 'Gerenciar Smart Lists', description: 'Criar, alterar e excluir smart lists.' }` — mesmo formato de `groups:write`/`forms:write` (linhas 97/88 do mesmo arquivo).

- [ ] **Step 6: Rodar o teste de paridade de escopos**

Identificar e rodar o teste que compara `API_SCOPES` (TS) contra a função SQL (provavelmente em `registry.test.ts` ou arquivo próprio — grep primeiro). Expected: PASS. Ao ler esse teste, confirmar se ele já itera genericamente sobre TODOS os escopos de `API_SCOPES` (nesse caso `smartlists:write` já fica coberto de graça) ou se é uma lista hardcoded por escopo (nesse caso, adicionar `smartlists:write` à lista manualmente E escrever um teste específico provando que o escopo some da lista efetiva do token quando `can_access_smart_lists` é revogado do dono).

- [ ] **Step 7: Aplicar a migration em produção via SSH**

Seguir o runbook (`Acessos/Servidor VPS.md`): `docker exec -i dizpara_supabase-db-1 psql -U supabase_admin -d postgres < arquivo.sql` (usar `supabase_admin`, não `postgres` — a migration faz `CREATE OR REPLACE FUNCTION` em funções já existentes).

- [ ] **Step 8: Commit**

```bash
git add supabase/migrations/<arquivo>.sql supabase/functions/_shared/api/types.ts src/features/api/lib/apiScopes.ts
git commit -m "feat(api): adiciona escopo smartlists:write"
```

---

## Task 2: `POST /smart-lists` (criar)

**Files:**
- Modify: `supabase/functions/_shared/api/routes/smart-lists.ts`
- Test: `supabase/functions/_shared/api/routes/smart-lists.test.ts` (criar — não existe hoje; confirmar com `ls` antes)

**Interfaces:**
- Consumes: `parseSmartListRules(filters: unknown): SmartListRule[]` (já exportada em `smart-lists.ts`) para validar `filters.rules` antes do insert.
- Consumes: `errors.planLimit(message, details?)`, `errors.invalid(message)`, `created(data)` (de `../types.ts`/`../http.ts`, já usados em outras rotas).
- Produces: `POST /smart-lists`, escopo `smartlists:write`, rateClass `write`, idempotency `optional` (mesmo padrão de `POST /groups`).

- [ ] **Step 1: Escrever os testes falhando**

```ts
Deno.test('POST /smart-lists: org no plano básico -> 402 plan_limit_reached, nada é criado', async () => {
  const { ctx } = makeTestContext({ fake: makeFakeSb(), method: 'POST', path: '/smart-lists', plan: 'basico', body: { name: 'Teste', filters: { operator: 'AND', rules: [] } } })
  const err = await apiError(() => route('POST', '/smart-lists').handler(ctx))
  assertEquals([err.status, err.code], [402, 'plan_limit_reached'])
})

Deno.test('POST /smart-lists: cria com nome, cor e filtros válidos; audita; filtros inválidos -> 422 antes de inserir', async () => {
  // corpo válido -> 201, ctx.audit chamado com action 'smart_list_created', insert carrega org_id
  // corpo com filters.rules[0].field desconhecido -> 422 (mesmo erro de parseSmartListRules), SEM insert
})
```

Antes de escrever o teste de nome duplicado: checar se `smart_lists` tem alguma constraint de unicidade por org (`\d smart_lists` via SSH, ou grep por `smart_lists.*unique`/`CREATE UNIQUE INDEX.*smart_lists` nas migrations). Se existir, escrever um teste de `23505 -> 409 conflict` (mesmo padrão de `throwIfDuplicateName` em `groups.ts:148-150`); se não existir, documentar no comentário da rota que nomes duplicados são permitidos de propósito (mesmo comportamento da UI hoje) e não escrever esse teste.

- [ ] **Step 2: Rodar e confirmar que falham**

`deno test --allow-env --allow-read _shared/api/routes/smart-lists.test.ts` — esperado: `route('POST', '/smart-lists')` lança "rota não encontrada".

- [ ] **Step 3: Implementar `POST /smart-lists`**

Schema de validação (`s.object`, mesmo import de `../validate.ts` já usado em `groups.ts`):
```ts
const createSchema = s.object({
  name: s.string({ min: 2, max: 50 }),
  color: s.string({ pattern: HEX_COLOR_RE, patternMessage: HEX_COLOR_MESSAGE }).optional(),
  filters: s.object({ operator: s.enum(['AND']).optional(), rules: s.array(s.unknown()) }).optional(),
})
```
No handler: `if (ctx.plan === 'basico') throw errors.planLimit('Smart Lists não estão disponíveis no plano Básico. Faça upgrade para o plano Starter ou superior.')` ANTES de tocar no banco; validar `filters` com `parseSmartListRules(body.filters ?? { operator: 'AND', rules: [] })` (lança 422 se inválido — mesma função que `GET` já usa, garante que a API nunca cria algo que ela mesma não consegue avaliar depois); inserir em `smart_lists` com `org_id: ctx.orgId`, `color: body.color ?? '#3B82F6'` (mesmo default da UI, `COLORS[0]` em `SmartLists.tsx`); `ctx.audit({ action: 'smart_list_created', entityName: row.name, metadata: { smart_list_id: row.id } })`; responder `created({...row, lead_count: null})` (ou calcular — decisão livre, mas documentar na rota: lista recém-criada pode ter 0 regras, então `lead_count` seria sempre 0; mais simples omitir ou retornar 0 direto, sem chamar `countMatchingLeads`).

Definir `HEX_COLOR_RE`/`HEX_COLOR_MESSAGE` localmente no topo de `smart-lists.ts` (mesmo valor de `groups.ts`, redefinido — convenção do projeto).

- [ ] **Step 4: Rodar os testes, confirmar que passam**

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/api/routes/smart-lists.ts supabase/functions/_shared/api/routes/smart-lists.test.ts
git commit -m "feat(api): adiciona POST /smart-lists"
```

---

## Task 3: `PATCH /smart-lists/:id` (editar)

**Files:**
- Modify: `supabase/functions/_shared/api/routes/smart-lists.ts`
- Test: `supabase/functions/_shared/api/routes/smart-lists.test.ts`

**Interfaces:**
- Consumes: `loadSmartList(ctx, id)` (já existe em `smart-lists.ts`) para carregar e confirmar que a lista é da org.
- Produces: `PATCH /smart-lists/:id`, escopo `smartlists:write`, rateClass `write`, idempotency `none` (mesmo padrão de `PATCH /groups/:id`).

- [ ] **Step 1: Escrever os testes falhando**

- PATCH só com `{name: "Outro nome"}` (sem `filters`) -> 200, `filters` da linha não muda.
- PATCH com `{filters: {...regra inválida...}}` -> 422, update não acontece.
- PATCH de smart list de outra org -> 404.
- PATCH numa org no plano básico -> 402 (mesmo tratamento do create).
- Corpo vazio (`{}`) -> 400 `invalid_request` ("Envie ao menos um campo para alterar."), mesmo padrão de `groups.ts:346`.

- [ ] **Step 2: Rodar e confirmar que falham**

- [ ] **Step 3: Implementar `PATCH /smart-lists/:id`**

```ts
const updateSchema = s.object({
  name: s.string({ min: 2, max: 50 }).optional(),
  color: s.string({ pattern: HEX_COLOR_RE, patternMessage: HEX_COLOR_MESSAGE }).optional(),
  filters: s.object({ operator: s.enum(['AND']).optional(), rules: s.array(s.unknown()) }).optional(),
})
```
Carregar a smart list com `loadSmartList(ctx, id)` primeiro (dá 404 se não for da org); checar plano básico igual ao create; se `body.filters` veio, validar com `parseSmartListRules` ANTES de montar o patch; `update(patch).eq('id', id).eq('org_id', ctx.orgId)`; reler e devolver via `loadSmartList` de novo (ou reaproveitar a linha); `ctx.audit({ action: 'smart_list_updated', ..., metadata: { changed: Object.keys(patch) } })`.

- [ ] **Step 4: Rodar os testes, confirmar que passam**

- [ ] **Step 5: Commit**

---

## Task 4: `DELETE /smart-lists/:id` (excluir)

**Files:**
- Modify: `supabase/functions/_shared/api/routes/smart-lists.ts`
- Test: `supabase/functions/_shared/api/routes/smart-lists.test.ts`

**Interfaces:**
- Produces: `DELETE /smart-lists/:id`, escopo `smartlists:write`, rateClass `write`, idempotency `none` (mesmo padrão de `DELETE /groups/:id`).

- [ ] **Step 1: Confirmar o comportamento real do CHECK de `campaign_schedules`**

Ler `campaign_schedules_audience_shape` (grep pelo nome da constraint nas migrations, ou `pg_get_constraintdef` via SSH) pra confirmar que ela exige `audience_smart_list_id` preenchido quando `audience_kind='smart_list'` — mesma suposição já confirmada para `audience_lead_group_id`/`'lead_group'` em `groups.ts`. Se confirmado, replicar `assertNoRecurringSchedule` (groups.ts:198-204) trocando a coluna pra `audience_smart_list_id` e a mensagem de erro pra citar "smart list" em vez de "grupo".

- [ ] **Step 2: Escrever os testes falhando**

- DELETE de smart list referenciada por uma `campaign_schedules` ativa -> 409 `conflict`, com `reason: 'used_by_campaign_schedule'`.
- DELETE de smart list sem recorrência -> 200/204, `ctx.audit` chamado com `action: 'smart_list_deleted'`.
- DELETE de outra org / inexistente -> 404.

- [ ] **Step 3: Rodar e confirmar que falham**

- [ ] **Step 4: Implementar `DELETE /smart-lists/:id`**

Carregar com `loadSmartList` (404 se não for da org); chamar a checagem de recorrência do Step 1; `delete().eq('id', id).eq('org_id', ctx.orgId).select('id')`; se `res.error?.code === '23514'` (corrida: recorrência criada entre a checagem e o delete) cair no MESMO erro de "em uso"; `ctx.audit(...)`; responder `deleted(id)`.

- [ ] **Step 5: Rodar os testes, confirmar que passam**

- [ ] **Step 6: Commit**

---

## Task 5: Documentação e artefatos gerados (Smart Lists)

**Files:**
- Modify: `src/features/api/lib/reference/smartLists.ts`
- Modify (gerados, nunca à mão): `docs/api/routes.snapshot.json`, `docs/api/openapi.json`, `supabase/functions/_shared/mcp/tools.generated.ts`, `docs/mcp/tools.json`

**Interfaces:**
- Consumes: os 3 endpoints novos (`POST`/`PATCH`/`DELETE /smart-lists`) já implementados nas Tasks 2-4.

- [ ] **Step 1: Documentar os 3 endpoints em `reference/smartLists.ts`**

Seguir o formato já usado pelos 3 endpoints `GET` existentes no mesmo arquivo (summary, description, responseExample, params, errors) — usar `campaigns.ts` (reference) como segundo exemplo de endpoint de escrita com `successStatus`/idempotency documentados.

- [ ] **Step 2: Regenerar o snapshot de rotas**

```bash
UPDATE_API_SNAPSHOT=1 deno test --allow-env --allow-read --allow-write _shared/api/routes/snapshot.test.ts
```

- [ ] **Step 3: Regenerar o OpenAPI**

```bash
UPDATE_OPENAPI=1 pnpm exec vitest run src/features/api/lib/__tests__/openapi.test.ts
```

- [ ] **Step 4: Regenerar as tools MCP**

```bash
UPDATE_MCP_TOOLS=1 pnpm exec vitest run src/features/api/lib/__tests__/mcpTools.test.ts
```

- [ ] **Step 5: Rodar os 3 testes de novo SEM a flag `UPDATE_*`, confirmar que agora passam (arquivo committed == gerado)**

- [ ] **Step 6: Commit**

```bash
git add src/features/api/lib/reference/smartLists.ts docs/api/routes.snapshot.json docs/api/openapi.json supabase/functions/_shared/mcp/tools.generated.ts docs/mcp/tools.json
git commit -m "docs(api): documenta POST/PATCH/DELETE smart-lists e regenera artefatos"
```

---

## Task 6: Escopo `email:read` — banco, backend e frontend

**Files:**
- Create: `supabase/migrations/<próximo-número>_api_email_configs_read_scope.sql`
- Modify: `supabase/functions/_shared/api/types.ts`
- Modify: `src/features/api/lib/apiScopes.ts`

**Interfaces:**
- Produces: string de escopo `'email:read'`, mapeada para a permissão `can_access_connections` (MESMA permissão de `whatsapp:read` — é a mesma tela "Conexões").

- [ ] **Step 1: Ler a definição viva das mesmas duas funções da Task 1** (pode já estar em memória se a Task 1 rodou antes nesta mesma sessão de implementação; se não, repetir o Step 1 da Task 1).

- [ ] **Step 2: Escrever a migration**

Adicionar `'email:read'` à lista de escopos válidos e `WHEN 'email:read' THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_connections')` ao mapeamento — linha irmã de `WHEN 'whatsapp:read' THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_connections')` (migration 624, confirmar contra a definição viva).

- [ ] **Step 3: Dry-run via SSH, confirmar GRANTs preservados**

- [ ] **Step 4: Adicionar `'email:read'` a `API_SCOPES`** (`types.ts`, ao lado de `'whatsapp:read',`)

- [ ] **Step 5: Adicionar o grupo e o escopo em `apiScopes.ts`**

Novo grupo (ao lado do grupo `whatsapp`, linha ~53): `{ id: 'email', label: 'E-mail', description: 'Conexões de e-mail (SMTP)' }`; novo escopo: `{ id: 'email:read', group: 'email', kind: 'read', label: 'Ler conexões de e-mail', description: 'Consultar as conexões de e-mail (SMTP) da organização, sem credenciais.' }`.

- [ ] **Step 6: Rodar o teste de paridade de escopos, confirmar PASS**

- [ ] **Step 7: Aplicar a migration em produção via SSH**

- [ ] **Step 8: Commit**

---

## Task 7: `GET /email-configs` e `GET /email-configs/:id`

**Files:**
- Create: `supabase/functions/_shared/api/routes/email-configs.ts`
- Modify: `supabase/functions/_shared/api/routes/index.ts` (importar e espalhar `emailConfigRoutes` em `allRoutes`)
- Test: Create `supabase/functions/_shared/api/routes/email-configs.test.ts`

**Interfaces:**
- Produces: `emailConfigRoutes: RouteDef[]` exportado, consumido por `index.ts`.
- Produces: `GET /email-configs` (lista, sem paginação — teto de poucas conexões por plano, mesmo raciocínio de `whatsapp.ts` pras instâncias) e `GET /email-configs/:id`, escopo `email:read`, rateClass `read`, idempotency `none`.

- [ ] **Step 1: Escrever os testes falhando**

```ts
Deno.test('GET /email-configs: lista da org, sem smtp_password nem nenhuma credencial', async () => {
  // confirmar que a coluna selecionada NUNCA inclui algo como smtp_password/smtp_pass
  // confirmar isolação por org (hasFilter eq org_id)
})

Deno.test('GET /email-configs/:id: detalhe sem credencial; outra org -> 404; id malformado -> 400', async () => {})
```

- [ ] **Step 2: Rodar e confirmar que falham** (módulo não existe)

- [ ] **Step 3: Implementar `email-configs.ts`**

Modelar em `whatsapp.ts` (instâncias): mesma estrutura de arquivo, mesmo `requireUuid`, mesmo `unwrap`/`errors.notFound`. Whitelist de colunas (confirmada em `Connections.tsx:183`, idêntica ao que a própria tela já lê — não inclui nenhuma credencial):
```ts
const EMAIL_CONFIG_COLUMNS = 'id,name,provider,smtp_host,smtp_port,smtp_user,from_name,from_email,is_verified,created_at'
```
Comentário de cabeçalho explicando a whitelist (mesmo estilo de `whatsapp.ts:23-32`): citar explicitamente que a senha/credencial SMTP (nome real da coluna — conferir no schema real da tabela `email_configs` antes de escrever o comentário, não adivinhar) fica de fora.

`listEmailConfigs`: `ctx.sb.from('email_configs').select(EMAIL_CONFIG_COLUMNS).eq('org_id', ctx.orgId).order('created_at', {ascending: true}).order('id', {ascending: true}).limit(100)` (mesmo teto defensivo de `MAX_INSTANCES` em `whatsapp.ts`); `getEmailConfig`: busca por id + org, 404 se não achar.

- [ ] **Step 4: Registrar em `index.ts`**

Import `emailConfigRoutes` de `./email-configs.ts`; adicionar `...emailConfigRoutes` ao array `allRoutes` (ordem alfabética aproximada com os demais, ou ao lado de `whatsappRoutes`).

- [ ] **Step 5: Rodar os testes, confirmar que passam**

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/api/routes/email-configs.ts supabase/functions/_shared/api/routes/email-configs.test.ts supabase/functions/_shared/api/routes/index.ts
git commit -m "feat(api): adiciona GET /email-configs e GET /email-configs/:id"
```

---

## Task 8: Documentação e artefatos gerados (Email configs)

**Files:**
- Create: `src/features/api/lib/reference/emailConfigs.ts`
- Modify: `src/features/api/lib/reference/index.ts` (registrar a nova seção)
- Modify (gerados): `docs/api/routes.snapshot.json`, `docs/api/openapi.json`, `supabase/functions/_shared/mcp/tools.generated.ts`, `docs/mcp/tools.json`

**Interfaces:**
- Consumes: `GET /email-configs`/`GET /email-configs/:id` da Task 7.

- [ ] **Step 1: Criar `reference/emailConfigs.ts`**

Modelar em `reference/whatsappInstances.ts` (mesmo par list+detail, mesma forma de `responseExample`).

- [ ] **Step 2: Registrar em `reference/index.ts`**

Mesmo padrão de import/export dos outros `RESOURCE_DOCS` (conferir o nome exato da constante agregadora lendo o arquivo).

- [ ] **Step 3: Regenerar snapshot, openapi e tools MCP** (mesmos 3 comandos da Task 5, Steps 2-4)

- [ ] **Step 4: Rodar os 3 testes sem a flag `UPDATE_*`, confirmar PASS**

- [ ] **Step 5: Atualizar a Central de Ajuda / artigo "Conectando seu sistema via API"**

Se o artigo (`src/features/legal/Ajuda.tsx`, seção `api-integracoes`) ou a skill `integrations/claude-skill-dizpara-leads` mencionar a lista de recursos disponíveis pela API, adicionar e-mail/smart lists à lista — conferir se existe essa listagem antes de editar à toa.

- [ ] **Step 6: Commit**

```bash
git add src/features/api/lib/reference/emailConfigs.ts src/features/api/lib/reference/index.ts docs/api/routes.snapshot.json docs/api/openapi.json supabase/functions/_shared/mcp/tools.generated.ts docs/mcp/tools.json
git commit -m "docs(api): documenta GET /email-configs e regenera artefatos"
```

---

## Verificação final (todo o plano)

- [ ] `npx tsc -b` limpo (raiz do repo).
- [ ] `deno test --allow-env --allow-read --allow-net` (dentro de `supabase/functions/`) — suíte completa Deno verde.
- [ ] `pnpm vitest run` (raiz do repo) — suíte completa Vitest verde.
- [ ] `pnpm build` limpo.
- [ ] Rodar `code-reviewer`/`security-reviewer` no diff completo das 8 tasks; fechar qualquer MAJOR/MINOR achado (regra do projeto: sem exceção).
- [ ] Deploy de backend (SFTP + restart do container `functions`) e smoke test real (`GET /v1/me` com um token de teste válido; `POST /smart-lists` real, seguido de `DELETE` pra não deixar lixo).
- [ ] Deploy de frontend (Easypanel) se `apiScopes.ts`/Ajuda mudaram, confirmado por conteúdo real do bundle publicado.
