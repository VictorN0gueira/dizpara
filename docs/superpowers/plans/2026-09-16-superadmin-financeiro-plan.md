# Superadmin — Financeiro (Bloco A) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dar ao superadmin uma tela `/admin/financeiro` que responde, com dado real do próprio banco, "estou ganhando ou perdendo dinheiro, e com quem": MRR ao longo do tempo, quem entrou/saiu, e margem por cliente.

**Architecture:** Um cron diário pergunta à Stripe o estado de cada assinatura e grava um retrato do dia (`billing_daily_snapshot`); o mesmo cron ingere faturas pagas com a taxa real da Stripe (`billing_invoices`); custo variável já existe em `places_api_usage_log`/`ai_usage_log` (USD) e é convertido pela cotação PTAX do dia do gasto (`fx_rates_daily`). Tudo lido por RPCs `SECURITY DEFINER` com guarda `is_platform_admin()`.

**Tech Stack:** Supabase self-hosted (Postgres + RLS + pg_cron + pg_net), Edge Functions Deno + Stripe SDK, React 18 + TypeScript + Vite + Tailwind + recharts (via lazy wrapper) + TanStack Query.

**Spec:** `docs/superpowers/specs/2026-09-16-superadmin-financeiro-design.md`

---

## Correções feitas nesta etapa de detalhamento (em relação à spec original)

Ao transformar a spec em código exato, três problemas foram achados e corrigidos aqui — a spec fica desatualizada nesses três pontos, mas o plano abaixo é a versão certa:

1. **`billing_daily_snapshot.org_id` não pode ser `ON DELETE CASCADE`** com a tabela apagando o histórico da org junto — isso faria o MRR de meses passados mudar retroativamente toda vez que uma org fosse excluída, o que é errado (o gráfico de um mês precisa continuar mostrando o que era verdade naquele mês). Corrigido para `ON DELETE SET NULL`, igual a `billing_invoices`.
2. **Consequência do item 1**: `org_id` não pode mais ser parte da chave primária (uma FK com `ON DELETE SET NULL` nunca pode apontar para uma coluna de PK, porque colunas de PK são `NOT NULL` por definição). A tabela ganha `id uuid PRIMARY KEY DEFAULT gen_random_uuid()` e `UNIQUE (snapshot_date, org_id)` no lugar da PK composta.
3. **Backfill de `billing_daily_snapshot`**: a Stripe não expõe "qual era o MRR no dia X" do passado — só o estado atual. A spec original não detalhava como preencher o histórico anterior a hoje. Solução: reconstruir os dias passados a partir do **período de cada fatura paga** (`billing_invoices.period_start/period_end`), normalizando o valor pago pra mensal com base na duração real do período — sem depender de conhecer o preço do plano em nenhum lugar novo. Isso só cobre orgs que já pagaram pelo menos uma fatura (correto: sem fatura paga não há receita a reconstruir), e usa `ON CONFLICT DO NOTHING` pra nunca sobrescrever um dia que o cron diário real (mais preciso, sabe de trial/past_due) já tiver gravado.
4. **Fatura de proração não pode alimentar a reconstrução de snapshot** (achado real na revisão de qualidade da Tarefa 2, 2026-09-16): uma fatura `billing_reason='subscription_update'` (troca de plano no meio do ciclo) tem período curto por natureza — às vezes poucas horas, o restante do ciclo atual. Normalizar isso pra mensal explode o valor (uma cobrança de R$5 num período de 1h vira ~R$3.600/mês, mesmo com o guard de `normalizeInvoiceToMonthlyCents` corrigido na Tarefa 2). Corrigido: `admin_backfill_snapshot_from_invoices` (Task 5) só usa faturas com `billing_reason IN ('subscription_create', 'subscription_cycle')` pra reconstruir o snapshot. `admin_org_margin`/`admin_platform_result` não são afetados — eles somam `amount_paid_cents` bruto (dinheiro real recebido), nunca o valor normalizado.
5. **`billing_daily_snapshot` ganhou `updated_at`, e os 3 `REVOKE` passaram a nomear `PUBLIC` explicitamente** (achados reais de um `database-reviewer` na Tarefa 4, 2026-09-16): a tabela é desenhada pra upsert diário (`service_role` tem `UPDATE`), e sem `updated_at` não sobra rastro de quando um snapshot foi corrigido depois do dia original — lacuna de auditoria real numa tabela cujo propósito é credibilidade financeira. `REVOKE ... FROM PUBLIC, anon, authenticated` (não só as duas últimas) é defesa em profundidade de custo zero, mesma disciplina que o `CLAUDE.md` já exige pra funções — não confirmado ao vivo se o mesmo mecanismo (`ALTER DEFAULT PRIVILEGES`) afeta tabelas neste cluster, mas nomear `PUBLIC` é no-op inofensivo se não afetar. A Tarefa 10 precisa confirmar com `has_table_privilege` pras 3 roles nas 3 tabelas, não só nas RPCs. O upsert da Tarefa 8 (`billing-snapshot`) precisa mandar `updated_at` explícito no payload — o `upsert` do supabase-js só atualiza no conflito as colunas presentes no payload.
6. **`admin_revenue_overview` fazia o MRR histórico desaparecer quando uma org era excluída** (achado Crítico de um `database-reviewer` na Tarefa 5, 2026-09-16): filtrava `org_id IS NOT NULL`, e `ON DELETE SET NULL` zera `org_id` em TODAS as linhas históricas da org excluída — o filtro então derrubava meses já mostrados no gráfico. Corrigido usando `COALESCE(org_id, stripe_subscription_id, id)` como chave de agrupamento (`entity_key`) em vez de só `org_id` — `stripe_subscription_id` sobrevive à exclusão e continua identificando a entidade. Cuidado ao reimplementar: usar só `id` da linha como desempate (em vez de `stripe_subscription_id`) pareceria corrigir mas na verdade infla o MRR do mês, porque cada dia da org excluída viraria sua própria partição em vez de serem agrupados entre si. `admin_revenue_movements` também corrigido: o `LAG` era calculado só sobre a janela `[p_from-1, p_to]`, então uma falha de cron exatamente no dia `p_from-1` gerava um evento de "entrada" falso — o `LAG` agora roda sobre o histórico inteiro, com o filtro de período aplicado só depois. `admin_org_margin` tem uma fragmentação conhecida e aceita (orgs excluídas podem aparecer em mais de uma linha "Org excluída" — os totais continuam corretos, só a granularidade degrada) porque não existe coluna em comum entre as 3 fontes que sobreviva à exclusão pra correlacionar de verdade; documentado inline, não corrigido.
7. **`trigger_billing_snapshot()` nasceria executável por `anon` sem login** (achado Crítico de um `database-reviewer` na Tarefa 6, 2026-09-16): a spec original desta migration copiou o texto de `trigger_radar_scans()` de **antes** da correção da migration 470, sem o par `REVOKE`/`GRANT` — e este projeto tem `ALTER DEFAULT PRIVILEGES` no schema `public` que concede `EXECUTE` direto pra `anon`/`authenticated` em função nova (confirmado ao vivo naquela migration: "anon pode chamar `trigger_radar_scans()` — SEM LOGIN", antes do fix). Corrigido acrescentando `REVOKE ALL ... FROM PUBLIC, anon, authenticated` + `GRANT EXECUTE ... TO service_role` (não `authenticated` — só o próprio `pg_cron` deveria chamar isso, nunca via API). **Toda função `SECURITY DEFINER` nova neste plano precisa desse par, sem exceção** — as 6 RPCs de leitura da Tarefa 5 já tinham (`TO authenticated`, porque são chamadas pelo frontend); esta é a primeira função de trigger de cron da feature e quase escapou.
8. **`admin_backfill_snapshot_from_invoices()` tinha uma guarda interna que SEMPRE falhava na chamada real** (achado Crítico na revisão de qualidade da Tarefa 9, 2026-09-16): a função é chamada só pela Edge Function `billing-backfill` via `ctx.adminClient` (service_role puro, sem JWT do admin propagado), e `IF NOT is_platform_admin()` usa `auth.uid()` — que sob esse client resolve sempre `NULL`, fazendo a guarda levantar `'Acesso negado'` em toda chamada legítima; como o `.rpc()` não checava `error`, isso passava despercebido e devolvia HTTP 200 como se o backfill tivesse rodado. Corrigido removendo a guarda interna (mesmo padrão sem guarda de `platform_campaign_audience()` e das RPCs chamadas via `ctx.adminClient` em `admin-actions/index.ts`, que confiam no gate já feito em `requireAdmin()`) e trocando o `REVOKE`/`GRANT` pra `service_role` em vez de `authenticated`. Corrigido também na Edge Function: `error` da RPC agora é checado (`if (rpcError) throw rpcError`), e o `catch` ganhou `step` + `logError` em `platform_error_log` + `auditLog` também no caminho de falha (antes só registrava audit em caso de sucesso).
9. **A migration 499 assumia que o job `cleanup-org-activity-log` existia em produção — não existia** (achado real durante a aplicação ao vivo da Tarefa 10, 2026-09-16): a migration 343 (2026-07-30) tentou criar esse job consolidado removendo antes os 3 jobs antigos (`dizpara-activity-log-cleanup`, `cleanup-activity-log-audit`, `cleanup-activity-log-operational`) via `cron.unschedule('nome' text)` — o mesmo no-op silencioso já documentado no CLAUDE.md (filtra por `username`). A consolidação nunca aconteceu: os 3 jobs antigos seguiram rodando, e um deles (`dizpara-activity-log-cleanup`, sem filtro de `event_type`, 90 dias) vinha apagando TODO `org_activity_log` — inclusive os tipos que o job irmão de 365 dias deveria preservar — antes de completarem 365 dias. Corrigido: a migration 499 agora busca os 4 nomes possíveis (o hipotético mais os 3 reais) por `jobid` e usa `cron.unschedule(jobid bigint)` em cada um encontrado, só então cria o job único `cleanup-org-activity-log`. Ver CLAUDE.md pra essa segunda instância confirmada do bug.

## Aplicação em produção (Tarefa 10, 2026-09-16)

Migrations 496-499 aplicadas e verificadas ao vivo (grants conferidos pras 3 roles em cada objeto novo). Edge Functions `billing-snapshot` e `billing-backfill` deployadas, boot-health check OK (401, nunca 500). Campos reais da fatura da Stripe confirmados compatíveis com o código.

Backfill real disparado com JWT do superadmin (`santoosvictor447@gmail.com`, via login por senha): `{"ok":true,"invoices_ingested":1,"snapshot_rows_inserted":12}`.

Cron `dizpara-billing-snapshot` disparado manualmente uma vez via `SELECT public.trigger_billing_snapshot();`. Confirmado ponta a ponta correlacionando o corpo da resposta HTTP em `net._http_response` (a tabela é compartilhada por todos os ~44 jobs de `pg_cron` do projeto, então foi preciso filtrar pelo conteúdo, não só pelo timestamp): `{"ok":true,"date":"2026-09-16","usd_brl":5.1527,"orgs_snapshotted":3,"invoices_ingested":0}`, status HTTP 200. `fx_rates_daily` tem a linha de hoje (`2026-09-16 | 5.1527 | ptax`, batendo com o `usd_brl` acima). `billing_daily_snapshot` tem 3 linhas para `CURRENT_DATE` (uma por org com assinatura `active`, incluindo as com `is_paying=false` — planos sem cobrança/trial).

MRR reconciliado contra `admin-stripe-mrr`: `mrr_total_cents=14700` (1 assinatura ativa) contra `SUM(mrr_cents) FROM billing_daily_snapshot WHERE snapshot_date = CURRENT_DATE AND is_paying` = `14700`. Diferença: **zero centavos** — bate exatamente.

---

## Contexto operacional (repita em toda tarefa que precisar)

- Próxima migration livre: **496**. Confirme com `ls supabase/migrations | tail -3` antes de criar a próxima, caso outra tarefa já tenha consumido um número.
- Org de teste pra qualquer chamada de teste negativo: `1ebf2337-4e4e-4180-839b-3da2a7218f77`. **Nunca** orgs de cliente real.
- `npx tsc --noEmit -p .` é no-op neste repo — use sempre `pnpm build`.
- `deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read=supabase/functions --permit-no-files supabase/functions` roda a suíte inteira.
- `cron.unschedule('nome' text)` é no-op silencioso neste projeto — sempre buscar `jobid` por nome e usar `cron.unschedule(jobid bigint)`.
- Toda migration: dry-run em transação (`BEGIN;` ... conferir ... `ROLLBACK;`) via SSH antes de aplicar de verdade.
- Depois de aplicar migration com RPC nova: `has_function_privilege` ao vivo pras 3 roles (`public`, `anon`, `authenticated`) — nunca confiar no texto da migration.
- Commits em português, `Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>`.

---

## Estrutura de arquivos

**Backend — módulos compartilhados:**
- Modificar: `supabase/functions/_shared/stripe-prices.ts` (acrescenta `PRICE_TO_PLAN`)
- Modificar: `supabase/functions/stripe-webhook/index.ts` (remove cópia local, importa)
- Modificar: `supabase/functions/change-plan/index.ts` (remove cópia local, importa)
- Criar: `supabase/functions/_shared/mrr.ts` + `supabase/functions/_shared/mrr.test.ts`
- Modificar: `supabase/functions/admin-stripe-mrr/index.ts`

**Backend — migrations:**
- Criar: `supabase/migrations/496_billing_history_tables.sql`
- Criar: `supabase/migrations/497_billing_rpcs.sql`
- Criar: `supabase/migrations/498_billing_daily_cron.sql`
- Criar: `supabase/migrations/499_fix_whatsapp_topup_retention.sql`

**Backend — Edge Functions novas:**
- Criar: `supabase/functions/billing-snapshot/index.ts`
- Criar: `supabase/functions/billing-backfill/index.ts`

**Frontend:**
- Modificar: `src/app/App.tsx` (rota nova)
- Modificar: `src/shared/components/layout/Sidebar.tsx` (item novo + ícone)
- Modificar: `src/shared/components/layout/MobileDrawer.tsx` (Blog + Radar + Financeiro, que faltavam)
- Criar: `src/features/admin/components/KpiCard.tsx` (extraído de `AdminDashboard.tsx`)
- Modificar: `src/features/admin/AdminDashboard.tsx` (usa o `KpiCard` extraído + link "ver detalhe")
- Modificar: `src/shared/components/charts/LazyCharts.tsx` (gráfico de linha do MRR)
- Criar: `src/features/admin/AdminFinanceiro.tsx`
- Criar: `src/features/admin/components/financeiro/MovementList.tsx`
- Criar: `src/features/admin/components/financeiro/MarginTable.tsx`
- Criar: `src/features/admin/components/financeiro/PlatformResultCard.tsx`

---

### Task 1: Preço/plano compartilhado — extrair `PRICE_TO_PLAN`

**Files:**
- Modify: `supabase/functions/_shared/stripe-prices.ts`
- Modify: `supabase/functions/stripe-webhook/index.ts:17-59`
- Modify: `supabase/functions/change-plan/index.ts:9-33`
- Test: `supabase/functions/_shared/stripe-prices.test.ts` (novo)

Hoje o mapa `PRICE_TO_PLAN` (price ID Stripe → `basico`/`inicial`/`pro`/`business`) existe **duplicado, byte a byte igual**, em `stripe-webhook/index.ts` e `change-plan/index.ts`. Vamos extrair pra `stripe-prices.ts`, que já é o arquivo "fonte da verdade compartilhada" de preços da Stripe (hoje só tem o `SUBSCRIPTION_PRICES`).

- [ ] **Step 1: Acrescentar `PRICE_TO_PLAN` a `stripe-prices.ts`**

No fim de `supabase/functions/_shared/stripe-prices.ts`, acrescente:

