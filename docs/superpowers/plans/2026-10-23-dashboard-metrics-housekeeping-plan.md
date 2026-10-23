# Métricas de Dashboard na API + 3 pendências de housekeeping Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expor as métricas agregadas que o Dashboard já usa (via `GET /analytics/summary`) pela API/MCP, e fechar 3 pendências pequenas deixadas de propósito na revisão final do plano de Smart Lists/Email Configs.

**Architecture:** O Dashboard (`src/features/dashboard/Dashboard.tsx`) já usa 4 RPCs de agregação prontas (`campaign_stats`, `get_leads_by_day_30`, `get_leads_by_state_30`, `lead_score_stats`) — nenhuma lógica nova de agregação é necessária, só uma rota `GET /analytics/summary` que as chama e monta a resposta. As 3 pendências são fixes mecânicos já totalmente mapeados por pesquisa prévia (ver cada task).

**Tech Stack:** Deno (Edge Functions, `supabase/functions/_shared/api/`), TypeScript, Vitest (testes de documentação/OpenAPI/MCP em `src/`).

**Spec:** Nenhum spec separado — escopo validado diretamente com o dono. Fluxos PLUS (`flow_automation_runs`, mostrado no Dashboard só pra admin) fica DE FORA das métricas expostas — o dono decidiu que Automações nesta rodada é só o motor clássico; replicar essa decisão aqui por consistência (não expor `flowRuns24h`).

## Global Constraints

- Toda query de rota nova filtra por `org_id` explicitamente (`ctx.sb` é `service_role` e ignora RLS).
- Rota só-leitura: `GET /analytics/summary`, sem escrita.
- Escopo novo: `analytics:read`.
- Os 3 fixes de housekeeping (Task 4) tocam só `smart-lists.ts`/`smart-lists.test.ts`/`apiScopes.ts` — não misturar com as Tasks 1-3 (analytics) no mesmo commit.

## Review Focus

- `campaign_stats`/`lead_score_stats` retornam `null`/ausente pra organização sem nenhuma campanha/lead ainda — a rota precisa devolver zeros sensatos, não quebrar.
- `get_leads_by_day_30`/`get_leads_by_state_30` podem devolver menos de 30 dias de dados reais (dias sem lead simplesmente não aparecem na RPC, como o próprio `Dashboard.tsx:176-184` já trata preenchendo os buracos) — replicar esse preenchimento na API, não deixar pro cliente.
- Teste do preset "readwrite" (Task 4c) precisa confirmar que `smartlists:write` realmente é `kind:'write'` antes de assumir que já está incluído — não só mudar o texto.
- Uma das 4 RPCs falhando isoladamente (ex. erro transitório de conexão) deve resultar em 503 com `mapRpcError`, nunca um 500 cru ou uma resposta parcial silenciosa.
- Escopo novo precisa aparecer no `ScopePicker` do frontend E ser aceito pelo banco — testar os dois lados, não só o backend.

---

## Task 1: Escopo `analytics:read` — banco, backend e frontend

**Files:**
- Create: `supabase/migrations/<próximo-número>_api_analytics_read_scope.sql`
- Modify: `supabase/functions/_shared/api/types.ts`
- Modify: `src/features/api/lib/apiScopes.ts`

**Interfaces:**
- Produces: escopo `'analytics:read'` reconhecido por `API_SCOPES` (backend) e pela função SQL de validação de escopos do token.

- [ ] **Step 1: Confirmar se `/dashboard` tem guarda de permissão**

Ler `src/app/App.tsx` pela rota `/dashboard`. Se não houver `PermissionRoute`/`requiredPermission`, o escopo não precisa mapear pra nenhuma `can_*` — qualquer membro com token pode ter esse escopo liberado (mesmo padrão que escopos "sempre liberados" já existentes, ex. `org:read` — confirmar o precedente lendo a função viva no passo 2 antes de decidir).

- [ ] **Step 2: Ler a definição viva da função de validação de escopos**

Rodar via SSH (dry-run, só leitura): `SELECT pg_get_functiondef('public.api_token_allowed_scopes'::regprocedure)` (ou o nome real confirmado nas migrations 565+ — usar `\df api_*scope*` se o nome exato não for lembrado). Copiar o `CASE`/lista INTEIRA antes de adicionar a linha nova — é o padrão documentado no CLAUDE.md (nunca colar de uma migration antiga).

- [ ] **Step 3: Escrever e aplicar a migration**

`CREATE OR REPLACE FUNCTION` colando a definição viva + o `WHEN 'analytics:read' THEN <condição decidida no Step 1>`. Dry-run em transação (`BEGIN`/`ROLLBACK`) via SSH com `supabase_admin` antes de aplicar de verdade (lição do CLAUDE.md: `CREATE OR REPLACE` em função existente precisa do dono certo, não `postgres`).

- [ ] **Step 4: `API_SCOPES` em `types.ts`**

Adicionar `'analytics:read'` ao union/array de escopos válidos, seguindo o padrão exato dos escopos existentes (`'email:read'` do commit mais recente serve de modelo).