```ts
// ─────────────────────────────────────────────────────────────────────────────
// Mapa Price ID → plano efetivo. Fonte única — antes duplicado byte a byte em
// stripe-webhook/index.ts e change-plan/index.ts (achado na spec do painel de
// financeiro do superadmin, 2026-09-16). Todo Price ID aqui TEM que também
// estar em SUBSCRIPTION_PRICES acima — o teste de consistência abaixo garante.
// ─────────────────────────────────────────────────────────────────────────────
export const PRICE_TO_PLAN: Record<string, string> = {
  // Básico 2026 v6 (R$87 mensal / R$936 anual)
  'price_1UCkVBDEIM6JilOthtlaQWvW': 'basico',  // Básico mensal R$87
  'price_1UCkVCDEIM6JilOtXkEUJ60m': 'basico',  // Básico anual R$936
  // Starter 2026 v6 (R$187 mensal / R$2016 anual)
  'price_1UCkVDDEIM6JilOt2RaOn8EN': 'inicial', // Starter mensal R$187
  'price_1UCkVDDEIM6JilOtzPUtTmNr': 'inicial', // Starter anual R$2016
  // Pro 2026 v4 (R$547 mensal / R$5904 anual)
  'price_1UCkVEDEIM6JilOtBYJqWgcM': 'pro',     // Pro mensal R$547
  'price_1UCkVFDEIM6JilOtAq5VhKmL': 'pro',     // Pro anual R$5904
  // Básico 2026 v5 (R$67 mensal / R$724 anual) — retrocompat assinantes existentes
  'price_1Tl9ZqDEIM6JilOtIjoS0x3j': 'basico',
  'price_1Tl9ZrDEIM6JilOtrlWNIOUr': 'basico',
  // Starter 2026 v5 (R$147 mensal / R$1588 anual) — retrocompat
  'price_1Tl9ZrDEIM6JilOtK8jbYxBG': 'inicial',
  'price_1Tl9ZsDEIM6JilOtprB7mASo': 'inicial',
  // Básico 2026 v4 (R$55 mensal / R$594 anual) — retrocompat
  'price_1TfMqGDEIM6JilOtU2yyXUSH': 'basico',
  'price_1TfMqHDEIM6JilOtr4uXlrSm': 'basico',
  // Starter 2026 v4 (R$125 mensal / R$1350 anual) — retrocompat
  'price_1TfMqIDEIM6JilOtCLlJY8z2': 'inicial',
  'price_1TfMqIDEIM6JilOtZ2paDik8': 'inicial',
  // Básico 2026 v3 (R$52 mensal / R$562 anual) — retrocompat
  'price_1TcGEuDEIM6JilOtaha8WM2h': 'basico',
  'price_1TcGEuDEIM6JilOtEPWeqHdf': 'basico',
  // Starter 2026 v3 (R$120 mensal / R$1296 anual) — retrocompat
  'price_1TcFXuDEIM6JilOtl6mUUtJx': 'inicial',
  'price_1TcFbuDEIM6JilOt1wbpjZvm': 'inicial',
  // Pro 2026 v3 (R$347 mensal / R$3748 anual) — retrocompat
  'price_1TcFaDDEIM6JilOtGkTue6md': 'pro',
  'price_1TcFbvDEIM6JilOt9xDHS7mP': 'pro',
  // Prices 2026 v2 — retrocompat
  'price_1TZDtsDEIM6JilOt59WiBkxB': 'inicial',
  'price_1TZDuODEIM6JilOtpGL4MZcE': 'inicial',
  'price_1TZDuEDEIM6JilOtpOyxhWPC': 'pro',
  'price_1TZDudDEIM6JilOt5yz2WmZ4': 'pro',
  // Prices 2026 v1 — retrocompat
  'price_1TYxlhDEIM6JilOt94SFUW8A': 'inicial',
  'price_1TYxlhDEIM6JilOt9nVgXq5H': 'pro',
  // Prices antigos arquivados — retrocompat
  'price_1TY6WlDEIM6JilOtABykzgoK': 'inicial',
  'price_1TY6XFDEIM6JilOtv1CQgbJy': 'pro',
  'price_1TY6XHDEIM6JilOtpAQy6e0S': 'business',
}
```

- [ ] **Step 2: Escrever o teste de consistência (falha primeiro, propositalmente)**

Crie `supabase/functions/_shared/stripe-prices.test.ts`:

```ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { SUBSCRIPTION_PRICES, PRICE_TO_PLAN } from './stripe-prices.ts'

Deno.test('PRICE_TO_PLAN - todo Price ID tem que estar na allowlist SUBSCRIPTION_PRICES', () => {
  const faltando = Object.keys(PRICE_TO_PLAN).filter((id) => !SUBSCRIPTION_PRICES.has(id))
  assertEquals(faltando, [], `Price IDs em PRICE_TO_PLAN mas fora de SUBSCRIPTION_PRICES: ${faltando.join(', ')}`)
})

Deno.test('PRICE_TO_PLAN - todo valor é um plano válido', () => {
  const validos = new Set(['basico', 'inicial', 'pro', 'business'])
  const invalidos = Object.entries(PRICE_TO_PLAN).filter(([, plano]) => !validos.has(plano))
  assertEquals(invalidos, [])
})
```

Rode: `deno test --config supabase/functions/deno.json --no-check --allow-env supabase/functions/_shared/stripe-prices.test.ts`
Esperado: **PASS** já de cara (o Step 1 já colou o mapa certo) — não há um "RED" real aqui porque não estamos implementando lógica nova, só extraindo um dado que já existia. Ainda assim rode pra confirmar que os dois arquivos batem.

- [ ] **Step 3: `stripe-webhook/index.ts` passa a importar**

Em `supabase/functions/stripe-webhook/index.ts`, troque o import do topo:

```ts
import { PLAN_LIMITS, WHATSAPP_CAMPAIGN_LIMITS, disableExcessFlows } from '../_shared/plan-limits.ts'
```

por:

```ts
import { PLAN_LIMITS, WHATSAPP_CAMPAIGN_LIMITS, disableExcessFlows } from '../_shared/plan-limits.ts'
import { PRICE_TO_PLAN } from '../_shared/stripe-prices.ts'
```

E **delete** o bloco `const PRICE_TO_PLAN: Record<string, string> = { ... }` (linhas 17-59) — o resto do arquivo já referencia `PRICE_TO_PLAN` pelo nome, então nenhuma outra linha muda.

- [ ] **Step 4: `change-plan/index.ts` passa a importar**

Em `supabase/functions/change-plan/index.ts`, troque:

```ts
import { SUBSCRIPTION_PRICES } from '../_shared/stripe-prices.ts'
```

por:

```ts
import { SUBSCRIPTION_PRICES, PRICE_TO_PLAN } from '../_shared/stripe-prices.ts'
```

E **delete** o bloco `const PRICE_TO_PLAN: Record<string, string> = { ... }` (linhas 9-33, incluindo o comentário "Mantido em sync com...").

- [ ] **Step 5: Verificar que nada quebrou**

```bash
cd c:\Users\santo\Documents\Github\diz-para
git stash
deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read=supabase/functions --permit-no-files supabase/functions 2>&1 | tail -5
git stash pop
deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read=supabase/functions --permit-no-files supabase/functions
```

Esperado: mesma contagem de `passed` antes e depois, mais os 2 testes novos (`419 passed` era o baseline registrado nesta sessão — confirme o número real e exija `N+2 passed | 0 failed`).

```bash
deno check --config supabase/functions/deno.json supabase/functions/stripe-webhook/index.ts
deno check --config supabase/functions/deno.json supabase/functions/change-plan/index.ts
```

Compare a contagem de erros contra a baseline (`git stash`/`git stash pop`, como no CI) — **nenhum erro novo**, não zero erro (este projeto tem erros pré-existentes de tipos do cliente Supabase).

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/stripe-prices.ts supabase/functions/_shared/stripe-prices.test.ts supabase/functions/stripe-webhook/index.ts supabase/functions/change-plan/index.ts
git commit -m "refactor(billing): extrai PRICE_TO_PLAN duplicado pra stripe-prices.ts

Estava byte a byte igual em stripe-webhook e change-plan. Teste novo garante
que todo Price ID mapeado tambem esta na allowlist SUBSCRIPTION_PRICES.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

### Task 2: Normalização de MRR compartilhada — `_shared/mrr.ts`

**Files:**
- Create: `supabase/functions/_shared/mrr.ts`
- Test: `supabase/functions/_shared/mrr.test.ts`

Duas funções puras, sem I/O: normalizar um item de assinatura Stripe pra mensal (já existe hoje só dentro de `admin-stripe-mrr/index.ts:78-82`), e normalizar uma fatura paga pra mensal a partir da duração real do período (novo — usado no backfill de histórico, Task 5).

- [ ] **Step 1: Escrever os testes primeiro (RED)**

Crie `supabase/functions/_shared/mrr.test.ts`:

```ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { normalizeToMonthlyCents, normalizeInvoiceToMonthlyCents } from './mrr.ts'

Deno.test('normalizeToMonthlyCents - mensal simples', () => {
  assertEquals(normalizeToMonthlyCents(8700, 1, 'month', 1), 8700)
})

Deno.test('normalizeToMonthlyCents - anual vira 1/12', () => {
  assertEquals(normalizeToMonthlyCents(93600, 1, 'year', 1), 7800)
})

Deno.test('normalizeToMonthlyCents - semanal vira *52/12', () => {
  assertEquals(normalizeToMonthlyCents(1000, 1, 'week', 1), Math.round((1000 * 52) / 12))
})

Deno.test('normalizeToMonthlyCents - diário vira *365/12', () => {
  assertEquals(normalizeToMonthlyCents(100, 1, 'day', 1), Math.round((100 * 365) / 12))
})

Deno.test('normalizeToMonthlyCents - respeita quantity e interval_count', () => {
  // 2 assentos, cobrado a cada 3 meses, R$100 por assento por ciclo
  assertEquals(normalizeToMonthlyCents(10000, 2, 'month', 3), Math.round((10000 * 2) / 3))
})

Deno.test('normalizeInvoiceToMonthlyCents - periodo de ~30 dias fica igual ao valor pago', () => {
  const start = new Date('2026-01-01T00:00:00Z')
  const end = new Date('2026-01-31T00:00:00Z')
  assertEquals(normalizeInvoiceToMonthlyCents(8700, start, end), 8700)
})

Deno.test('normalizeInvoiceToMonthlyCents - periodo anual vira 1/12', () => {
  const start = new Date('2026-01-01T00:00:00Z')
  const end = new Date('2027-01-01T00:00:00Z') // 365 dias
  assertEquals(normalizeInvoiceToMonthlyCents(93600, start, end), Math.round(93600 * 30 / 365))
})

Deno.test('normalizeInvoiceToMonthlyCents - periodo invalido (fim <= inicio) nao divide por zero', () => {
  const start = new Date('2026-01-01T00:00:00Z')
  const end = new Date('2026-01-01T00:00:00Z')
  assertEquals(normalizeInvoiceToMonthlyCents(8700, start, end), 8700) // fallback: usa o valor bruto
})
```

Rode: `deno test --config supabase/functions/deno.json --no-check --allow-env supabase/functions/_shared/mrr.test.ts`
Esperado: **FAIL** — `mrr.ts` não existe ainda (`Module not found`).

- [ ] **Step 2: Implementar `mrr.ts`**

Crie `supabase/functions/_shared/mrr.ts`:

```ts
// Normalização de valores de assinatura/fatura pra MRR mensal. Extraído de
// admin-stripe-mrr/index.ts (só existia lá) pra ser reusado pelo cron de
// snapshot diário (billing-snapshot) e pelo backfill de histórico
// (billing-backfill) sem duplicar a conta em 3 lugares — ver
// docs/superpowers/specs/2026-09-16-superadmin-financeiro-design.md.

export type StripeInterval = 'day' | 'week' | 'month' | 'year'

// Mesma lógica que já rodava em produção dentro de admin-stripe-mrr — só
// extraída, comportamento idêntico.
export function normalizeToMonthlyCents(
  unitAmountCents: number,
  quantity: number,
  interval: StripeInterval,
  intervalCount: number,
): number {
  const total = unitAmountCents * quantity
  if (interval === 'year') return Math.round(total / 12)
  if (interval === 'week') return Math.round((total * 52) / 12)
  if (interval === 'day') return Math.round((total * 365) / 12)
  // month
  return Math.round(total / (intervalCount || 1))
}

// Normaliza uma fatura PAGA pra mensal usando a duração real do período
// cobrado (period_end - period_start), sem depender de conhecer o preço nem
// o interval declarado em lugar nenhum. Usado pro backfill de
// billing_daily_snapshot a partir de billing_invoices, onde só temos o
// valor pago e as datas do período, não o Price ID original.
export function normalizeInvoiceToMonthlyCents(
  amountPaidCents: number,
  periodStart: Date,
  periodEnd: Date,
): number {
  const days = (periodEnd.getTime() - periodStart.getTime()) / (1000 * 60 * 60 * 24)
  if (!Number.isFinite(days) || days <= 0) return amountPaidCents // período inválido: não inventa proporção
  return Math.round((amountPaidCents * 30) / days)
}
```

- [ ] **Step 3: Rodar os testes de novo (GREEN)**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env supabase/functions/_shared/mrr.test.ts
```

Esperado: `8 passed | 0 failed`.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/_shared/mrr.ts supabase/functions/_shared/mrr.test.ts
git commit -m "feat(billing): extrai normalizacao de MRR pra modulo compartilhado

normalizeToMonthlyCents ja existia dentro de admin-stripe-mrr; agora e
reusavel pelo cron de snapshot diario. normalizeInvoiceToMonthlyCents e novo,
usado pra reconstruir historico a partir da duracao real de cada fatura paga.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

### Task 3: Corrigir `admin-stripe-mrr/index.ts`

**Files:**
- Modify: `supabase/functions/admin-stripe-mrr/index.ts` (arquivo inteiro, 119 linhas)

Três defeitos reais: classificação de plano por substring frágil do `price.nickname` (cai em `'outro'` se o apelido não contiver a palavra certa), `trialing_count` sem paginação (trava em 100), e `canceled_last_30d` filtrando pela data de **criação** da assinatura em vez da data de **cancelamento** — mede a pergunta errada. Corrigido: usa o `PRICE_TO_PLAN` compartilhado, pagina os dois, e remove o contador de cancelados (o snapshot diário, Task 8, é quem vai medir churn de verdade a partir de agora).

- [ ] **Step 1: Reescrever o arquivo inteiro**

Substitua todo o conteúdo de `supabase/functions/admin-stripe-mrr/index.ts` por:

```ts
// Edge Function: agregados financeiros via Stripe API.
// Não replica valores no banco — sempre consulta a Stripe pra evitar drift.
// Cache no React Query (1 min) limita custo de chamadas.
//
// 2026-09-16: classificação de plano trocada de substring do price.nickname
// (frágil — caía em 'outro' se o apelido não contivesse a palavra certa) pro
// PRICE_TO_PLAN compartilhado. trialing_count ganhou paginação (travava em
// 100). canceled_last_30d foi REMOVIDO — media created_at da assinatura
// (data de CRIAÇÃO), não a data do cancelamento, respondendo a pergunta
// errada; a partir de agora churn real vem do snapshot diário
// (admin_revenue_overview, ver migration 497).

import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { requireAdmin, jsonResponse, corsHeaders, AdminAuthError } from '../_shared/admin-auth.ts'
import { PRICE_TO_PLAN } from '../_shared/stripe-prices.ts'
import { normalizeToMonthlyCents, type StripeInterval } from '../_shared/mrr.ts'

const STRIPE_KEY = Deno.env.get('STRIPE_SECRET_KEY')

interface PlanBreakdown { count: number; mrr_cents: number }

interface MrrSnapshot {
  mrr_total_cents: number
  active_count: number
  by_plan: Record<string, PlanBreakdown>
  trialing_count: number
  generated_at: string
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(req) })

  try {
    await requireAdmin(req)
  } catch (e) {
    if (e instanceof AdminAuthError) return jsonResponse({ error: e.message }, e.status, req)
    return jsonResponse({ error: 'Erro de autenticação' }, 500, req)
  }

  if (!STRIPE_KEY) {
    return jsonResponse({
      error: 'STRIPE_SECRET_KEY não configurada nas secrets da Edge Function',
    }, 500, req)
  }

  const stripe = new Stripe(STRIPE_KEY, { apiVersion: '2024-11-20.acacia' })

  const snapshot: MrrSnapshot = {
    mrr_total_cents: 0,
    active_count: 0,
    by_plan: {},
    trialing_count: 0,
    generated_at: new Date().toISOString(),
  }

  try {
    // ─── Subs ativas (com paginação) ─────────────────────────────────────────
    let starting_after: string | undefined
    do {
      const page: Stripe.ApiList<Stripe.Subscription> = await stripe.subscriptions.list({
        status: 'active',
        limit: 100,
        ...(starting_after ? { starting_after } : {}),
      })

      for (const sub of page.data) {
        snapshot.active_count++
        for (const item of sub.items.data) {
          const price = item.price
          const unit = price.unit_amount ?? 0
          const qty = item.quantity ?? 1
          const interval = (price.recurring?.interval ?? 'month') as StripeInterval
          const intervalCount = price.recurring?.interval_count ?? 1
          const monthly = normalizeToMonthlyCents(unit, qty, interval, intervalCount)
          snapshot.mrr_total_cents += monthly

          const planKey = PRICE_TO_PLAN[price.id] ?? 'outro'
          snapshot.by_plan[planKey] ??= { count: 0, mrr_cents: 0 }
          snapshot.by_plan[planKey].count++
          snapshot.by_plan[planKey].mrr_cents += monthly
        }
      }
      starting_after = page.has_more ? page.data[page.data.length - 1]?.id : undefined
      if ((page.data.length ?? 0) === 0) break
    } while (starting_after)

    // ─── Trialing count (com paginação — antes travava em 100) ─────────────────
    let trialingAfter: string | undefined
    do {
      const page = await stripe.subscriptions.list({
        status: 'trialing',
        limit: 100,
        ...(trialingAfter ? { starting_after: trialingAfter } : {}),
      })
      snapshot.trialing_count += page.data.length
      trialingAfter = page.has_more ? page.data[page.data.length - 1]?.id : undefined
      if (page.data.length === 0) break
    } while (trialingAfter)

    return jsonResponse(snapshot, 200, req)
  } catch (e) {
    const stripeErr = e as { type?: string; message?: string; code?: string }
    const msg = stripeErr.type
      ? `Stripe ${stripeErr.type}${stripeErr.code ? `/${stripeErr.code}` : ''}: ${stripeErr.message}`
      : e instanceof Error ? e.message : 'Erro Stripe desconhecido'
    console.error('[admin-stripe-mrr]', msg, e)
    return jsonResponse({ error: msg }, 502, req)
  }
})
```

- [ ] **Step 2: Atualizar o tipo espelhado no frontend**

Em `src/shared/lib/admin.ts`, o `interface MrrSnapshot` (linhas 38-45) tem o campo `canceled_last_30d` que não existe mais na resposta. Troque:

```ts
export interface MrrSnapshot {
  mrr_total_cents: number
  active_count: number
  by_plan: Record<string, { count: number; mrr_cents: number }>
  canceled_last_30d: number
  trialing_count: number
  generated_at: string
}
```

por:

```ts
export interface MrrSnapshot {
  mrr_total_cents: number
  active_count: number
  by_plan: Record<string, { count: number; mrr_cents: number }>
  trialing_count: number
  generated_at: string
}
```

- [ ] **Step 3: Remover o uso de `canceled_last_30d` em `AdminDashboard.tsx`**

Em `src/features/admin/AdminDashboard.tsx:294`, troque:

```tsx
                Trialing: {mrr.trialing_count} · Cancelados (30d): {mrr.canceled_last_30d}
```

por:

```tsx
                Trialing: {mrr.trialing_count}
```

(A Task 14 deste plano acrescenta um link "ver detalhe" logo abaixo desse bloco, apontando pra `/admin/financeiro`, que é onde churn de verdade passa a aparecer.)

- [ ] **Step 4: Verificar**

```bash
cd c:\Users\santo\Documents\Github\diz-para
deno check --config supabase/functions/deno.json supabase/functions/admin-stripe-mrr/index.ts
pnpm build
```

Esperado: `deno check` sem erro novo contra a baseline; `pnpm build` limpo.

**Teste negativo (obrigatório):** chame `admin-stripe-mrr` com o JWT de um usuário comum da org de teste `1ebf2337-4e4e-4180-839b-3da2a7218f77` (nunca org de cliente real):

```bash
curl -s -X POST "https://<SUPABASE_URL>/functions/v1/admin-stripe-mrr" \
  -H "Authorization: Bearer <JWT_DE_USUARIO_COMUM_DA_ORG_DE_TESTE>"
```

Esperado: `403 {"error":"Acesso negado"}` — não o snapshot.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/admin-stripe-mrr/index.ts src/shared/lib/admin.ts src/features/admin/AdminDashboard.tsx
git commit -m "fix(billing): admin-stripe-mrr usa classificacao real de plano e pagina trialing

classifyPlan por substring do nickname caia em 'outro' silenciosamente.
canceled_last_30d filtrava pela data de CRIACAO da assinatura, nao a de
cancelamento — respondia a pergunta errada. Removido: churn real passa a vir
do snapshot diario (admin_revenue_overview).

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

### Task 4: Migration 496 — tabelas de histórico financeiro

**Files:**
- Create: `supabase/migrations/496_billing_history_tables.sql`

- [ ] **Step 1: Escrever a migration completa**

```sql
-- Migration 496 — tabelas base do painel de Inteligência de Receita do
-- Superadmin (/admin/financeiro). Ver
-- docs/superpowers/specs/2026-09-16-superadmin-financeiro-design.md.
--
-- billing_daily_snapshot: retrato diário de CADA org que tem linha em
-- `subscriptions` (paga ou não — admin_trial_*/admin_grant_* entram com
-- mrr_cents=0). É a base de MRR histórico, entrada/saída e troca de plano,
-- todos DERIVADOS da diferença entre dois dias consecutivos — nunca
-- capturados em tempo real, porque hoje nenhum evento de troca/renovação
-- deixa rastro (achado real: stripe-webhook sobrescreve `subscriptions` sem
-- logar o antes).
--
-- org_id usa ON DELETE SET NULL, NÃO CASCADE: apagar uma org não pode apagar
-- o MRR que ela gerou em meses passados — isso mudaria retroativamente um
-- gráfico que já foi mostrado. Como consequência, org_id NÃO pode ser parte
-- da chave primária (FK ON DELETE SET NULL nunca aponta pra coluna de PK,
-- que é NOT NULL por definição) — a tabela usa id substituto +
-- UNIQUE(snapshot_date, org_id).
CREATE TABLE public.billing_daily_snapshot (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_date date NOT NULL,
  org_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  stripe_subscription_id text,
  plan text NOT NULL,
  status text NOT NULL,
  mrr_cents integer NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'brl',
  is_paying boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (snapshot_date, org_id)
);

CREATE INDEX idx_billing_snapshot_date ON public.billing_daily_snapshot (snapshot_date);
CREATE INDEX idx_billing_snapshot_org ON public.billing_daily_snapshot (org_id, snapshot_date DESC);

ALTER TABLE public.billing_daily_snapshot ENABLE ROW LEVEL SECURITY;
CREATE POLICY "platform_admins_read_billing_snapshot" ON public.billing_daily_snapshot
  FOR SELECT USING (is_platform_admin());
REVOKE ALL ON public.billing_daily_snapshot FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.billing_daily_snapshot TO authenticated; -- gated pela RLS acima
GRANT INSERT, UPDATE ON public.billing_daily_snapshot TO service_role;