- [ ] **Step 5: Grupo+escopo em `apiScopes.ts`**

Novo grupo `analytics` (label "Métricas"), escopo:
```ts
{ id: 'analytics:read', group: 'analytics', kind: 'read', label: 'Ler métricas do dashboard', description: 'Consultar estatísticas agregadas de campanhas, leads e score da organização.' }
```

- [ ] **Step 6: Rodar o teste de paridade de escopos (backend `API_SCOPES` vs. frontend `apiScopes.ts` vs. banco), confirmar PASS**

- [ ] **Step 7: Commit**

```bash
git add supabase/migrations supabase/functions/_shared/api/types.ts src/features/api/lib/apiScopes.ts
git commit -m "feat(api): adiciona escopo analytics:read"
```

---

## Task 2: `GET /analytics/summary`

**Files:**
- Create: `supabase/functions/_shared/api/routes/analytics.ts`
- Modify: `supabase/functions/_shared/api/routes/index.ts`
- Test: Create `supabase/functions/_shared/api/routes/analytics.test.ts`

**Interfaces:**
- Consumes: `ApiContext.sb` (cliente `service_role`), `ApiContext.orgId`, o padrão `defineRoute`/`RouteDef` já usado por `email-configs.ts`/`smart-lists.ts`.
- Produces: `analyticsRoutes: RouteDef[]` exportado, registrado em `index.ts`; rota `GET /analytics/summary`, escopo `analytics:read`, rateClass `read`, idempotency `none`.
- Response shape:
```ts
{
  campaigns: { sent_total: number, failed_total: number, concluded: number },
  leads_by_day: Array<{ date: string, leads: number }>, // 30 entradas, uma por dia, dias sem lead = 0
  leads_by_state: Array<{ state: string, count: number }>,
  lead_score: { hot: number, warm: number, cold: number, total: number, avg: number },
}
```

- [ ] **Step 1: Escrever os testes falhando**

Em `analytics.test.ts`, usar `makeFakeSb` (mesmo helper já usado em `smart-lists.test.ts`/`email-configs.test.ts`) mockando `rpc()` para os 4 nomes. Casos:
1. Feliz: as 4 RPCs retornam dados normais → resposta com os 4 campos preenchidos corretamente, incluindo o preenchimento de dias faltantes em `leads_by_day`.
2. Organização nova: `campaign_stats`/`lead_score_stats` retornam `null` (ou linha vazia) → resposta com zeros (`{sent_total:0,failed_total:0,concluded:0}` e `{hot:0,warm:0,cold:0,total:0,avg:0}`), não erro.
3. `get_leads_by_day_30` retorna só 5 dos 30 dias → resposta com 30 entradas, 25 delas `{date, leads:0}`.
4. Uma RPC qualquer retorna `{data:null, error:{...}}` → resposta 503 com envelope de erro padrão, `fake.calls` confirma que não tentou formatar resposta parcial.
5. Token sem escopo `analytics:read` → 403 (mesmo padrão de teste de escopo já usado nas outras rotas).

- [ ] **Step 2: Rodar e confirmar que falham** (`deno test` focado no arquivo)

- [ ] **Step 3: Implementar o handler**

Chamar as 4 RPCs em paralelo (`Promise.all`) passando `ctx.orgId` pro parâmetro de organização de cada uma (confirmar assinatura exata de cada RPC lendo `Dashboard.tsx:130-360`, já mapeado). Usar `unwrap`/`mapRpcError` (mesmo helper das outras rotas) por chamada — qualquer uma falhando aborta a rota com 503. Preencher os 30 dias de `leads_by_day` com o mesmo algoritmo de `Dashboard.tsx:176-184` (gerar as 30 datas, popular com o que a RPC devolveu, zero no resto). Tratar RPC retornando `null`/linha vazia como zeros explícitos (não deixar `undefined` vazar pra resposta JSON).

- [ ] **Step 4: Registrar `analyticsRoutes` em `index.ts`** (mesmo padrão de import+spread dos outros arquivos de rota)