-- billing_invoices: dinheiro que efetivamente entrou, com a taxa REAL da
-- Stripe (lida do balance_transaction de cada cobrança, não estimada por
-- percentual). PK no id da Stripe: ingestão idempotente por construção,
-- reprocessar um período é seguro (upsert).
--
-- org_id com ON DELETE SET NULL (fatura paga é fato contábil, não some
-- porque a org foi excluída depois) — igual ao raciocínio do snapshot acima,
-- mas aqui org_id nunca foi PK, então não precisa de mudança de esquema.
--
-- mrr_cents_normalized: calculado NA INGESTÃO a partir de period_start/end
-- reais (normalizeInvoiceToMonthlyCents) — é o que permite reconstruir
-- billing_daily_snapshot pra trás sem conhecer o Price ID original de cada
-- fatura antiga.
CREATE TABLE public.billing_invoices (
  stripe_invoice_id text PRIMARY KEY,
  org_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  stripe_customer_id text,
  stripe_subscription_id text,
  amount_paid_cents integer NOT NULL,
  fee_cents integer,
  currency text NOT NULL,
  billing_reason text,
  plan text,
  mrr_cents_normalized integer NOT NULL DEFAULT 0,
  period_start timestamptz,
  period_end timestamptz,
  paid_at timestamptz NOT NULL,
  ingested_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_billing_invoices_org ON public.billing_invoices (org_id, paid_at DESC);
CREATE INDEX idx_billing_invoices_paid_at ON public.billing_invoices (paid_at);

ALTER TABLE public.billing_invoices ENABLE ROW LEVEL SECURITY;
CREATE POLICY "platform_admins_read_billing_invoices" ON public.billing_invoices
  FOR SELECT USING (is_platform_admin());
REVOKE ALL ON public.billing_invoices FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.billing_invoices TO authenticated;
GRANT INSERT, UPDATE ON public.billing_invoices TO service_role;

-- fx_rates_daily: cotação USD→BRL por dia, fonte PTAX/Banco Central
-- (olinda.bcb.gov.br — oficial, aberta, sem chave). PTAX não publica fim de
-- semana/feriado: nesse caso o cron REPETE a última cotação disponível e
-- marca source='fallback_anterior', em vez de fingir precisão que não tem.
CREATE TABLE public.fx_rates_daily (
  rate_date date PRIMARY KEY,
  usd_brl numeric(12,6) NOT NULL,
  source text NOT NULL CHECK (source IN ('ptax', 'fallback_anterior')),
  fetched_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.fx_rates_daily ENABLE ROW LEVEL SECURITY;
CREATE POLICY "platform_admins_read_fx_rates" ON public.fx_rates_daily
  FOR SELECT USING (is_platform_admin());
REVOKE ALL ON public.fx_rates_daily FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.fx_rates_daily TO authenticated;
GRANT INSERT ON public.fx_rates_daily TO service_role;
```

- [ ] **Step 2: Dry-run via SSH**

```sql
BEGIN;
\i supabase/migrations/496_billing_history_tables.sql
\d public.billing_daily_snapshot
\d public.billing_invoices
\d public.fx_rates_daily
SELECT has_table_privilege('anon', 'public.billing_daily_snapshot', 'SELECT'); -- esperado: f
SELECT has_table_privilege('authenticated', 'public.billing_daily_snapshot', 'SELECT'); -- esperado: t (gated por RLS)
ROLLBACK;
```

- [ ] **Step 3: Aplicar de verdade e verificar grants ao vivo**

Depois do dry-run limpo, aplique via SSH (sem `BEGIN`/`ROLLBACK`) e confirme:

```sql
SELECT has_table_privilege('public', 'public.billing_daily_snapshot', 'SELECT'),
       has_table_privilege('anon', 'public.billing_daily_snapshot', 'SELECT'),
       has_table_privilege('public', 'public.billing_invoices', 'SELECT'),
       has_table_privilege('anon', 'public.billing_invoices', 'SELECT'),
       has_table_privilege('public', 'public.fx_rates_daily', 'SELECT'),
       has_table_privilege('anon', 'public.fx_rates_daily', 'SELECT');
-- esperado: f, f, f, f, f, f (checa a role PUBLIC também, não só anon —
-- achado da revisão de segurança da Tarefa 4: REVOKE nomeando PUBLIC
-- explicitamente é defesa em profundidade, e a verificação precisa cobrir
-- as duas roles pra confirmar que funcionou)
```

**Teste negativo:** logado como usuário comum da org de teste, `SELECT * FROM billing_daily_snapshot LIMIT 1` via PostgREST (JWT de usuário comum) tem que devolver **0 linhas** (RLS bloqueando), nunca erro de "tabela não existe" nem dado real.

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/496_billing_history_tables.sql
git commit -m "feat(billing): tabelas de historico financeiro (snapshot diario, faturas, cambio)

billing_daily_snapshot usa id substituto + UNIQUE(snapshot_date, org_id) em
vez de PK composta, porque org_id precisa aceitar ON DELETE SET NULL (apagar
uma org nao pode apagar o MRR que ela gerou no passado).

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

### Task 5: Migration 497 — RPCs de leitura + custo fixo + backfill de snapshot

**Files:**
- Create: `supabase/migrations/497_billing_rpcs.sql`

Todas seguindo o padrão de `490_fix_fase10_admin_metrics_limit.sql`: `SECURITY DEFINER`, `SET search_path TO 'public'`, guarda `IF NOT is_platform_admin() THEN RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege'; END IF;` logo no início, e `REVOKE ALL ... FROM PUBLIC, anon` + `GRANT EXECUTE ... TO authenticated`.

- [ ] **Step 1: Escrever a migration completa**

```sql
-- Migration 497 — RPCs de leitura do painel /admin/financeiro + par
-- get/set do custo fixo da plataforma + reconstrução de histórico a partir
-- de faturas. Todas seguem o padrão de is_platform_admin() já usado em
-- admin_ai_usage/admin_places_api_usage (migrations 464/433/490).

-- ─── admin_revenue_overview: série mensal derivada do snapshot diário ──────
CREATE OR REPLACE FUNCTION public.admin_revenue_overview(p_months integer DEFAULT 12)
RETURNS TABLE(
  month_start date,
  mrr_cents bigint,
  paying_orgs integer,
  arpu_cents numeric,
  new_orgs integer,
  churned_orgs integer,
  churn_rate numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  WITH months AS (
    SELECT date_trunc('month', d)::date AS month_start
    FROM generate_series(
      date_trunc('month', CURRENT_DATE) - ((p_months - 1) || ' months')::interval,
      date_trunc('month', CURRENT_DATE),
      '1 month'::interval
    ) d
  ),
  -- último snapshot de cada ENTIDADE (org viva, ou org já excluída
  -- identificada por stripe_subscription_id) em cada mês. entity_key NUNCA
  -- usa só org_id: apagar uma org zera org_id (ON DELETE SET NULL, de
  -- propósito -- migration 496) em TODAS as linhas históricas dela, então
  -- agrupar só por org_id faria linhas de orgs excluídas diferentes
  -- colidirem umas com as outras (todo NULL cai no mesmo grupo). Achado
  -- real na revisão de qualidade da Tarefa 5, 2026-09-16: o filtro anterior
  -- (`AND s.org_id IS NOT NULL`) excluía TODO o histórico de uma org depois
  -- dela ser apagada, mudando retroativamente o gráfico de meses passados
  -- que já tinham sido mostrados -- exatamente o que a migration 496 dizia
  -- que nunca deveria acontecer. stripe_subscription_id (texto simples, não
  -- é FK, não é zerado pela exclusão) é quem continua identificando a
  -- entidade depois do org_id sumir.
  eom_snapshot AS (
    SELECT m.month_start,
           s.org_id,
           COALESCE(s.org_id::text, s.stripe_subscription_id, s.id::text) AS entity_key,
           s.mrr_cents, s.is_paying,
           row_number() OVER (
             PARTITION BY m.month_start, COALESCE(s.org_id::text, s.stripe_subscription_id, s.id::text)
             ORDER BY s.snapshot_date DESC
           ) AS rn
    FROM months m
    JOIN public.billing_daily_snapshot s
      ON s.snapshot_date <= (m.month_start + interval '1 month' - interval '1 day')::date
     AND s.snapshot_date >  (m.month_start - interval '1 month')::date
  ),
  monthly AS (
    SELECT month_start,
           SUM(mrr_cents) FILTER (WHERE rn = 1) AS mrr_cents,
           COUNT(*) FILTER (WHERE rn = 1 AND is_paying) AS paying_orgs
    FROM eom_snapshot
    WHERE rn = 1
    GROUP BY month_start
  ),
  -- entradas: entidade que não tinha snapshot pagante no mês anterior e passou a ter
  flags AS (
    SELECT month_start, entity_key,
           bool_or(is_paying) FILTER (WHERE rn = 1) AS paying_this_month
    FROM eom_snapshot
    GROUP BY month_start, entity_key
  ),
  movement AS (
    SELECT f.month_start,
           COUNT(*) FILTER (
             WHERE f.paying_this_month AND NOT COALESCE(prev.paying_this_month, false)
           ) AS new_orgs,
           COUNT(*) FILTER (
             WHERE NOT f.paying_this_month AND COALESCE(prev.paying_this_month, false)
           ) AS churned_orgs
    FROM flags f
    LEFT JOIN flags prev
      ON prev.entity_key = f.entity_key
     AND prev.month_start = (f.month_start - interval '1 month')::date
    GROUP BY f.month_start
  )
  SELECT
    m.month_start,
    COALESCE(mo.mrr_cents, 0),
    COALESCE(mo.paying_orgs, 0)::integer,
    CASE WHEN COALESCE(mo.paying_orgs, 0) > 0
      THEN ROUND(COALESCE(mo.mrr_cents, 0)::numeric / mo.paying_orgs, 2)
      ELSE 0 END,
    COALESCE(mv.new_orgs, 0)::integer,
    COALESCE(mv.churned_orgs, 0)::integer,
    CASE WHEN COALESCE(mo.paying_orgs, 0) + COALESCE(mv.churned_orgs, 0) > 0
      THEN ROUND(100.0 * COALESCE(mv.churned_orgs, 0) / (COALESCE(mo.paying_orgs, 0) + COALESCE(mv.churned_orgs, 0)), 2)
      ELSE 0 END
  FROM months m
  LEFT JOIN monthly mo ON mo.month_start = m.month_start
  LEFT JOIN movement mv ON mv.month_start = m.month_start
  ORDER BY m.month_start;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_revenue_overview(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_revenue_overview(integer) TO authenticated;

-- ─── admin_revenue_movements: quem entrou/saiu/trocou de plano no período ──
CREATE OR REPLACE FUNCTION public.admin_revenue_movements(p_from date, p_to date)
RETURNS TABLE(
  event_date date,
  org_id uuid,
  org_name text,
  event_type text,
  plan_before text,
  plan_after text,
  mrr_before_cents integer,
  mrr_after_cents integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  WITH ranked AS (
    -- entity_key (não só org_id) pelo mesmo motivo de admin_revenue_overview:
    -- excluir uma org zera org_id (ON DELETE SET NULL) em TODAS as linhas
    -- históricas dela, inclusive eventos já mostrados no passado -- sem
    -- isso, um evento de "saída" já exibido ao admin sumiria silenciosamente
    -- depois da org ser excluída (achado real na re-revisão da Tarefa 5,
    -- 2026-09-16 -- mesma classe do achado crítico original, que não tinha
    -- sido propagada pra essa função irmã). Sem corte de snapshot_date na
    -- CTE: o LAG precisa olhar o histórico INTEIRO da entidade pra achar o
    -- último dia real antes de p_from, não só p_from-1 -- se o cron falhar
    -- bem nesse dia (já aconteceu neste projeto, falha de Vault/auth), a
    -- primeira linha visível ficaria sem "anterior" e geraria um evento de
    -- entrada falso. O filtro de período fica só no WHERE externo, depois
    -- do LAG já ter sido calculado.
    SELECT s.*,
           COALESCE(s.org_id::text, s.stripe_subscription_id, s.id::text) AS entity_key,
           LAG(s.plan) OVER w AS prev_plan, LAG(s.mrr_cents) OVER w AS prev_mrr,
           LAG(s.is_paying) OVER w AS prev_is_paying
    FROM public.billing_daily_snapshot s
    WINDOW w AS (PARTITION BY COALESCE(s.org_id::text, s.stripe_subscription_id, s.id::text) ORDER BY s.snapshot_date)
  )
  SELECT
    r.snapshot_date,
    r.org_id,
    COALESCE(o.name, 'Org excluída'),
    CASE
      WHEN r.is_paying AND NOT COALESCE(r.prev_is_paying, false) THEN 'entrada'
      WHEN NOT r.is_paying AND COALESCE(r.prev_is_paying, false) THEN 'saida'
      WHEN r.plan IS DISTINCT FROM r.prev_plan AND r.prev_plan IS NOT NULL THEN 'troca_plano'
      ELSE NULL
    END AS event_type,
    r.prev_plan,
    r.plan,
    COALESCE(r.prev_mrr, 0),
    r.mrr_cents
  FROM ranked r
  LEFT JOIN public.organizations o ON o.id = r.org_id
  WHERE r.snapshot_date >= p_from AND r.snapshot_date <= p_to
    AND (
      (r.is_paying AND NOT COALESCE(r.prev_is_paying, false)) OR
      (NOT r.is_paying AND COALESCE(r.prev_is_paying, false)) OR
      (r.plan IS DISTINCT FROM r.prev_plan AND r.prev_plan IS NOT NULL)
    )
  ORDER BY r.snapshot_date DESC;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_revenue_movements(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_revenue_movements(date, date) TO authenticated;

-- ─── admin_org_margin: receita - custo variavel - taxa Stripe, por cliente ──
-- SEM LIMIT fixo (paginação por parâmetro) — diferente de admin_ai_usage/
-- admin_places_api_usage, que hoje truncam em 50 silenciosamente.
CREATE OR REPLACE FUNCTION public.admin_org_margin(
  p_from date, p_to date, p_limit integer DEFAULT 100, p_offset integer DEFAULT 0
)
RETURNS TABLE(
  org_id uuid,
  org_name text,
  revenue_brl_cents bigint,
  fee_brl_cents bigint,
  places_cost_brl_cents bigint,
  ai_cost_brl_cents bigint,
  margin_brl_cents bigint,
  margin_pct numeric,
  total_count bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  WITH inv AS (
    SELECT i.org_id, SUM(i.amount_paid_cents) AS revenue, SUM(COALESCE(i.fee_cents, 0)) AS fee
    FROM public.billing_invoices i
    WHERE i.paid_at::date BETWEEN p_from AND p_to
    GROUP BY i.org_id
  ),
  places AS (
    SELECT p.org_id,
           SUM(p.cost_usd * COALESCE(fx.usd_brl, (SELECT usd_brl FROM public.fx_rates_daily ORDER BY rate_date DESC LIMIT 1))) AS cost_brl
    FROM public.places_api_usage_log p
    LEFT JOIN public.fx_rates_daily fx ON fx.rate_date = p.created_at::date
    WHERE p.created_at::date BETWEEN p_from AND p_to AND p.match_type = 'miss'
    GROUP BY p.org_id
  ),
  ai AS (
    SELECT a.org_id,
           SUM(a.cost_usd * COALESCE(fx.usd_brl, (SELECT usd_brl FROM public.fx_rates_daily ORDER BY rate_date DESC LIMIT 1))) AS cost_brl
    FROM public.ai_usage_log a
    LEFT JOIN public.fx_rates_daily fx ON fx.rate_date = a.created_at::date
    WHERE a.created_at::date BETWEEN p_from AND p_to
    GROUP BY a.org_id
  ),
  -- Orgs excluídas (org_id NULL em mais de uma das 3 fontes) podem aparecer
  -- fragmentadas em várias linhas "Org excluída" em vez de uma só --
  -- diferente do snapshot diário, não existe nenhuma coluna em comum entre
  -- billing_invoices/places_api_usage_log/ai_usage_log que sobreviva à
  -- exclusão pra correlacionar de verdade. Os totais agregados continuam
  -- corretos; só a granularidade por linha degrada nesse caso raro
  -- (avaliado e aceito na revisão de qualidade da Tarefa 5, 2026-09-16).
  combined AS (
    SELECT
      COALESCE(inv.org_id, places.org_id, ai.org_id) AS org_id,
      COALESCE(inv.revenue, 0) AS revenue_cents,
      COALESCE(inv.fee, 0) AS fee_cents,
      COALESCE(ROUND(places.cost_brl * 100), 0) AS places_cents,
      COALESCE(ROUND(ai.cost_brl * 100), 0) AS ai_cents
    FROM inv
    FULL OUTER JOIN places ON places.org_id = inv.org_id
    FULL OUTER JOIN ai ON ai.org_id = COALESCE(inv.org_id, places.org_id)
  ),
  total AS (SELECT COUNT(*) AS n FROM combined)
  SELECT
    c.org_id,
    COALESCE(o.name, 'Org excluída'),
    c.revenue_cents,
    c.fee_cents,
    c.places_cents,
    c.ai_cents,
    (c.revenue_cents - c.fee_cents - c.places_cents - c.ai_cents),
    CASE WHEN c.revenue_cents > 0
      THEN ROUND(100.0 * (c.revenue_cents - c.fee_cents - c.places_cents - c.ai_cents) / c.revenue_cents, 2)
      ELSE 0 END,
    total.n
  FROM combined c
  LEFT JOIN public.organizations o ON o.id = c.org_id
  CROSS JOIN total
  ORDER BY (c.revenue_cents - c.fee_cents - c.places_cents - c.ai_cents) ASC -- pior margem primeiro
  LIMIT p_limit OFFSET p_offset;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_org_margin(date, date, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_org_margin(date, date, integer, integer) TO authenticated;

-- ─── admin_platform_result: consolidado + ponto de equilíbrio ──────────────
CREATE OR REPLACE FUNCTION public.admin_platform_result(p_from date, p_to date)
RETURNS TABLE(
  revenue_brl_cents bigint,
  variable_cost_brl_cents bigint,
  fee_brl_cents bigint,
  fixed_cost_brl_cents bigint,
  result_brl_cents bigint,
  paying_orgs integer,
  breakeven_customers numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_revenue bigint;
  v_fee bigint;
  v_places bigint;
  v_ai bigint;
  v_fixed bigint;
  v_fixed_raw text;
  v_paying integer;
  v_arpu numeric;
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT COALESCE(SUM(amount_paid_cents), 0), COALESCE(SUM(fee_cents), 0)
    INTO v_revenue, v_fee
    FROM public.billing_invoices WHERE paid_at::date BETWEEN p_from AND p_to;

  -- Fallback de câmbio igual ao de admin_org_margin: cotação exata da data
  -- do gasto, senão a última conhecida. Câmbio 1:1 (versão anterior desta
  -- função, achado real da implementação da Tarefa 5) subestimava o custo
  -- em ~5x e divergia sem motivo do padrão já usado na RPC irmã.
  SELECT COALESCE(ROUND(SUM(p.cost_usd * COALESCE(fx.usd_brl, (SELECT usd_brl FROM public.fx_rates_daily ORDER BY rate_date DESC LIMIT 1))) * 100), 0)
    INTO v_places
    FROM public.places_api_usage_log p
    LEFT JOIN public.fx_rates_daily fx ON fx.rate_date = p.created_at::date
    WHERE p.created_at::date BETWEEN p_from AND p_to AND p.match_type = 'miss';

  SELECT COALESCE(ROUND(SUM(a.cost_usd * COALESCE(fx.usd_brl, (SELECT usd_brl FROM public.fx_rates_daily ORDER BY rate_date DESC LIMIT 1))) * 100), 0)
    INTO v_ai
    FROM public.ai_usage_log a
    LEFT JOIN public.fx_rates_daily fx ON fx.rate_date = a.created_at::date
    WHERE a.created_at::date BETWEEN p_from AND p_to;

  -- COALESCE aplicado FORA do SELECT (não dentro da lista) — se a linha
  -- ainda não existir em _system_config (antes do primeiro
  -- admin_set_platform_fixed_cost), o SELECT INTO não projeta nada e
  -- v_fixed fica NULL, não 16666; o COALESCE precisa vir depois, igual ao
  -- padrão já usado em admin_get_platform_fixed_cost.
  SELECT value INTO v_fixed_raw
    FROM public._system_config WHERE key = 'platform_fixed_cost_brl_cents';
  v_fixed := COALESCE(v_fixed_raw::bigint, 16666);

  SELECT COUNT(*) INTO v_paying
    FROM public.billing_daily_snapshot
    WHERE snapshot_date = p_to AND is_paying;

  v_arpu := CASE WHEN v_paying > 0 THEN v_revenue::numeric / v_paying ELSE 0 END;

  RETURN QUERY SELECT
    v_revenue, v_places + v_ai, v_fee, v_fixed,
    (v_revenue - v_places - v_ai - v_fee - v_fixed),
    v_paying,
    CASE WHEN v_arpu > 0 THEN ROUND(v_fixed / v_arpu, 1) ELSE NULL END;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_platform_result(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_platform_result(date, date) TO authenticated;

-- ─── Custo fixo da plataforma: get/set em _system_config ───────────────────
-- _system_config não tem NENHUMA policy (só service_role/SECURITY DEFINER
-- acessam) — por isso o par get/set, não select direto.
CREATE OR REPLACE FUNCTION public.admin_get_platform_fixed_cost()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE v_value text;
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT value INTO v_value FROM public._system_config WHERE key = 'platform_fixed_cost_brl_cents';
  RETURN COALESCE(v_value::integer, 16666);
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_get_platform_fixed_cost() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_platform_fixed_cost() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_set_platform_fixed_cost(p_value_cents integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_value_cents < 0 THEN
    RAISE EXCEPTION 'Valor não pode ser negativo';
  END IF;
  INSERT INTO public._system_config (key, value, updated_at)
  VALUES ('platform_fixed_cost_brl_cents', p_value_cents::text, now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_set_platform_fixed_cost(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_platform_fixed_cost(integer) TO authenticated;

-- ─── Backfill: reconstroi billing_daily_snapshot a partir de faturas pagas ──
-- Só cobre dias com pelo menos 1 fatura cobrindo aquele período — sem fatura
-- paga não há receita a reconstruir, e está correto não inventar um valor.
-- ON CONFLICT DO NOTHING: nunca sobrescreve um dia que o cron diário (mais
-- preciso — sabe de trial/past_due, que fatura sozinha não revela) já
-- tenha gravado de verdade.
CREATE OR REPLACE FUNCTION public.admin_backfill_snapshot_from_invoices()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_min_date date;
  v_inserted integer;
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT MIN(period_start)::date INTO v_min_date
    FROM public.billing_invoices WHERE org_id IS NOT NULL AND period_start IS NOT NULL;

  IF v_min_date IS NULL THEN
    RETURN 0; -- nenhuma fatura ingerida ainda
  END IF;

  WITH days AS (
    SELECT generate_series(v_min_date, CURRENT_DATE - 1, '1 day'::interval)::date AS d
  ),
  covered AS (
    -- billing_reason filtrado pra 'subscription_create'/'subscription_cycle':
    -- fatura de PRORAÇÃO ('subscription_update', troca de plano no meio do
    -- ciclo) tem period_start/period_end curto por natureza (o restante do
    -- ciclo atual, às vezes poucas horas) — mrr_cents_normalized(500 centavos
    -- em período de 1h) já vira ~360000 mesmo com o guard de
    -- normalizeInvoiceToMonthlyCents (achado real na revisão de qualidade da
    -- Tarefa 2, 2026-09-16). Fatura de proração é fato contábil real (fica em
    -- billing_invoices pra receita/admin_org_margin, que soma valor bruto
    -- pago, sem normalizar) mas não representa "o MRR daquele dia" e não deve
    -- alimentar a reconstrução de snapshot.
    SELECT d.d AS snapshot_date, i.org_id, i.plan, i.mrr_cents_normalized, i.currency,
           i.stripe_subscription_id,
           row_number() OVER (PARTITION BY d.d, i.org_id ORDER BY i.paid_at DESC) AS rn
    FROM days d
    JOIN public.billing_invoices i
      ON i.org_id IS NOT NULL
     AND i.period_start IS NOT NULL AND i.period_end IS NOT NULL
     AND i.billing_reason IN ('subscription_create', 'subscription_cycle')
     AND d.d >= i.period_start::date
     AND d.d <  i.period_end::date
  )
  INSERT INTO public.billing_daily_snapshot
    (snapshot_date, org_id, stripe_subscription_id, plan, status, mrr_cents, currency, is_paying)
  SELECT c.snapshot_date, c.org_id, c.stripe_subscription_id, c.plan, 'active',
         c.mrr_cents_normalized, c.currency, true
  FROM covered c
  WHERE c.rn = 1
  ON CONFLICT (snapshot_date, org_id) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  RETURN v_inserted;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_backfill_snapshot_from_invoices() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_backfill_snapshot_from_invoices() TO authenticated;
```

- [ ] **Step 2: Dry-run via SSH**

```sql
BEGIN;
\i supabase/migrations/497_billing_rpcs.sql
\df admin_revenue_overview
\df admin_org_margin
\df admin_platform_result
\df admin_backfill_snapshot_from_invoices
ROLLBACK;
```

- [ ] **Step 3: Aplicar de verdade e verificar grants ao vivo**

```sql
SELECT has_function_privilege('public', 'admin_revenue_overview(int)', 'EXECUTE'),
       has_function_privilege('anon', 'admin_revenue_overview(int)', 'EXECUTE'),
       has_function_privilege('authenticated', 'admin_revenue_overview(int)', 'EXECUTE');
-- esperado: f, f, t (a guarda interna é quem barra quem não é admin)
```

Repita pras outras 6 funções (`admin_revenue_movements`, `admin_org_margin`, `admin_platform_result`, `admin_get_platform_fixed_cost`, `admin_set_platform_fixed_cost`, `admin_backfill_snapshot_from_invoices`).

**Teste negativo (obrigatório, todas as 7 RPCs):** logado como usuário comum da org de teste, `SELECT * FROM admin_revenue_overview(12)` via `supabase.rpc(...)` com o JWT desse usuário tem que devolver erro `insufficient_privilege` / "Acesso negado" — nunca dado.

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/497_billing_rpcs.sql
git commit -m "feat(billing): RPCs de receita, margem por cliente, resultado e custo fixo

Todas com guarda is_platform_admin() no padrao das RPCs de metricas
existentes. admin_org_margin nao trunca em 50 (paginacao por parametro,
ao contrario de admin_ai_usage/admin_places_api_usage). Backfill de snapshot
reconstroi historico a partir do periodo real de cada fatura paga.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

### Task 6: Migration 498 — cron diário

**Files:**
- Create: `supabase/migrations/498_billing_daily_cron.sql`

Segue exatamente o padrão de `trigger_radar_scans()` (migration 468): função `SECURITY DEFINER` lê `vault.decrypted_secrets` (`storage_supabase_url` + `cron_secret`, os mesmos usados por todo o resto do sistema — não criar segredo novo) e dispara a Edge Function via `net.http_post`.

- [ ] **Step 1: Escrever a migration**

```sql
-- Migration 498 — cron diário do snapshot de billing. Mesmo padrão de
-- trigger_radar_scans() (migration 468): lê 'storage_supabase_url' e
-- 'cron_secret' do Vault — o MESMO cron_secret usado por todo o resto do
-- sistema, não um segredo novo.
CREATE OR REPLACE FUNCTION public.trigger_billing_snapshot()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url    text;
  v_secret text;
BEGIN
  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets WHERE name = 'storage_supabase_url' LIMIT 1;
  IF v_url IS NULL THEN
    RAISE WARNING '[trigger_billing_snapshot] Vault sem storage_supabase_url — abortando';
    RETURN;
  END IF;

  SELECT decrypted_secret INTO v_secret
    FROM vault.decrypted_secrets WHERE name = 'cron_secret' LIMIT 1;
  IF v_secret IS NULL THEN
    RAISE WARNING '[trigger_billing_snapshot] Vault sem cron_secret — abortando';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url     := v_url || '/functions/v1/billing-snapshot',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || v_secret
    ),
    body    := '{"cron": true}'::jsonb
  );
END;
$$;

-- Sem este par, a função nasceria executável por anon/authenticated SEM
-- LOGIN: este projeto tem ALTER DEFAULT PRIVILEGES no schema public que
-- concede EXECUTE direto pra anon/authenticated em função nova (achado real
-- confirmado ao vivo na migration 470, que corrigiu exatamente essa mesma
-- classe de bug pra trigger_radar_scans() -- função gêmea desta, estrutura
-- idêntica). service_role, não authenticated: só o próprio pg_cron deveria
-- chamar isto, nunca via API. (Achado real na revisão de qualidade da
-- Tarefa 6, 2026-09-16 -- a spec original desta migration tinha copiado o
-- texto de ANTES da correção 470, sem o REVOKE/GRANT.)
REVOKE ALL ON FUNCTION public.trigger_billing_snapshot() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trigger_billing_snapshot() TO service_role;

-- 05:10 UTC — depois do fechamento do dia em São Paulo (UTC-3, ou seja
-- 02:10 local) e antes do cron de limpeza de dados das 06:30 UTC
-- (dizpara-data-cleanup, migration 077/427).
--
-- Busca o jobid por nome primeiro (nunca cron.unschedule('nome' text) — é
-- no-op silencioso neste projeto, ver CLAUDE.md) — aqui é só segurança
-- porque o job ainda não existe, mas segue o padrão pra qualquer reaplicação
-- futura desta migration não duplicar.
DO $$
DECLARE
  v_jobid bigint;
BEGIN
  SELECT jobid INTO v_jobid FROM cron.job WHERE jobname = 'dizpara-billing-snapshot';
  IF v_jobid IS NOT NULL THEN
    PERFORM cron.unschedule(v_jobid);
  END IF;
END $$;

SELECT cron.schedule(
  'dizpara-billing-snapshot',
  '10 5 * * *',
  $cron_cmd$ SELECT public.trigger_billing_snapshot(); $cron_cmd$
);
```

- [ ] **Step 2: Dry-run via SSH**

```sql
BEGIN;
\i supabase/migrations/498_billing_daily_cron.sql
SELECT jobname, schedule FROM cron.job WHERE jobname = 'dizpara-billing-snapshot';
-- esperado: exatamente 1 linha, schedule = '10 5 * * *'
ROLLBACK;
```

- [ ] **Step 3: Aplicar de verdade**

```sql
SELECT jobname, schedule, username FROM cron.job WHERE jobname = 'dizpara-billing-snapshot';
```

Esperado: exatamente **1** linha. Se aparecer mais de uma, algo já tinha esse nome — investigue antes de seguir (não é esperado, mas o `CLAUDE.md` documenta que esse é exatamente o sintoma do bug de `cron.unschedule` de texto).

**Verificação de grants obrigatória** (achado real da revisão de qualidade — `trigger_radar_scans()` já esteve exposta a `anon` sem login pelo mesmo mecanismo antes da migration 470):

```sql
SELECT has_function_privilege('public', 'trigger_billing_snapshot()', 'EXECUTE'),
       has_function_privilege('anon', 'trigger_billing_snapshot()', 'EXECUTE'),
       has_function_privilege('authenticated', 'trigger_billing_snapshot()', 'EXECUTE'),
       has_function_privilege('service_role', 'trigger_billing_snapshot()', 'EXECUTE');
-- esperado: f, f, f, t
```

**Não** teste chamando `trigger_billing_snapshot()` manualmente ainda — a Edge Function (Task 8) não existe até essa tarefa terminar. A verificação real do cron acontece na Task 10.

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/498_billing_daily_cron.sql
git commit -m "feat(billing): agenda cron diario do snapshot financeiro (05:10 UTC)

Mesmo padrao de trigger_radar_scans (migration 468): le storage_supabase_url
e cron_secret do Vault, dispara billing-snapshot via net.http_post.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

### Task 7: Migration 499 — corrigir retenção do top-up de WhatsApp

**Files:**
- Create: `supabase/migrations/499_fix_whatsapp_topup_retention.sql`

Defeito real em produção: `extra_whatsapp_campaigns_purchased` (criado na migration 486, depois da 343) nunca entrou na lista de 365 dias — está sendo apagado aos 60. Reagenda o mesmo job com a lista corrigida, usando o padrão seguro (`jobid`, não nome).

- [ ] **Step 1: Escrever a migration**

```sql
-- Migration 499 — extra_whatsapp_campaigns_purchased (migration 486) nunca
-- foi adicionado à lista de retenção de 365 dias do cron
-- cleanup-org-activity-log (migration 343), que só conhecia os tipos de
-- evento que já existiam quando foi escrita. Consequência real: registro de
-- receita de top-up de WhatsApp está sendo apagado aos 60 dias, não 365.
-- O comentário original da 343 já previa esse risco: "Tipo novo que não for
-- adicionado aqui cai no padrão de 60 dias abaixo".
--
-- Isso NÃO recupera o que já foi apagado — o backfill de faturas
-- (Task 9/billing-backfill) cobre esse buraco, já que top-up é cobrança e
-- portanto tem fatura na Stripe independente do que sobrou em
-- org_activity_log.
DO $$
DECLARE
  v_jobid bigint;
BEGIN
  SELECT jobid INTO v_jobid FROM cron.job WHERE jobname = 'cleanup-org-activity-log';
  IF v_jobid IS NOT NULL THEN
    PERFORM cron.unschedule(v_jobid);
  END IF;
END $$;

SELECT cron.schedule(
  'cleanup-org-activity-log',
  '0 3 * * *',
  $cron$
  DELETE FROM public.org_activity_log
  WHERE (
    (event_type IN (
      'plan_purchased', 'extra_leads_purchased', 'extra_ai_purchased',
      'extra_whatsapp_campaigns_purchased',
      'member_invited', 'member_removed', 'member_role_changed',
      'account_data_exported', 'terms_accepted', 'lgpd_rectification_requested',
      'subscription_cancel_requested', 'subscription_reactivated'
    ) AND created_at < NOW() - INTERVAL '365 days')
    OR
    (event_type NOT IN (
      'plan_purchased', 'extra_leads_purchased', 'extra_ai_purchased',
      'extra_whatsapp_campaigns_purchased',
      'member_invited', 'member_removed', 'member_role_changed',
      'account_data_exported', 'terms_accepted', 'lgpd_rectification_requested',
      'subscription_cancel_requested', 'subscription_reactivated'
    ) AND created_at < NOW() - INTERVAL '60 days')
  );
  $cron$
);
```

- [ ] **Step 2: Dry-run via SSH**

```sql
BEGIN;
\i supabase/migrations/499_fix_whatsapp_topup_retention.sql
SELECT jobname, schedule FROM cron.job WHERE jobname = 'cleanup-org-activity-log';
-- esperado: exatamente 1 linha
ROLLBACK;
```

- [ ] **Step 3: Aplicar de verdade**

```sql
SELECT COUNT(*) FROM cron.job WHERE jobname = 'cleanup-org-activity-log';
-- esperado: 1 (nunca 2 — reconfirma que o padrão jobid funcionou, igual à migration 494)
```

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/499_fix_whatsapp_topup_retention.sql
git commit -m "fix(billing): extra_whatsapp_campaigns_purchased entra na retencao de 365d

Migration 486 criou o tipo de evento depois da 343 que definiu a lista de
retencao — nunca foi adicionado, e vinha sendo apagado aos 60 dias.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

### Task 8: Edge Function `billing-snapshot`

**Files:**
- Create: `supabase/functions/billing-snapshot/index.ts`

Roda diariamente via cron (Task 6). Três passos, na mesma função porque dependem da mesma sessão Stripe e devem falhar/logar juntos: (1) busca e grava a cotação PTAX do dia; (2) varre `subscriptions` (nossa tabela, não a Stripe — é a fonte da verdade de org↔assinatura) enriquecendo com dado ao vivo da Stripe pra assinaturas reais, e grava o snapshot do dia; (3) ingere faturas pagas novas.

- [ ] **Step 1: Escrever a Edge Function**

```ts
// Edge Function de cron: roda 1x/dia (05:10 UTC, via trigger_billing_snapshot
// no Postgres — migration 498). Autenticação: Bearer CRON_SECRET, o MESMO
// segredo compartilhado usado por run-radar-scans e generate-blog-post —
// nunca SERVICE_KEY (qualquer detentor do service role não pode acionar
// isso arbitrariamente). Ver
// docs/superpowers/plans/2026-09-16-superadmin-financeiro-plan.md.
//
// Três passos na mesma função porque dependem da mesma sessão Stripe e
// devem falhar/logar juntos: câmbio do dia → snapshot de assinaturas →
// ingestão incremental de faturas pagas.

import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { logError } from '../_shared/log-error.ts'
import { PRICE_TO_PLAN } from '../_shared/stripe-prices.ts'
import { normalizeToMonthlyCents, type StripeInterval } from '../_shared/mrr.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
}

const SUPABASE_URL = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const CRON_SECRET = Deno.env.get('CRON_SECRET') ?? ''
const STRIPE_KEY = Deno.env.get('STRIPE_SECRET_KEY') ?? ''

function todayIso(): string {
  return new Date().toISOString().slice(0, 10) // YYYY-MM-DD, UTC
}

// PTAX (Banco Central, olinda.bcb.gov.br) — aberta, sem chave. Formato de
// data exigido pela API: MM-DD-YYYY. Fim de semana/feriado devolve
// value: [] (confirmado ao vivo em 2026-09-16, não é suposição).
async function fetchPtaxRate(dateIso: string): Promise<number | null> {
  const [y, m, d] = dateIso.split('-')
  const ptaxDate = `${m}-${d}-${y}`
  const url = `https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata/CotacaoDolarDia(dataCotacao='${ptaxDate}')?$format=json`
  const res = await fetch(url)
  if (!res.ok) return null
  const body = await res.json().catch(() => null) as { value?: Array<{ cotacaoVenda: number }> } | null
  const rate = body?.value?.[0]?.cotacaoVenda
  return typeof rate === 'number' ? rate : null
}

async function ensureFxRate(supabase: ReturnType<typeof createClient>, dateIso: string): Promise<number> {
  const real = await fetchPtaxRate(dateIso)
  if (real !== null) {
    await supabase.from('fx_rates_daily').upsert(
      { rate_date: dateIso, usd_brl: real, source: 'ptax' },
      { onConflict: 'rate_date' },
    )
    return real
  }
  // Fim de semana/feriado/falha: repete a última cotação conhecida.
  const { data: last } = await supabase
    .from('fx_rates_daily')
    .select('usd_brl')
    .order('rate_date', { ascending: false })
    .limit(1)
    .maybeSingle()
  const fallback = (last as { usd_brl: number } | null)?.usd_brl ?? 5.0
  await supabase.from('fx_rates_daily').upsert(
    { rate_date: dateIso, usd_brl: fallback, source: 'fallback_anterior' },
    { onConflict: 'rate_date' },
  )
  return fallback
}

async function snapshotSubscriptions(supabase: ReturnType<typeof createClient>, stripe: Stripe, dateIso: string) {
  // 1) Mapa de TODAS as assinaturas Stripe (qualquer status), por id.
  const byStripeId = new Map<string, { plan: string; mrr_cents: number; status: string }>()
  let startingAfter: string | undefined
  do {
    const page = await stripe.subscriptions.list({
      status: 'all',
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    })
    for (const sub of page.data) {
      const item = sub.items.data[0]
      if (!item) continue
      const unit = item.price.unit_amount ?? 0
      const qty = item.quantity ?? 1
      const interval = (item.price.recurring?.interval ?? 'month') as StripeInterval
      const intervalCount = item.price.recurring?.interval_count ?? 1
      const mrr = normalizeToMonthlyCents(unit, qty, interval, intervalCount)
      const plan = PRICE_TO_PLAN[item.price.id] ?? 'outro'
      byStripeId.set(sub.id, { plan, mrr_cents: mrr, status: sub.status })
    }
    startingAfter = page.has_more ? page.data[page.data.length - 1]?.id : undefined
    if (page.data.length === 0) break
  } while (startingAfter)

  // 2) Nossa tabela `subscriptions` é a fonte da verdade de org↔assinatura —
  // inclui admin_trial_*/admin_grant_* que nunca existiram na Stripe.
  // Paginado (não confia no default de max_rows do PostgREST — hoje 1000,
  // supabase/config.toml). Sem isso, passar de 1000 orgs cortaria o
  // snapshot em silêncio: orgs_snapshotted reportaria sucesso parcial como
  // se fosse total (achado real na revisão de qualidade da Tarefa 8,
  // 2026-09-16).
  const PAGE_SIZE = 1000
  const ourSubs: { org_id: string; stripe_subscription_id: string | null; plan: string; status: string }[] = []
  let from = 0
  while (true) {
    const { data, error } = await supabase
      .from('subscriptions')
      .select('org_id, stripe_subscription_id, plan, status')
      .order('org_id')
      .range(from, from + PAGE_SIZE - 1)
    if (error) throw error
    if (!data || data.length === 0) break
    ourSubs.push(...data)
    if (data.length < PAGE_SIZE) break
    from += PAGE_SIZE
  }

  const rows = (ourSubs ?? []).map((s: { org_id: string; stripe_subscription_id: string | null; plan: string; status: string }) => {
    const stripeInfo = s.stripe_subscription_id ? byStripeId.get(s.stripe_subscription_id) : undefined
    const plan = stripeInfo?.plan ?? s.plan
    const mrr_cents = stripeInfo?.mrr_cents ?? 0 // sentinela admin_trial_*/admin_grant_*: não é receita real
    const status = stripeInfo?.status ?? s.status
    return {
      snapshot_date: dateIso,
      org_id: s.org_id,
      stripe_subscription_id: s.stripe_subscription_id,
      plan,
      status,
      mrr_cents,
      currency: 'brl',
      is_paying: (status === 'active' || status === 'past_due') && mrr_cents > 0,
      // Explícito, não só o DEFAULT now() da coluna: o upsert do supabase-js
      // só atualiza no conflito as colunas presentes no payload — sem isso
      // updated_at nunca mudaria depois do primeiro INSERT de cada org.
      updated_at: new Date().toISOString(),
    }
  })

  if (rows.length > 0) {
    const { error: upsertErr } = await supabase
      .from('billing_daily_snapshot')
      .upsert(rows, { onConflict: 'snapshot_date,org_id' })
    if (upsertErr) throw upsertErr
  }
  return rows.length
}

async function ingestRecentInvoices(supabase: ReturnType<typeof createClient>, stripe: Stripe, usdBrl: number) {
  // Janela de 3 dias: cobre reprocessamento seguro (upsert por PK) mesmo se
  // o cron falhar 1-2 execuções seguidas.
  const threeDaysAgo = Math.floor((Date.now() - 3 * 24 * 60 * 60 * 1000) / 1000)
  let count = 0
  let startingAfter: string | undefined
  do {
    const page = await stripe.invoices.list({
      status: 'paid',
      created: { gte: threeDaysAgo },
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    })
    for (const invoice of page.data) {
      if (!invoice.id || invoice.amount_paid <= 0) continue
      const chargeId = typeof invoice.charge === 'string' ? invoice.charge : invoice.charge?.id
      let feeCents: number | null = null
      if (chargeId) {
        try {
          const charge = await stripe.charges.retrieve(chargeId, { expand: ['balance_transaction'] })
          const bt = charge.balance_transaction
          feeCents = typeof bt === 'object' && bt !== null ? bt.fee : null
        } catch { /* fatura pode não ter charge (ex.: valor zerado/crédito) */ }
      }

      const subId = typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id ?? null
      const custId = typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id ?? null

      // Resolve org_id pela nossa tabela subscriptions, nunca por metadata da
      // Stripe (que pode não existir em faturas antigas).
      let orgId: string | null = null
      if (subId) {
        const { data } = await supabase.from('subscriptions').select('org_id').eq('stripe_subscription_id', subId).maybeSingle()
        orgId = (data as { org_id: string } | null)?.org_id ?? null
      }
      if (!orgId && custId) {
        const { data } = await supabase.from('subscriptions').select('org_id').eq('stripe_customer_id', custId).maybeSingle()
        orgId = (data as { org_id: string } | null)?.org_id ?? null
      }

      const line = invoice.lines.data[0]
      const priceId = line?.price?.id
      const plan = priceId ? (PRICE_TO_PLAN[priceId] ?? null) : null
      const periodStart = line?.period?.start ? new Date(line.period.start * 1000) : null
      const periodEnd = line?.period?.end ? new Date(line.period.end * 1000) : null
      const mrrNormalized = periodStart && periodEnd
        ? Math.round((invoice.amount_paid * 30) / Math.max(1, (periodEnd.getTime() - periodStart.getTime()) / 86_400_000))
        : invoice.amount_paid

      await supabase.from('billing_invoices').upsert({
        stripe_invoice_id: invoice.id,
        org_id: orgId,
        stripe_customer_id: custId,
        stripe_subscription_id: subId,
        amount_paid_cents: invoice.amount_paid,
        fee_cents: feeCents,
        currency: invoice.currency,
        billing_reason: invoice.billing_reason ?? null,
        plan,
        mrr_cents_normalized: mrrNormalized,
        period_start: periodStart?.toISOString() ?? null,
        period_end: periodEnd?.toISOString() ?? null,
        paid_at: invoice.status_transitions?.paid_at
          ? new Date(invoice.status_transitions.paid_at * 1000).toISOString()
          : new Date(invoice.created * 1000).toISOString(),
      }, { onConflict: 'stripe_invoice_id' })
      count++
    }
    startingAfter = page.has_more ? page.data[page.data.length - 1]?.id : undefined
    if (page.data.length === 0) break
  } while (startingAfter)
  void usdBrl // câmbio já foi gravado por ensureFxRate; a conversão pra BRL acontece na leitura (RPCs), não na ingestão.
  return count
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const auth = req.headers.get('Authorization') ?? ''
  if (auth !== `Bearer ${CRON_SECRET}` || !CRON_SECRET) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)
  const stripe = new Stripe(STRIPE_KEY, { apiVersion: '2024-11-20.acacia' })
  const dateIso = todayIso()

  // Declaradas fora do try: se um passo falhar no meio, o catch precisa
  // saber até onde chegou pra registrar contexto útil no platform_error_log
  // -- achado real da revisão de qualidade: sem isso, o log só tinha a
  // mensagem de erro, sem dizer qual dos 3 passos falhou nem quanto já
  // tinha sido processado (o snapshot do passo 2 pode já ter sido gravado
  // com sucesso mesmo que o passo 3 falhe).
  let step = 'ensureFxRate'
  let rate: number | null = null
  let snapshotCount = 0
  let invoiceCount = 0

  try {
    rate = await ensureFxRate(supabase, dateIso)
    step = 'snapshotSubscriptions'
    snapshotCount = await snapshotSubscriptions(supabase, stripe, dateIso)
    step = 'ingestRecentInvoices'
    invoiceCount = await ingestRecentInvoices(supabase, stripe, rate)

    return new Response(JSON.stringify({
      ok: true, date: dateIso, usd_brl: rate, orgs_snapshotted: snapshotCount, invoices_ingested: invoiceCount,
    }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
  } catch (e) {
    await logError(supabase, {
      functionName: 'billing-snapshot',
      error: e,
      severity: 'error',
      context: { step, date: dateIso, usd_brl: rate, orgs_snapshotted: snapshotCount, invoices_ingested_before_failure: invoiceCount },
    })
    console.error('[billing-snapshot]', step, e)
    return new Response(JSON.stringify({
      error: e instanceof Error ? e.message : 'Erro desconhecido',
      step, orgs_snapshotted: snapshotCount, invoices_ingested_before_failure: invoiceCount,
    }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})
```

- [ ] **Step 2: Verificar**

```bash
cd c:\Users\santo\Documents\Github\diz-para
deno check --config supabase/functions/deno.json supabase/functions/billing-snapshot/index.ts
```

Compare a contagem de erros contra a baseline (`git stash`/`git stash pop`) — nenhum erro novo.

**Antes de seguir, confirme ao vivo a forma real da resposta da Stripe** (o código acima foi escrito a partir da documentação oficial da Stripe e de uma chamada real e confirmada ao PTAX — mas os campos de `invoice.lines.data[0].period`/`invoice.charge`/`balance_transaction.fee` merecem uma checagem rápida contra a conta real antes de confiar cegamente, porque a API da Stripe muda sutilmente entre versões). Rode num script solto, com a chave de teste:

```bash
curl -s https://api.stripe.com/v1/invoices?limit=1&status=paid -u "$STRIPE_SECRET_KEY:" | python -m json.tool | head -60
```

Confirme que `charge`, `subscription`, `lines.data[0].period.start/end`, `lines.data[0].price.id`, `status_transitions.paid_at` existem com esses nomes exatos na resposta real. Se algum campo tiver nome diferente nesta conta/versão, ajuste o Step 1 antes de prosseguir — **não** aplique/faça deploy com um campo não confirmado.

**Teste negativo (obrigatório):**

```bash
curl -s -X POST "https://<SUPABASE_URL>/functions/v1/billing-snapshot" -H "Authorization: Bearer token-errado"
```

Esperado: `401 {"error":"Unauthorized"}`.

- [ ] **Step 3: Commit**

```bash
git add supabase/functions/billing-snapshot/index.ts
git commit -m "feat(billing): Edge Function do snapshot diario (cambio + assinaturas + faturas)

Autenticacao por CRON_SECRET compartilhado (mesmo padrao de run-radar-scans).
Itera pela nossa tabela subscriptions (fonte da verdade org<->assinatura,
inclui sentinelas admin_trial_*/admin_grant_*), enriquecendo com dado ao
vivo da Stripe pras assinaturas reais.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

### Task 9: Edge Function `billing-backfill`

**Files:**
- Create: `supabase/functions/billing-backfill/index.ts`

Rodada sob demanda pelo superadmin (uma vez, pra popular o histórico). Ingere **todas** as faturas pagas já existentes na Stripe, com o mesmo código de resolução de fee/org/normalização da Task 8 — mas paginando o histórico inteiro, não só 3 dias.

- [ ] **Step 1: Escrever a Edge Function**

```ts
// Edge Function chamada manualmente pelo superadmin (JWT + is_platform_admin,
// nao CRON_SECRET) — carga historica completa de faturas pagas, rodada uma
// vez pra popular /admin/financeiro antes do cron diario ter acumulado
// historico proprio. Depois de ingerir, chama a RPC que reconstroi
// billing_daily_snapshot a partir do periodo de cada fatura (migration 497).
//
// Reaproveita a MESMA logica de ingestao de fatura da Task 8
// (billing-snapshot) — nao duplicada aqui porque o volume e pequeno o
// suficiente (poucos clientes) pra nao justificar extrair um 3o modulo
// so pra isso; se o volume crescer, considerar mover pra
// _shared/billing-ingest.ts.

import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { requireAdmin, jsonResponse, corsHeaders, AdminAuthError, auditLog } from '../_shared/admin-auth.ts'
import { PRICE_TO_PLAN } from '../_shared/stripe-prices.ts'

const STRIPE_KEY = Deno.env.get('STRIPE_SECRET_KEY') ?? ''

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(req) })

  let ctx
  try {
    ctx = await requireAdmin(req)
  } catch (e) {
    if (e instanceof AdminAuthError) return jsonResponse({ error: e.message }, e.status, req)
    return jsonResponse({ error: 'Erro de autenticação' }, 500, req)
  }

  const stripe = new Stripe(STRIPE_KEY, { apiVersion: '2024-11-20.acacia' })
  let invoiceCount = 0
  let startingAfter: string | undefined

  try {
    do {
      const page = await stripe.invoices.list({
        status: 'paid',
        limit: 100,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      })
      for (const invoice of page.data) {
        if (!invoice.id || invoice.amount_paid <= 0) continue
        const chargeId = typeof invoice.charge === 'string' ? invoice.charge : invoice.charge?.id
        let feeCents: number | null = null
        if (chargeId) {
          try {
            const charge = await stripe.charges.retrieve(chargeId, { expand: ['balance_transaction'] })
            const bt = charge.balance_transaction
            feeCents = typeof bt === 'object' && bt !== null ? bt.fee : null
          } catch { /* segue sem taxa — melhor registrar a receita sem fee do que perder a fatura inteira */ }
        }

        const subId = typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id ?? null
        const custId = typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id ?? null

        let orgId: string | null = null
        if (subId) {
          const { data } = await ctx.adminClient.from('subscriptions').select('org_id').eq('stripe_subscription_id', subId).maybeSingle()
          orgId = (data as { org_id: string } | null)?.org_id ?? null
        }
        if (!orgId && custId) {
          const { data } = await ctx.adminClient.from('subscriptions').select('org_id').eq('stripe_customer_id', custId).maybeSingle()
          orgId = (data as { org_id: string } | null)?.org_id ?? null
        }

        const line = invoice.lines.data[0]
        const priceId = line?.price?.id
        const plan = priceId ? (PRICE_TO_PLAN[priceId] ?? null) : null
        const periodStart = line?.period?.start ? new Date(line.period.start * 1000) : null
        const periodEnd = line?.period?.end ? new Date(line.period.end * 1000) : null
        const mrrNormalized = periodStart && periodEnd
          ? Math.round((invoice.amount_paid * 30) / Math.max(1, (periodEnd.getTime() - periodStart.getTime()) / 86_400_000))
          : invoice.amount_paid

        await ctx.adminClient.from('billing_invoices').upsert({
          stripe_invoice_id: invoice.id,
          org_id: orgId,
          stripe_customer_id: custId,
          stripe_subscription_id: subId,
          amount_paid_cents: invoice.amount_paid,
          fee_cents: feeCents,
          currency: invoice.currency,
          billing_reason: invoice.billing_reason ?? null,
          plan,
          mrr_cents_normalized: mrrNormalized,
          period_start: periodStart?.toISOString() ?? null,
          period_end: periodEnd?.toISOString() ?? null,
          paid_at: invoice.status_transitions?.paid_at
            ? new Date(invoice.status_transitions.paid_at * 1000).toISOString()
            : new Date(invoice.created * 1000).toISOString(),
        }, { onConflict: 'stripe_invoice_id' })
        invoiceCount++
      }
      startingAfter = page.has_more ? page.data[page.data.length - 1]?.id : undefined
      if (page.data.length === 0) break
    } while (startingAfter)

    const { data: snapshotRows } = await ctx.adminClient.rpc('admin_backfill_snapshot_from_invoices')

    await auditLog(ctx, {
      action: 'billing_backfill_run',
      metadata: { invoices_ingested: invoiceCount, snapshot_rows_inserted: snapshotRows },
    })

    return jsonResponse({ ok: true, invoices_ingested: invoiceCount, snapshot_rows_inserted: snapshotRows }, 200, req)
  } catch (e) {
    console.error('[billing-backfill]', e)
    return jsonResponse({ error: e instanceof Error ? e.message : 'Erro desconhecido' }, 502, req)
  }
})
```

- [ ] **Step 2: Verificar**

```bash
deno check --config supabase/functions/deno.json supabase/functions/billing-backfill/index.ts
```

Nenhum erro novo contra a baseline.

**Teste negativo (obrigatório):**

```bash
curl -s -X POST "https://<SUPABASE_URL>/functions/v1/billing-backfill" \
  -H "Authorization: Bearer <JWT_DE_USUARIO_COMUM_DA_ORG_DE_TESTE>"