- [ ] **Step 5: Rodar os testes, confirmar que passam**

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/api/routes/analytics.ts supabase/functions/_shared/api/routes/analytics.test.ts supabase/functions/_shared/api/routes/index.ts
git commit -m "feat(api): adiciona GET /analytics/summary"
```

---

## Task 3: Documentação e artefatos gerados (Analytics)

**Files:**
- Create: `src/features/api/lib/reference/analytics.ts`
- Modify: `src/features/api/lib/reference/index.ts`
- Modify (gerados, nunca à mão): `docs/api/routes.snapshot.json`, `docs/api/openapi.json`, `supabase/functions/_shared/mcp/tools.generated.ts`, `docs/mcp/tools.json`, `integrations/claude-skill-dizpara-leads/references/routes.md`
- Modify: `docs/api/README.md`, `README.md` (raiz) — escopo `analytics:read` nas tabelas de escopo/recurso

**Interfaces:**
- Consumes: `GET /analytics/summary` definido na Task 2 (exata forma dos parâmetros/resposta).

- [ ] **Step 1: Documentar a rota em `reference/analytics.ts`**

Seguir exatamente o formato/estilo de `reference/email-configs.ts` (já mesclado em main): descrição, exemplo de resposta, nota sobre o preenchimento de dias faltantes em `leads_by_day`.

- [ ] **Step 2: Registrar em `reference/index.ts`**

- [ ] **Step 3: Regenerar os 3 artefatos de teste com as flags `UPDATE_*=1`**

```bash
UPDATE_API_SNAPSHOT=1 deno test --allow-env --allow-read --allow-net supabase/functions/_shared/api/__tests__/snapshot.test.ts
UPDATE_OPENAPI=1 pnpm exec vitest run src/features/api/lib/__tests__/openapi.test.ts
UPDATE_MCP_TOOLS=1 pnpm exec vitest run supabase/functions/_shared/mcp/__tests__/mcpTools.test.ts
```

- [ ] **Step 4: Rodar `python3 integrations/claude-skill-dizpara-leads/scripts/gen_reference.py`** pra regenerar `routes.md` da skill

- [ ] **Step 5: Reconfirmar sem as flags `UPDATE_*`** (os 3 comandos acima sem a env var devem passar limpos contra os artefatos recém-gerados)

- [ ] **Step 6: Atualizar `docs/api/README.md` e `README.md`** com o escopo `analytics:read` e a rota nova nas tabelas existentes

- [ ] **Step 7: Commit**

```bash
git add src/features/api/lib/reference docs/api README.md supabase/functions/_shared/mcp/tools.generated.ts docs/mcp/tools.json integrations/claude-skill-dizpara-leads/references/routes.md
git commit -m "docs(api): documenta GET /analytics/summary e regenera openapi"
```

---

## Task 4: 3 fixes de housekeeping (Smart Lists)

**Files:**
- Modify: `supabase/functions/_shared/api/routes/smart-lists.ts`
- Modify: `supabase/functions/_shared/api/routes/smart-lists.test.ts`
- Modify: `src/features/api/lib/apiScopes.ts`

**Interfaces:** nenhuma nova — só refatoração interna + testes + texto. Não depende das Tasks 1-3.

- [ ] **Step 1 (fix a — duplicação do plan-gate): extrair `assertSmartListsPlanAllowed(ctx: ApiContext): void`**

Criar a função perto de `loadSmartList` com o corpo hoje duplicado em `handleCreate:374-376` e `handleUpdate:422-424`:
```ts
function assertSmartListsPlanAllowed(ctx: ApiContext): void {
  if (ctx.plan === 'basico') {
    throw errors.planLimit('Smart Lists não estão disponíveis no plano Básico. Faça upgrade para o plano Starter ou superior.')
  }
}
```
Chamar nos 2 lugares; remover o código duplicado.

- [ ] **Step 2 (fix b — teste de filters array bruto)**

Em `smart-lists.test.ts`, perto dos testes de validação existentes (linhas ~596 e ~691), adicionar:
```ts
test('POST /smart-lists com filters array bruto retorna 400', async () => { /* body: { ..., filters: [] } → 400 invalid_request, fake.calls.length === 0 */ })
test('PATCH /smart-lists/:id com filters array bruto retorna 400', async () => { /* body: { filters: [1,2,3] } → 400 invalid_request, fake.calls.length === 0 */ })
```
Esperar `400 invalid_request` (não 422 — `s.json()` rejeita array ANTES de chegar em `parseSmartListRules`, conforme `validate.ts:256`).

- [ ] **Step 3 (fix c — preset readwrite)**

Em `apiScopes.ts:137`, confirmar primeiro (lendo `scopesForPreset` e a definição do escopo `smartlists:write`) que `smartlists:write` é `kind:'write'` e portanto já incluído no preset `readwrite` sem mudança de lógica — só o texto do `hint` muda, de `'...formulários, grupos e tags...'` para `'...formulários, grupos, smart lists e tags...'`.

- [ ] **Step 4: Rodar a suíte Deno focada em `smart-lists.test.ts` + suíte Deno completa + `tsc -b`**

- [ ] **Step 5: Commit** (separado das Tasks 1-3, por serem mudanças independentes)

```bash
git add supabase/functions/_shared/api/routes/smart-lists.ts supabase/functions/_shared/api/routes/smart-lists.test.ts src/features/api/lib/apiScopes.ts
git commit -m "refactor(api): extrai gate de plano de smart lists e cobre filters array bruto"
```

---

## Verificação final (todo o plano)

- [ ] `npx tsc -b` limpo.
- [ ] `deno test --allow-env --allow-read --allow-net` — suíte completa Deno verde.
- [ ] `pnpm vitest run` — suíte completa Vitest verde.
- [ ] `pnpm build` limpo.
- [ ] Revisão de código no diff completo; fechar MAJOR/MINOR sem exceção.
- [ ] Deploy de backend (SFTP + restart) e frontend (Easypanel), smoke test real com token de teste (`GET /analytics/summary`), revogar o token depois.