```

Esperado: `403 {"error":"Acesso negado"}`.

- [ ] **Step 3: Commit**

```bash
git add supabase/functions/billing-backfill/index.ts
git commit -m "feat(billing): Edge Function de carga historica de faturas, sob demanda

Requer JWT + is_platform_admin (nao CRON_SECRET) porque quem dispara e o
superadmin pela tela, uma vez. Ingere todo o historico de faturas pagas e
chama admin_backfill_snapshot_from_invoices ao final.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

### Task 10: Aplicar em produção + primeira execução

**Files:** nenhum arquivo novo — só deploy e verificação.

- [ ] **Step 1: Parar aqui e pedir confirmação explícita do usuário**

Esta tarefa aplica 4 migrations e publica 2 Edge Functions novas em produção, e dispara uma chamada real à API da Stripe (o backfill lê o histórico de faturas de verdade). **Não prossiga sem um "pode" explícito nesta conversa.**

- [ ] **Step 2: Aplicar as 4 migrations em sequência, cada uma com dry-run antes**

Siga a ordem 496 → 497 → 498 → 499, exatamente como descrito nas Tasks 4-7 (cada uma já tem seu próprio dry-run e verificação de grants). Não pule a verificação de `has_function_privilege`/`has_table_privilege` de nenhuma.

- [ ] **Step 3: Deploy das Edge Functions via SSH**

Siga o runbook de deploy de backend já usado nesta sessão (script Python com paramiko, `"C:\Users\santo\AppData\Local\Programs\Python\Python312\python"`, backup `.bak_<timestamp>` antes de sobrescrever, `docker restart dizpara_supabase-functions-1` depois). Confirme boot-health-check com `curl` esperando 401/400/405 (nunca 500) nas duas rotas novas:

```bash
curl -s -o /dev/null -w "%{http_code}\n" -X POST "https://<SUPABASE_URL>/functions/v1/billing-snapshot"
curl -s -o /dev/null -w "%{http_code}\n" -X POST "https://<SUPABASE_URL>/functions/v1/billing-backfill"
```

Esperado: `401` nas duas (sem header de auth).

- [ ] **Step 3.5: Verificar os campos reais da API da Stripe antes de confiar no backfill**

Achado da implementação da Tarefa 8: a documentação mais recente da Stripe (via Context7) mostra que `Invoice.charge`/`Invoice.subscription`/`Invoice.payment_intent` foram reestruturados pra dentro de `invoice.parent.subscription_details.*` nas versões mais novas da API, e `line.price` virou `line.pricing`. O código pina `stripe@17` (SDK antigo) com `apiVersion: '2024-11-20.acacia'`, então **deveria** ter o formato antigo (campos no nível raiz) — mas isso não foi confirmado contra uma chamada real, só contra a doc mais atual do SDK (que reflete uma API mais nova). Antes do Step 4, rode:

```bash
curl -s "https://api.stripe.com/v1/invoices?limit=1&status=paid" \
  -u "$STRIPE_SECRET_KEY:" \
  -H "Stripe-Version: 2024-11-20.acacia" | python -m json.tool
```

Confirme que a resposta tem, no nível raiz do objeto (não dentro de `parent`): `charge`, `subscription`, `customer`, `billing_reason`, `status_transitions.paid_at`, `amount_paid`, `currency`, `created`, e que `lines.data[0]` tem `period.start`/`period.end` e `price.id` (não `pricing`). Se algum campo estiver em formato diferente do que o código em `billing-snapshot/index.ts` e `billing-backfill/index.ts` espera, **pare e corrija o código antes de prosseguir** — não aplique/rode o backfill com um campo não confirmado.

- [ ] **Step 4: Disparar o backfill uma vez, como superadmin de verdade**

Pela sessão logada do superadmin (não pela org de teste — aqui precisa ser a conta real, porque é ela que tem o JWT com `is_platform_admin() = true`):

```bash
curl -s -X POST "https://<SUPABASE_URL>/functions/v1/billing-backfill" \
  -H "Authorization: Bearer <JWT_DO_SUPERADMIN>"
```

Registre `invoices_ingested` e `snapshot_rows_inserted` da resposta.

- [ ] **Step 5: Confirmar que o cron diário existe e disparar manualmente uma vez pra validar ponta a ponta**

```sql
SELECT public.trigger_billing_snapshot();
SELECT * FROM net._http_response ORDER BY created DESC LIMIT 1; -- confirma 200, não 401/500
SELECT * FROM public.fx_rates_daily ORDER BY rate_date DESC LIMIT 3;
SELECT COUNT(*) FROM public.billing_daily_snapshot WHERE snapshot_date = CURRENT_DATE;
```

Esperado: `net._http_response` mostra status 200; `fx_rates_daily` tem a linha de hoje; `billing_daily_snapshot` tem 1 linha por org existente.

- [ ] **Step 6: Conferência dos números contra a realidade**

Compare o `mrr_total_cents` que `admin-stripe-mrr` devolve hoje (painel atual, ainda funcionando) contra `SUM(mrr_cents) FROM billing_daily_snapshot WHERE snapshot_date = CURRENT_DATE AND is_paying`. Divergência de poucos centavos por arredondamento é aceitável; divergência estrutural (dezenas de reais, ou uma org faltando) não — pare e investigue antes de seguir pro frontend.

- [ ] **Step 7: Commit da atualização deste plano**

```bash
git add docs/superpowers/plans/2026-09-16-superadmin-financeiro-plan.md
git commit -m "docs: marca a aplicacao em producao do backend financeiro como concluida

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

### Task 11: Rotas, menu e `KpiCard` compartilhado

**Files:**
- Modify: `src/app/App.tsx`
- Modify: `src/shared/components/layout/Sidebar.tsx`
- Modify: `src/shared/components/layout/MobileDrawer.tsx`
- Create: `src/features/admin/components/KpiCard.tsx`
- Modify: `src/features/admin/AdminDashboard.tsx`

- [ ] **Step 1: Extrair `KpiCard` pra arquivo próprio**

Crie `src/features/admin/components/KpiCard.tsx`:

```tsx
interface KpiCardProps {
  icon: React.ElementType
  label: string
  value: string | undefined
  hint: string
  color: 'cyan' | 'lime' | 'blue' | 'purple'
}

const COLOR_MAP: Record<KpiCardProps['color'], string> = {
  cyan:   'bg-brand-cyan/10 text-brand-cyan border-brand-cyan/30',
  lime:   'bg-brand-lime/10 text-brand-lime border-brand-lime/40',
  blue:   'bg-brand-blue/10 text-brand-blue border-brand-blue/30',
  purple: 'bg-purple-500/10 text-purple-500 border-purple-500/30',
}

export function KpiCard({ icon: Icon, label, value, hint, color }: KpiCardProps) {
  return (
    <div className="bg-card border rounded-2xl p-5 space-y-3">
      <div className={`w-10 h-10 rounded-xl border flex items-center justify-center ${COLOR_MAP[color]}`}>
        <Icon size={18} weight="fill" />
      </div>
      <div>
        <p className="text-xs text-muted-foreground font-medium">{label}</p>
        <p className="text-2xl font-bold tracking-tight tabular-nums">{value ?? '—'}</p>
        {hint && <p className="text-[11px] text-muted-foreground/70 mt-0.5">{hint}</p>}
      </div>
    </div>
  )
}
```

- [ ] **Step 2: `AdminDashboard.tsx` importa em vez de declarar**

Em `src/features/admin/AdminDashboard.tsx`, acrescente o import junto dos outros:

```tsx
import { KpiCard } from '@/features/admin/components/KpiCard'
```

E **delete** a função local `function KpiCard({ ... }) { ... }` (era o bloco por volta da linha 397-419). Todo `<KpiCard ... />` já usado na tela continua funcionando sem alteração — a assinatura é idêntica.

- [ ] **Step 3: Rota nova em `App.tsx`**

Junto dos outros lazy imports de admin (linha 168-176):

```tsx
const AdminFinanceiroPage = lazy(() => import('@/features/admin/AdminFinanceiro'))
```

E junto das rotas admin (depois da linha 310, a de `/admin/radar`):

```tsx
<Route path="/admin/financeiro" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminFinanceiroPage /></RequireAdmin></Suspense>} />
```

- [ ] **Step 4: Item no menu desktop**

Em `src/shared/components/layout/Sidebar.tsx`, acrescente `ChartLineUp` aos imports de ícone (junto dos outros do `@phosphor-icons/react`, por volta da linha 3-29):

```ts
  ChartLineUp,
```

E no grupo `'Admin'` (linha 109-115), acrescente o item:

```tsx
  {
    label: 'Admin',
    accent: 'purple',
    items: [
      { label: 'Visão Geral', href: '/admin/dashboard', icon: Crown },
      { label: 'Financeiro', href: '/admin/financeiro', icon: ChartLineUp },
    ],
  },
```

- [ ] **Step 5: Itens que faltam no menu mobile**

Em `src/shared/components/layout/MobileDrawer.tsx`, o array `adminItems` (linha 37-44) está desatualizado — falta Blog, Radar, e agora Financeiro. Acrescente `Broadcast, Newspaper, ChartLineUp` aos imports do topo (junto dos já existentes `Crown, Buildings, ListChecks, Pulse, Megaphone`), e troque o array por:

```tsx
const adminItems: Array<{ label: string; href: string; icon: React.ElementType }> = [
  { label: 'Visão Geral', href: '/admin/dashboard', icon: Crown },
  { label: 'Financeiro', href: '/admin/financeiro', icon: ChartLineUp },
  { label: 'Organizações', href: '/admin/orgs', icon: Buildings },
  { label: 'Usuários', href: '/admin/users', icon: UsersThree },
  { label: 'Auditoria', href: '/admin/audit', icon: ListChecks },
  { label: 'Sistema', href: '/admin/sistema', icon: Pulse },
  { label: 'Radar', href: '/admin/radar', icon: Broadcast },
  { label: 'Campanhas', href: '/admin/campanhas', icon: Megaphone },
  { label: 'Blog', href: '/admin/blog', icon: Newspaper },
]
```

(`UsersThree` já está importado nesse arquivo — confirme antes de duplicar o import.)

- [ ] **Step 6: Build**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```

Esperado: limpo (`AdminFinanceiro.tsx` ainda não existe até a Task 13 — se o build reclamar do import antes disso, crie um placeholder mínimo agora: `export default function AdminFinanceiroPage() { return null }` em `src/features/admin/AdminFinanceiro.tsx`, e a Task 13 substitui o arquivo inteiro).

- [ ] **Step 7: Commit**

```bash
git add src/app/App.tsx src/shared/components/layout/Sidebar.tsx src/shared/components/layout/MobileDrawer.tsx src/features/admin/components/KpiCard.tsx src/features/admin/AdminDashboard.tsx
git commit -m "feat(admin): rota/menu de /admin/financeiro + KpiCard extraido

Menu mobile tambem ganhou Blog e Radar, que faltavam desde suas proprias
telas terem sido criadas (drawer nunca foi atualizado).

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

### Task 12: Gráfico de evolução de MRR (`LazyCharts.tsx`)

**Files:**
- Modify: `src/shared/components/charts/LazyCharts.tsx`

Primeiro uso de recharts no admin — hoje os dois "gráficos" existentes (`AiUsagePanel`, `PlacesApiUsagePanel`) são barras de CSS feitas à mão.

- [ ] **Step 1: Acrescentar o componente**

No fim de `src/shared/components/charts/LazyCharts.tsx`, acrescente (reaproveitando os imports de `recharts` já existentes no topo do arquivo — `AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer` já estão importados; nada novo a importar):

```tsx
interface MrrPoint { month_start: string; mrr_cents: number }

export function MrrLineChart({ data }: { data: MrrPoint[] }) {
  const chartData = data.map((d) => ({
    label: new Date(d.month_start).toLocaleDateString('pt-BR', { month: 'short', year: '2-digit' }),
    mrr: d.mrr_cents / 100,
  }))
  const maxMrr = Math.max(1, ...chartData.map((d) => d.mrr))

  return (
    <ResponsiveContainer width="100%" height={260}>
      <AreaChart data={chartData} margin={{ top: 5, right: 5, bottom: 0, left: 10 }}>
        <defs>
          <linearGradient id="gradMrr" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="#BCE34F" stopOpacity={0.3} />
            <stop offset="95%" stopColor="#BCE34F" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
        <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} />
        <YAxis
          tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }}
          tickLine={false}
          axisLine={false}
          domain={[0, maxMrr * 1.15]}
          tickFormatter={(v) => `R$${Math.round(v)}`}
        />
        <Tooltip
          contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 10, fontSize: 12 }}
          labelStyle={{ fontWeight: 600, marginBottom: 2 }}
          formatter={(v: number) => [v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }), 'MRR']}
        />
        <Area type="monotone" dataKey="mrr" stroke="#a8cc44" strokeWidth={2} fill="url(#gradMrr)" />
      </AreaChart>
    </ResponsiveContainer>
  )
}
```

- [ ] **Step 2: Build**

```bash
pnpm build
```

Limpo.

- [ ] **Step 3: Commit**

```bash
git add src/shared/components/charts/LazyCharts.tsx
git commit -m "feat(admin): grafico de evolucao de MRR (recharts)

Primeiro uso de recharts no admin -- os graficos existentes de custo
(AiUsagePanel, PlacesApiUsagePanel) sao barras de CSS feitas a mao.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

### Task 13: Tela `/admin/financeiro`

**Files:**
- Create: `src/features/admin/AdminFinanceiro.tsx`
- Create: `src/features/admin/components/financeiro/MovementList.tsx`
- Create: `src/features/admin/components/financeiro/MarginTable.tsx`
- Create: `src/features/admin/components/financeiro/PlatformResultCard.tsx`

Este projeto **não tem testes de componente** — a verificação aqui é `pnpm build` limpo + conferência visual (login como superadmin, abrir `/admin/financeiro`), como em todo o resto do frontend.

- [ ] **Step 1: `MovementList.tsx`**

```tsx
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'
import { formatBRL } from '@/shared/lib/admin'
import { CircleNotch, ArrowUp, ArrowDown, ArrowsLeftRight } from '@phosphor-icons/react'

interface Movement {
  event_date: string
  org_id: string
  org_name: string
  event_type: 'entrada' | 'saida' | 'troca_plano'
  plan_before: string | null
  plan_after: string | null
  mrr_before_cents: number
  mrr_after_cents: number
}

const EVENT_LABEL: Record<Movement['event_type'], { label: string; icon: React.ElementType; color: string }> = {
  entrada: { label: 'Entrada', icon: ArrowUp, color: 'text-brand-lime' },
  saida: { label: 'Saída', icon: ArrowDown, color: 'text-red-500' },
  troca_plano: { label: 'Troca de plano', icon: ArrowsLeftRight, color: 'text-brand-blue' },
}

export function MovementList({ from, to }: { from: string; to: string }) {
  const { data, isLoading } = useQuery<Movement[]>({
    queryKey: ['admin-revenue-movements', from, to],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_revenue_movements' as never, { p_from: from, p_to: to } as never)
      if (error) throw error
      return (data ?? []) as Movement[]
    },
  })

  if (isLoading) return <div className="py-10 flex justify-center"><CircleNotch size={20} className="animate-spin text-muted-foreground/50" /></div>
  if (!data || data.length === 0) return <p className="text-sm text-muted-foreground py-6 text-center">Nenhuma movimentação no período.</p>

  return (
    <div className="divide-y">
      {data.map((m, i) => {
        const cfg = EVENT_LABEL[m.event_type]
        const Icon = cfg.icon
        return (
          <div key={`${m.org_id}-${m.event_date}-${i}`} className="px-6 py-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <Icon size={16} weight="bold" className={cfg.color} />
              <div className="min-w-0">
                <p className="font-semibold text-sm truncate">{m.org_name}</p>
                <p className="text-xs text-muted-foreground">
                  {cfg.label}
                  {m.event_type === 'troca_plano' && ` · ${m.plan_before} → ${m.plan_after}`}
                  {' · '}{new Date(m.event_date).toLocaleDateString('pt-BR')}
                </p>
              </div>
            </div>
            <span className={`font-mono text-sm font-semibold flex-shrink-0 ${cfg.color}`}>
              {m.event_type === 'saida' ? '−' : '+'}{formatBRL(Math.abs(m.mrr_after_cents - m.mrr_before_cents))}
            </span>
          </div>
        )
      })}
    </div>
  )
}
```

- [ ] **Step 2: `MarginTable.tsx`**

```tsx
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { supabase } from '@/shared/lib/supabase'
import { formatBRL } from '@/shared/lib/admin'
import { CircleNotch, CaretUp, CaretDown } from '@phosphor-icons/react'

interface MarginRow {
  org_id: string | null
  org_name: string
  revenue_brl_cents: number
  fee_brl_cents: number
  places_cost_brl_cents: number
  ai_cost_brl_cents: number
  margin_brl_cents: number
  margin_pct: number
  total_count: number
}

type SortKey = 'org_name' | 'revenue_brl_cents' | 'margin_brl_cents' | 'margin_pct'

export function MarginTable({ from, to }: { from: string; to: string }) {
  const [sortKey, setSortKey] = useState<SortKey>('margin_brl_cents')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc') // pior margem primeiro por padrão

  const { data, isLoading } = useQuery<MarginRow[]>({
    queryKey: ['admin-org-margin', from, to],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_org_margin' as never, { p_from: from, p_to: to, p_limit: 200, p_offset: 0 } as never)
      if (error) throw error
      return (data ?? []) as MarginRow[]
    },
  })

  if (isLoading) return <div className="py-10 flex justify-center"><CircleNotch size={20} className="animate-spin text-muted-foreground/50" /></div>
  if (!data || data.length === 0) return <p className="text-sm text-muted-foreground py-6 text-center">Sem faturas pagas no período — rode a carga histórica.</p>

  const sorted = [...data].sort((a, b) => {
    const va = a[sortKey], vb = b[sortKey]
    const cmp = typeof va === 'string' ? va.localeCompare(vb as string) : (va as number) - (vb as number)
    return sortDir === 'asc' ? cmp : -cmp
  })

  function toggleSort(key: SortKey) {
    if (key === sortKey) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    else { setSortKey(key); setSortDir('asc') }
  }

  const columns: { key: SortKey; label: string }[] = [
    { key: 'org_name', label: 'Organização' },
    { key: 'revenue_brl_cents', label: 'Receita' },
    { key: 'margin_brl_cents', label: 'Margem' },
    { key: 'margin_pct', label: 'Margem %' },
  ]

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left">
            {columns.map((c) => (
              <th key={c.key} className="px-4 py-2 font-semibold text-muted-foreground cursor-pointer select-none" onClick={() => toggleSort(c.key)}>
                <span className="inline-flex items-center gap-1">
                  {c.label}
                  {sortKey === c.key && (sortDir === 'asc' ? <CaretUp size={11} /> : <CaretDown size={11} />)}
                </span>
              </th>
            ))}
            <th className="px-4 py-2 font-semibold text-muted-foreground text-right">Places</th>
            <th className="px-4 py-2 font-semibold text-muted-foreground text-right">IA</th>
            <th className="px-4 py-2 font-semibold text-muted-foreground text-right">Taxa Stripe</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {sorted.map((r) => (
            <tr key={r.org_id ?? 'excluida'} className={r.margin_brl_cents < 0 ? 'bg-red-500/5' : undefined}>
              <td className="px-4 py-2.5 font-medium">{r.org_name}</td>
              <td className="px-4 py-2.5 font-mono">{formatBRL(r.revenue_brl_cents)}</td>
              <td className={`px-4 py-2.5 font-mono font-semibold ${r.margin_brl_cents < 0 ? 'text-red-500' : ''}`}>{formatBRL(r.margin_brl_cents)}</td>
              <td className={`px-4 py-2.5 font-mono ${r.margin_pct < 0 ? 'text-red-500' : 'text-muted-foreground'}`}>{r.margin_pct.toFixed(1)}%</td>
              <td className="px-4 py-2.5 font-mono text-right text-muted-foreground">{formatBRL(r.places_cost_brl_cents)}</td>
              <td className="px-4 py-2.5 font-mono text-right text-muted-foreground">{formatBRL(r.ai_cost_brl_cents)}</td>
              <td className="px-4 py-2.5 font-mono text-right text-muted-foreground">{formatBRL(r.fee_brl_cents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
```

- [ ] **Step 3: `PlatformResultCard.tsx`**

```tsx
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { supabase } from '@/shared/lib/supabase'
import { formatBRL } from '@/shared/lib/admin'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { CircleNotch, PencilSimple } from '@phosphor-icons/react'
import { toast } from 'sonner'

interface PlatformResult {
  revenue_brl_cents: number
  variable_cost_brl_cents: number
  fee_brl_cents: number
  fixed_cost_brl_cents: number
  result_brl_cents: number
  paying_orgs: number
  breakeven_customers: number | null
}

export function PlatformResultCard({ from, to }: { from: string; to: string }) {
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')

  const { data, isLoading } = useQuery<PlatformResult>({
    queryKey: ['admin-platform-result', from, to],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_platform_result' as never, { p_from: from, p_to: to } as never)
      if (error) throw error
      return (data as PlatformResult[])[0]
    },
  })

  async function saveFixedCost() {
    const cents = Math.round(parseFloat(draft.replace(',', '.')) * 100)
    if (!Number.isFinite(cents) || cents < 0) {
      toast.error('Valor inválido')
      return
    }
    const { error } = await supabase.rpc('admin_set_platform_fixed_cost' as never, { p_value_cents: cents } as never)
    if (error) {
      toast.error('Erro ao salvar: ' + error.message)
      return
    }
    toast.success('Custo fixo atualizado')
    setEditing(false)
    queryClient.invalidateQueries({ queryKey: ['admin-platform-result'] })
  }

  if (isLoading || !data) return <div className="py-10 flex justify-center"><CircleNotch size={20} className="animate-spin text-muted-foreground/50" /></div>

  const isPositive = data.result_brl_cents >= 0

  return (
    <div className="grid sm:grid-cols-2 gap-4">
      <div className="bg-card border rounded-2xl p-5 space-y-1">
        <p className="text-xs text-muted-foreground font-medium">Resultado do período</p>
        <p className={`text-2xl font-bold tracking-tight tabular-nums ${isPositive ? 'text-brand-lime' : 'text-red-500'}`}>
          {formatBRL(data.result_brl_cents)}
        </p>
        <p className="text-[11px] text-muted-foreground/70">
          Receita {formatBRL(data.revenue_brl_cents)} − custo variável {formatBRL(data.variable_cost_brl_cents)} − taxas {formatBRL(data.fee_brl_cents)} − fixo {formatBRL(data.fixed_cost_brl_cents)}
        </p>
      </div>
      <div className="bg-card border rounded-2xl p-5 space-y-1">
        <div className="flex items-center justify-between">
          <p className="text-xs text-muted-foreground font-medium">Custo fixo mensal (editável)</p>
          {!editing && (
            <button onClick={() => { setDraft((data.fixed_cost_brl_cents / 100).toFixed(2)); setEditing(true) }} className="text-muted-foreground hover:text-foreground">
              <PencilSimple size={14} />
            </button>
          )}
        </div>
        {editing ? (
          <div className="flex items-center gap-2 mt-1">
            <Input value={draft} onChange={(e) => setDraft(e.target.value)} className="h-8 text-sm" placeholder="166.66" />
            <Button size="sm" onClick={saveFixedCost}>Salvar</Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancelar</Button>
          </div>
        ) : (
          <p className="text-2xl font-bold tracking-tight tabular-nums">{formatBRL(data.fixed_cost_brl_cents)}</p>
        )}
        <p className="text-[11px] text-muted-foreground/70">
          {data.paying_orgs} clientes pagantes hoje
          {data.breakeven_customers !== null && ` · ponto de equilíbrio: ~${data.breakeven_customers} clientes no ticket médio atual`}
        </p>
      </div>
    </div>
  )
}
```

- [ ] **Step 4: `AdminFinanceiro.tsx`**

Primeiro acrescente esta função a `src/shared/lib/admin.ts` (junto de `fetchMrr`, seguindo exatamente o mesmo padrão — `billing-backfill` é uma Edge Function própria, não uma `action` de `admin-actions`, então não usa `adminCall`):

```ts
export async function runBillingBackfill(): Promise<{ invoices_ingested: number; snapshot_rows_inserted: number }> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Sessão inválida')

  const res = await fetch(`${SUPABASE_URL}/functions/v1/billing-backfill`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${session.access_token}` },
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error ?? 'Erro ao rodar carga histórica')
  }
  return res.json()
}
```

Agora crie `src/features/admin/AdminFinanceiro.tsx`:

```tsx
import { useQuery } from '@tanstack/react-query'
import { useState, lazy, Suspense } from 'react'
import { supabase } from '@/shared/lib/supabase'
import { runBillingBackfill, formatBRL } from '@/shared/lib/admin'
import { KpiCard } from '@/features/admin/components/KpiCard'
import { MovementList } from '@/features/admin/components/financeiro/MovementList'
import { MarginTable } from '@/features/admin/components/financeiro/MarginTable'
import { PlatformResultCard } from '@/features/admin/components/financeiro/PlatformResultCard'
import { CustomSelect } from '@/shared/ui/custom-select'
import { Button } from '@/shared/ui/button'
import { CurrencyDollar, TrendUp, Users, ChartLineUp, CircleNotch, ClockCounterClockwise } from '@phosphor-icons/react'
import { toast } from 'sonner'

const MrrLineChart = lazy(() =>
  import('@/shared/components/charts/LazyCharts').then((m) => ({ default: m.MrrLineChart }))
)

interface RevenueMonth {
  month_start: string
  mrr_cents: number
  paying_orgs: number
  arpu_cents: number
  new_orgs: number
  churned_orgs: number
  churn_rate: number
}

const WINDOW_OPTIONS = [
  { value: '6', label: 'Últimos 6 meses' },
  { value: '12', label: 'Últimos 12 meses' },
  { value: '24', label: 'Últimos 24 meses' },
]

function isoDate(d: Date) {
  return d.toISOString().slice(0, 10)
}

export default function AdminFinanceiroPage() {
  const [months, setMonths] = useState('12')
  const [runningBackfill, setRunningBackfill] = useState(false)

  const today = new Date()
  const from = isoDate(new Date(today.getFullYear(), today.getMonth(), 1))
  const to = isoDate(today)

  const { data: overview, isLoading: loadingOverview } = useQuery<RevenueMonth[]>({
    queryKey: ['admin-revenue-overview', months],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_revenue_overview' as never, { p_months: Number(months) } as never)
      if (error) throw error
      return (data ?? []) as RevenueMonth[]
    },
  })

  const current = overview?.[overview.length - 1]
  const previous = overview && overview.length > 1 ? overview[overview.length - 2] : undefined
  const mrrDelta = current && previous ? current.mrr_cents - previous.mrr_cents : null
  const hasHistory = (overview?.some((m) => m.mrr_cents > 0)) ?? false

  async function runBackfill() {
    setRunningBackfill(true)
    try {
      const result = await runBillingBackfill()
      toast.success(`Carga histórica concluída: ${result.invoices_ingested} faturas processadas`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao rodar carga histórica')
    } finally {
      setRunningBackfill(false)
    }
  }

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-8">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2"><ChartLineUp size={22} weight="fill" className="text-brand-lime" /> Financeiro</h1>
          <p className="text-sm text-muted-foreground">Receita, entradas/saídas e margem por cliente.</p>
        </div>
        <Button size="sm" variant="outline" onClick={runBackfill} disabled={runningBackfill}>
          {runningBackfill ? <CircleNotch size={14} className="animate-spin mr-2" /> : <ClockCounterClockwise size={14} className="mr-2" />}
          Rodar carga histórica
        </Button>
      </div>

      {!loadingOverview && !hasHistory && (
        <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-4 text-sm text-amber-700 dark:text-amber-400">
          Ainda sem histórico suficiente. Rode a carga histórica acima pra popular a partir das faturas já pagas na Stripe.
        </div>
      )}

      {/* Resumo */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          icon={CurrencyDollar} color="lime" label="MRR atual"
          value={loadingOverview ? '…' : current ? formatBRL(current.mrr_cents) : '—'}
          hint={mrrDelta !== null ? `${mrrDelta >= 0 ? '+' : ''}${formatBRL(mrrDelta)} vs mês anterior` : 'sem comparação'}
        />
        <KpiCard
          icon={Users} color="blue" label="Clientes pagantes"
          value={loadingOverview ? '…' : current ? String(current.paying_orgs) : '—'}
          hint={current ? `${current.new_orgs} entraram · ${current.churned_orgs} saíram` : ''}
        />
        <KpiCard
          icon={TrendUp} color="cyan" label="Ticket médio"
          value={loadingOverview ? '…' : current ? formatBRL(current.arpu_cents) : '—'}
          hint="receita ÷ clientes pagantes"
        />
        <KpiCard
          icon={ChartLineUp} color="purple" label="Churn do mês"
          value={loadingOverview ? '…' : current ? `${current.churn_rate}%` : '—'}
          hint={current ? `${current.churned_orgs} clientes` : ''}
        />
      </div>

      {/* Evolução */}
      <div className="bg-card border rounded-2xl p-5">
        <div className="flex items-center justify-between mb-3">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Evolução do MRR</p>
          <CustomSelect value={months} onValueChange={setMonths} options={WINDOW_OPTIONS} size="sm" className="w-44" />
        </div>
        {loadingOverview ? (
          <div className="py-16 flex justify-center"><CircleNotch size={20} className="animate-spin text-muted-foreground/50" /></div>
        ) : (
          <Suspense fallback={<div style={{ height: 260 }} />}>
            <MrrLineChart data={overview ?? []} />
          </Suspense>
        )}
      </div>

      {/* Movimentações */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Movimentações do mês</p>
        </div>
        <MovementList from={from} to={to} />
      </div>

      {/* Margem por cliente */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Margem por cliente (mês atual)</p>
        </div>
        <MarginTable from={from} to={to} />
      </div>

      {/* Resultado consolidado */}
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">Resultado da plataforma (mês atual)</p>
        <PlatformResultCard from={from} to={to} />
      </div>
    </div>
  )
}
```

- [ ] **Step 5: Build**

```bash
pnpm build
```

Esperado: limpo.

- [ ] **Step 6: Conferência visual**

Login como superadmin (`santoosvictor447@gmail.com`, senha em `Acessos/DizPara.md`), abra `/admin/financeiro`:
- os 4 KPIs do topo carregam sem erro;
- o gráfico de evolução renderiza (mesmo que com poucos pontos);
- clicar em "Rodar carga histórica" mostra o toast de sucesso com a contagem;
- a tabela de margem lista pelo menos 1 organização depois do backfill;
- editar o custo fixo e salvar reflete no card de resultado sem precisar recarregar a página.

- [ ] **Step 7: Commit**

```bash
git add src/features/admin/AdminFinanceiro.tsx src/features/admin/components/financeiro/ src/shared/lib/admin.ts
git commit -m "feat(admin): tela /admin/financeiro completa

5 blocos: resumo, evolucao de MRR, movimentacoes do mes, margem por cliente
e resultado consolidado com custo fixo editavel. Estado vazio honesto
enquanto o backfill nao roda.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

### Task 14: Atalho na Visão Geral + verificação final

**Files:**
- Modify: `src/features/admin/AdminDashboard.tsx`

- [x] **Step 1: Link "ver detalhe" no card de MRR**

Em `src/features/admin/AdminDashboard.tsx`, no bloco "MRR breakdown" (por volta da linha 260-263), troque:

```tsx
      {/* MRR breakdown */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">MRR por plano</p>
        </div>
```

por:

```tsx
      {/* MRR breakdown */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b flex items-center justify-between">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">MRR por plano</p>
          <Link to="/admin/financeiro" className="text-xs font-semibold text-purple-500 hover:underline">
            Ver detalhe →
          </Link>
        </div>
```

(`Link` já está importado no topo do arquivo, linha 3.)

- [x] **Step 2: Build final**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```

- [x] **Step 3: Suíte Deno completa**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read=supabase/functions --permit-no-files supabase/functions
```

Esperado: baseline + os testes novos das Tasks 1 e 2, `0 failed`.

- [x] **Step 4: Checklist de segurança — repetir todos os testes negativos**

Confirme, num único passe, que todos ainda dão erro de permissão com JWT de usuário comum da org de teste (nunca org de cliente real):
- `admin-stripe-mrr` → 403
- `admin_revenue_overview`, `admin_revenue_movements`, `admin_org_margin`, `admin_platform_result`, `admin_get_platform_fixed_cost`, `admin_set_platform_fixed_cost`, `admin_backfill_snapshot_from_invoices` → erro `insufficient_privilege` via `supabase.rpc(...)`
- `billing-snapshot` sem `CRON_SECRET` correto → 401
- `billing-backfill` sem `is_platform_admin` → 403
- `SELECT * FROM billing_daily_snapshot` / `billing_invoices` / `fx_rates_daily` via PostgREST com JWT de usuário comum → 0 linhas

Executado em 2026-09-16 com usuário de teste real criado via `create_org_member` (não service_role) na org de teste `1ebf2337-...`, role `member`, `is_platform_admin()` confirmado `false`. Todos os 5 testes (7 RPCs no caso do segundo item) deram erro/0 linhas — nenhum vazamento. Usuário de teste removido depois via `delete_user`, org de teste voltou a ter só o owner original.

- [x] **Step 5: Deploy do frontend, verificado por conteúdo**

Push + trigger do webhook do Easypanel (confirmar `git push` feito antes de disparar — Easypanel builda do GitHub, não do working tree local). Depois, achar o chunk lazy real de `AdminFinanceiro` (via `performance.getEntriesByType('resource')` filtrado pelo nome do componente, ou grep no bundle) e confirmar uma **string literal** nova do código (`"Rodar carga histórica"`, por exemplo) — nunca só o hash do `index-*.js` principal.

Confirmado em produção (`dizpara.com`): chunk `AdminDashboard-diBhaEoC.js` contém `"Ver detalhe"` e `/admin/financeiro`; chunk `AdminFinanceiro-BFdgI9Xf.js` contém `"Rodar carga histórica"`. Container `dizpara-front` novo confirmado via `docker ps` (poucos segundos de vida no momento da checagem).

- [x] **Step 6: Commit final**

```bash
git add src/features/admin/AdminDashboard.tsx
git commit -m "feat(admin): link ver detalhe do MRR aponta pra /admin/financeiro

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
git push origin main
```

---

## O que este plano deliberadamente não faz

- Coorte, LTV e previsão de receita — com menos de 5 clientes seriam números sem significado.
- Alerta ativo por WhatsApp ou e-mail — decisão do usuário: só o painel.
- Rateio do custo fixo por cliente — o número por cliente não pode mudar sozinho quando outro cliente entra ou sai.
- Custo de WhatsApp e de e-mail por cliente — não existe registro em dinheiro pra isso hoje; é um bloco próprio.
- Unificar `KpiCard` com o `StatTile` de `BusinessOverviewLive.tsx` — são componentes diferentes de propósito (um anima o número, o outro não); forçar a fusão mudaria comportamento sem necessidade. Só o `KpiCard` (já usado por `AdminDashboard`) foi extraído.
- Quebrar `admin-actions/index.ts` e `AdminOrgDetail.tsx` (2.091 e 1.888 linhas) — nenhum dos dois é tocado aqui.
