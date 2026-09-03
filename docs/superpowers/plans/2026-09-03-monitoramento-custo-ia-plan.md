# Monitoramento de Custo de IA — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dar visibilidade em tempo real, só pro superadmin em `/admin/sistema`, de quanto a DizPara gasta com IA usando as próprias chaves da plataforma (`OPENAI_API_KEY`) — por ponto de uso e por org.

**Architecture:** Uma tabela de log granular (`ai_usage_log`) alimentada por 7 pontos de código que hoje descartam o campo `usage` da resposta da OpenAI, um módulo de preço compartilhado (`_shared/ai-pricing.ts`) que calcula custo em USD no momento da chamada (não recalculado depois), um RPC `SECURITY DEFINER` (`admin_ai_usage`) e um painel React novo em `/admin/sistema` (poll 15s + Supabase Realtime), no mesmo esqueleto já usado pelo painel de Places API.

**Tech Stack:** Supabase self-hosted (Postgres + Deno Edge Functions), React 19 + TypeScript + Vite, TanStack Query, Deno test, Vitest.

**Spec completa:** `docs/superpowers/specs/2026-09-03-monitoramento-custo-ia-design.md` — leia antes de implementar qualquer tarefa, tem o raciocínio por trás de cada decisão.

---

## Task 1: Migration 464 — tabela `ai_usage_log` + RPC `admin_ai_usage` (CONTROLLER — sem subagente)

Exige dry-run via SSH antes de aplicar em produção — mesmo runbook de sempre (ver `Acessos/Servidor VPS.md`). Não dispatchar como subagente: esta tarefa mexe direto em produção.

**Files:**
- Create: `supabase/migrations/464_ai_usage_monitoring.sql`

- [ ] **Passo 1: Escrever a migration**

```sql
-- Migration 464 — monitoramento de custo de IA usando chaves PRÓPRIAS da
-- plataforma (OPENAI_API_KEY). Fora de escopo: nó "Agente de IA" dos fluxos
-- (usa credencial da própria org via Vault, não é gasto nosso) e o caminho
-- Claude em generate-message (ANTHROPIC_API_KEY configurada mas o frontend
-- nunca envia model='claude' — código morto). Ver
-- docs/superpowers/specs/2026-09-03-monitoramento-custo-ia-design.md.
--
-- Mesmo padrão de places_api_usage_log (migration 433): log granular por
-- chamada, não contador agregado — permite tendência diária e investigar
-- retroativamente qual chamada pesou mais. cost_usd é calculado NO MOMENTO
-- DA CHAMADA (no código da Edge Function, não recalculado aqui depois) —
-- é o jeito certo de registrar gasto real: se o preço da OpenAI mudar
-- amanhã, o histórico continua refletindo o que foi pago de fato.
CREATE TABLE public.ai_usage_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  usage_site text NOT NULL CHECK (usage_site IN (
    'qualify_leads_manual', 'classify_lead_responses', 'trigger_processor_ai_qualify',
    'generate_blog_post', 'generate_message', 'places_cache_embedding', 'whatsapp_audio_transcription'
  )),
  provider text NOT NULL,
  model text NOT NULL,
  input_tokens integer,
  output_tokens integer,
  audio_seconds real,
  cost_usd numeric(14,8) NOT NULL DEFAULT 0,
  cost_known boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_ai_usage_log_created ON public.ai_usage_log (created_at DESC);
CREATE INDEX idx_ai_usage_log_org ON public.ai_usage_log (org_id, created_at DESC);

ALTER TABLE public.ai_usage_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "platform_admins_read_ai_usage" ON public.ai_usage_log
  FOR SELECT USING (is_platform_admin());
REVOKE ALL ON public.ai_usage_log FROM anon, authenticated;
GRANT SELECT ON public.ai_usage_log TO authenticated; -- gated pela RLS acima
GRANT INSERT ON public.ai_usage_log TO service_role;

ALTER PUBLICATION supabase_realtime ADD TABLE public.ai_usage_log;

-- ── admin_ai_usage() ──────────────────────────────────────────────────────
-- Mesmo padrão de admin_places_api_usage (migration 433): SECURITY DEFINER
-- + guard interno de is_platform_admin(), GRANT a "authenticated" (chamado
-- direto do frontend com o JWT do usuário logado, não service_role).
CREATE OR REPLACE FUNCTION public.admin_ai_usage(p_days int DEFAULT 30)
RETURNS TABLE (
  total_cost_usd numeric,
  total_calls bigint,
  calls_unknown_price bigint,
  per_site jsonb,
  per_org jsonb,
  daily_trend jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    COALESCE(SUM(l.cost_usd), 0),
    COUNT(*),
    COUNT(*) FILTER (WHERE NOT l.cost_known),
    (
      SELECT jsonb_agg(jsonb_build_object(
        'usage_site', s.usage_site, 'calls', s.calls, 'cost_usd', s.cost_usd
      ) ORDER BY s.cost_usd DESC)
      FROM (
        SELECT sub.usage_site, COUNT(*) AS calls, COALESCE(SUM(sub.cost_usd), 0) AS cost_usd
        FROM public.ai_usage_log sub
        WHERE sub.created_at > now() - (p_days || ' days')::interval
        GROUP BY sub.usage_site
      ) s
    ) AS per_site,
    (
      SELECT jsonb_agg(jsonb_build_object(
        'org_id', o.org_id, 'org_name', o.org_name, 'calls', o.calls, 'cost_usd', o.cost_usd
      ) ORDER BY o.cost_usd DESC)
      FROM (
        SELECT org.id AS org_id, org.name AS org_name, COUNT(sub.id) AS calls, COALESCE(SUM(sub.cost_usd), 0) AS cost_usd
        FROM public.ai_usage_log sub
        JOIN public.organizations org ON org.id = sub.org_id
        WHERE sub.created_at > now() - (p_days || ' days')::interval
        GROUP BY org.id, org.name
      ) o
    ) AS per_org,
    (
      SELECT jsonb_agg(jsonb_build_object('date', d.date, 'cost_usd', d.cost_usd) ORDER BY d.date)
      FROM (
        SELECT DATE(sub.created_at) AS date, COALESCE(SUM(sub.cost_usd), 0) AS cost_usd
        FROM public.ai_usage_log sub
        WHERE sub.created_at > now() - (p_days || ' days')::interval
        GROUP BY DATE(sub.created_at)
      ) d
    ) AS daily_trend
  FROM public.ai_usage_log l
  WHERE l.created_at > now() - (p_days || ' days')::interval;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_ai_usage(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_ai_usage(int) TO authenticated;
```

- [ ] **Passo 2: Dry-run via SSH em transação `BEGIN;`/`ROLLBACK;`**

Seguir o runbook de sempre: `docker cp` do arquivo pro container do banco, depois `psql -f` dentro de um bloco `BEGIN; ... ROLLBACK;`. Confirmar que a tabela, os índices, a policy e a função são criados sem erro, e que o `ROLLBACK` desfaz tudo.

- [ ] **Passo 3: Aplicar de verdade em produção**

Mesmo processo, sem o `ROLLBACK` — `COMMIT` no final (ou rodar sem envolver em transação manual, já que é `CREATE`, idempotente por natureza do `CREATE OR REPLACE FUNCTION`, mas o `CREATE TABLE` puro falha se rodar 2x, então só aplicar uma vez de verdade).

- [ ] **Passo 4: Confirmar ao vivo**

```sql
select count(*) from information_schema.tables where table_name = 'ai_usage_log';
select proname from pg_proc where proname = 'admin_ai_usage';
```

Esperado: 1 linha na primeira, 1 linha na segunda.

- [ ] **Passo 5: Commit**

```bash
git add supabase/migrations/464_ai_usage_monitoring.sql
git commit -m "feat(admin): tabela ai_usage_log e RPC admin_ai_usage p/ monitor de custo de IA"
```

---

## Task 2: Módulo de preço `_shared/ai-pricing.ts` (subagente)

**Files:**
- Create: `supabase/functions/_shared/ai-pricing.ts`
- Test: `supabase/functions/_shared/ai-pricing.test.ts`

- [ ] **Passo 1: Escrever os testes primeiro**

```ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { calculateAiCost } from './ai-pricing.ts'

Deno.test('calculateAiCost - modelo de chat com input e output', () => {
  const result = calculateAiCost('gpt-4o-mini', { inputTokens: 1_000_000, outputTokens: 1_000_000 })
  assertEquals(result.costKnown, true)
  assertEquals(result.costUsd, 0.15 + 0.60)
})

Deno.test('calculateAiCost - embedding so tem input', () => {
  const result = calculateAiCost('text-embedding-3-small', { inputTokens: 1_000_000 })
  assertEquals(result.costKnown, true)
  assertEquals(result.costUsd, 0.02)
})

Deno.test('calculateAiCost - whisper cobra por segundo de audio, proporcional', () => {
  const result = calculateAiCost('whisper-1', { audioSeconds: 30 })
  assertEquals(result.costKnown, true)
  // 30s = 0.5 min * 0.006 USD/min
  assertEquals(result.costUsd, 0.003)
})

Deno.test('calculateAiCost - audio curto (5s) nao arredonda pra minuto cheio', () => {
  const result = calculateAiCost('whisper-1', { audioSeconds: 5 })
  assertEquals(result.costKnown, true)
  assertEquals(Math.abs(result.costUsd - (5 / 60) * 0.006) < 1e-9, true)
})

Deno.test('calculateAiCost - modelo desconhecido retorna costKnown false e custo zero', () => {
  const result = calculateAiCost('modelo-que-nao-existe', { inputTokens: 1000 })
  assertEquals(result.costKnown, false)
  assertEquals(result.costUsd, 0)
})

Deno.test('calculateAiCost - zero tokens retorna custo zero mas costKnown true', () => {
  const result = calculateAiCost('gpt-4o-mini', {})
  assertEquals(result.costKnown, true)
  assertEquals(result.costUsd, 0)
})
```

- [ ] **Passo 2: Rodar os testes e confirmar que falham**

Run: `cd supabase/functions/_shared && deno test ai-pricing.test.ts`
Expected: FAIL — `Module not found "./ai-pricing.ts"`

- [ ] **Passo 3: Implementar `ai-pricing.ts`**

```ts
// Tabela de preço da OpenAI pros 5 modelos usados com a chave PRÓPRIA da
// plataforma (OPENAI_API_KEY) — ver levantamento completo em
// docs/superpowers/specs/2026-09-03-monitoramento-custo-ia-design.md.
// Preços conferidos em developers.openai.com/api/docs/pricing (2026-09-03).
// Reconferir aqui antes de mudar — a OpenAI já cortou preço 2x este ano.
export interface AiPricing {
  inputPerMillionUsd?: number
  outputPerMillionUsd?: number
  perMinuteAudioUsd?: number
}

export const AI_PRICING: Record<string, AiPricing> = {
  'gpt-4o': { inputPerMillionUsd: 2.50, outputPerMillionUsd: 10.00 },
  'gpt-4o-mini': { inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.60 },
  'gpt-4.1-mini': { inputPerMillionUsd: 0.40, outputPerMillionUsd: 1.60 },
  'text-embedding-3-small': { inputPerMillionUsd: 0.02 },
  'whisper-1': { perMinuteAudioUsd: 0.006 },
}

// A chave de busca é o literal EXATO pedido na chamada (ex: 'gpt-4o-mini'),
// nunca o valor `data.model` ecoado na resposta da OpenAI — a API costuma
// devolver um snapshot datado (ex: gpt-4o-mini-2024-07-18) que quebraria o
// match. Todo ponto instrumentado grava o literal que pediu, não o ecoado.
export function calculateAiCost(
  model: string,
  usage: { inputTokens?: number; outputTokens?: number; audioSeconds?: number },
): { costUsd: number; costKnown: boolean } {
  const pricing = AI_PRICING[model]
  if (!pricing) return { costUsd: 0, costKnown: false }
  let cost = 0
  if (usage.inputTokens && pricing.inputPerMillionUsd) {
    cost += (usage.inputTokens / 1_000_000) * pricing.inputPerMillionUsd
  }
  if (usage.outputTokens && pricing.outputPerMillionUsd) {
    cost += (usage.outputTokens / 1_000_000) * pricing.outputPerMillionUsd
  }
  if (usage.audioSeconds && pricing.perMinuteAudioUsd) {
    cost += (usage.audioSeconds / 60) * pricing.perMinuteAudioUsd
  }
  return { costUsd: cost, costKnown: true }
}
```

- [ ] **Passo 4: Rodar os testes e confirmar que passam**

Run: `cd supabase/functions/_shared && deno test ai-pricing.test.ts`
Expected: PASS — 6/6 testes

- [ ] **Passo 5: Commit**

```bash
git add supabase/functions/_shared/ai-pricing.ts supabase/functions/_shared/ai-pricing.test.ts
git commit -m "feat(shared): modulo de preco de IA (ai-pricing.ts) p/ monitor de custo"
```

---

## Task 3: Helper `_shared/log-ai-usage.ts` (subagente)

Depende da Task 2 (`ai-pricing.ts`) já commitada.

**Files:**
- Create: `supabase/functions/_shared/log-ai-usage.ts`
- Test: `supabase/functions/_shared/log-ai-usage.test.ts`

- [ ] **Passo 1: Escrever os testes primeiro**

Mesmo estilo de `supabase/functions/_shared/log-error.test.ts` (fake client com `from().insert()` capturando as chamadas):

```ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { logAiUsage } from './log-ai-usage.ts'

function fakeSupabase(insertResult: { error: unknown }) {
  const calls: unknown[] = []
  return {
    client: {
      from(_table: string) {
        return {
          insert: (row: unknown) => {
            calls.push(row)
            return Promise.resolve(insertResult)
          },
        }
      },
      // deno-lint-ignore no-explicit-any
    } as any,
    calls,
  }
}

Deno.test('logAiUsage - grava custo calculado pra modelo conhecido', async () => {
  const { client, calls } = fakeSupabase({ error: null })
  await logAiUsage(client, {
    orgId: 'org-1',
    usageSite: 'qualify_leads_manual',
    provider: 'openai',
    model: 'gpt-4o-mini',
    inputTokens: 1000,
    outputTokens: 500,
  })
  assertEquals(calls.length, 1)
  const row = calls[0] as Record<string, unknown>
  assertEquals(row.org_id, 'org-1')
  assertEquals(row.usage_site, 'qualify_leads_manual')
  assertEquals(row.model, 'gpt-4o-mini')
  assertEquals(row.input_tokens, 1000)
  assertEquals(row.output_tokens, 500)
  assertEquals(row.cost_known, true)
  assertEquals((row.cost_usd as number) > 0, true)
})

Deno.test('logAiUsage - modelo desconhecido grava cost_known false', async () => {
  const { client, calls } = fakeSupabase({ error: null })
  await logAiUsage(client, {
    orgId: null,
    usageSite: 'generate_blog_post',
    provider: 'openai',
    model: 'modelo-futuro-desconhecido',
    inputTokens: 100,
  })
  const row = calls[0] as Record<string, unknown>
  assertEquals(row.cost_known, false)
  assertEquals(row.org_id, null)
})

Deno.test('logAiUsage - nunca lanca mesmo se o insert falhar', async () => {
  const { client } = fakeSupabase({ error: { message: 'db fora do ar' } })
  await logAiUsage(client, {
    orgId: 'org-1',
    usageSite: 'whatsapp_audio_transcription',
    provider: 'openai',
    model: 'whisper-1',
    audioSeconds: 12,
  })
  // se chegou aqui sem throw, passou
})
```

- [ ] **Passo 2: Rodar os testes e confirmar que falham**

Run: `cd supabase/functions/_shared && deno test log-ai-usage.test.ts`
Expected: FAIL — `Module not found "./log-ai-usage.ts"`

- [ ] **Passo 3: Implementar `log-ai-usage.ts`**

```ts
// Grava uso/custo de IA feito com chave PRÓPRIA da plataforma em
// ai_usage_log (migration 464), visível no painel /admin/sistema. Nunca
// lança — mesmo contrato de log-error.ts/logPlacesApiUsage: uma falha ao
// gravar métrica de custo não pode derrubar a chamada de IA que já foi
// feita e já vai ser cobrada de qualquer forma. Ver
// docs/superpowers/specs/2026-09-03-monitoramento-custo-ia-design.md.
import { calculateAiCost } from './ai-pricing.ts'

export interface LogAiUsageParams {
  orgId: string | null
  usageSite: string
  provider: string
  model: string
  inputTokens?: number
  outputTokens?: number
  audioSeconds?: number
}

// deno-lint-ignore no-explicit-any
export async function logAiUsage(supabase: any, params: LogAiUsageParams): Promise<void> {
  try {
    const { costUsd, costKnown } = calculateAiCost(params.model, params)
    await supabase.from('ai_usage_log').insert({
      org_id: params.orgId,
      usage_site: params.usageSite,
      provider: params.provider,
      model: params.model,
      input_tokens: params.inputTokens ?? null,
      output_tokens: params.outputTokens ?? null,
      audio_seconds: params.audioSeconds ?? null,
      cost_usd: costUsd,
      cost_known: costKnown,
    })
  } catch (e) {
    console.error('[logAiUsage] falha ao gravar uso de IA:', e instanceof Error ? e.message : String(e))
  }
}
```

- [ ] **Passo 4: Rodar os testes e confirmar que passam**

Run: `cd supabase/functions/_shared && deno test log-ai-usage.test.ts`
Expected: PASS — 3/3 testes

- [ ] **Passo 5: Commit**

```bash
git add supabase/functions/_shared/log-ai-usage.ts supabase/functions/_shared/log-ai-usage.test.ts
git commit -m "feat(shared): helper logAiUsage p/ registrar custo de IA (nunca lanca)"
```

---

## Task 4: Instrumentar `qualify-leads-manual` (subagente)

Depende da Task 3 já commitada.

**Files:**
- Modify: `supabase/functions/qualify-leads-manual/index.ts`

- [ ] **Passo 1: Adicionar o import**

Em `supabase/functions/qualify-leads-manual/index.ts`, a linha 17 hoje é:

```ts
import { reportToSentry } from '../_shared/sentry-report.ts'
import { buildBusinessContext } from '../_shared/business-context.ts'
```

Trocar por:

```ts
import { reportToSentry } from '../_shared/sentry-report.ts'
import { buildBusinessContext } from '../_shared/business-context.ts'
import { logAiUsage } from '../_shared/log-ai-usage.ts'
```

- [ ] **Passo 2: Adicionar parâmetros `supabase`/`orgId` na função `classifyProfile`**

A assinatura hoje (linha 59) é:

```ts
async function classifyProfile(lead: LeadRow, history: string, businessContext: string): Promise<{
```

Trocar por:

```ts
// deno-lint-ignore no-explicit-any
async function classifyProfile(lead: LeadRow, history: string, businessContext: string, supabase: any, orgId: string): Promise<{
```

- [ ] **Passo 3: Logar o uso logo após a resposta da OpenAI**

O trecho hoje (por volta da linha 148-151) é:

```ts
  try {
    if (!res?.ok) return null
    const data = await res.json()
    const raw = data.choices?.[0]?.message?.content?.trim() ?? ''
```

Trocar por:

```ts
  try {
    if (!res?.ok) return null
    const data = await res.json()
    await logAiUsage(supabase, {
      orgId,
      usageSite: 'qualify_leads_manual',
      provider: 'openai',
      model: 'gpt-4o-mini',
      inputTokens: data.usage?.prompt_tokens,
      outputTokens: data.usage?.completion_tokens,
    })
    const raw = data.choices?.[0]?.message?.content?.trim() ?? ''
```

- [ ] **Passo 4: Atualizar o call site**

O call site hoje (por volta da linha 307) é:

```ts
      const result = await classifyProfile(leadRow, history, businessContext)
```

Trocar por:

```ts
      const result = await classifyProfile(leadRow, history, businessContext, sbService, profile.org_id)
```

- [ ] **Passo 5: Verificar tipos**

Run: `pnpm build` na raiz do repo (esta função é Deno, não passa por `pnpm build` — a checagem real é `deno check`, ver Passo 6). O `pnpm build` aqui é só pra garantir que nenhum outro arquivo TypeScript do frontend quebrou por engano.
Expected: build limpo, sem erros novos.

- [ ] **Passo 6: `deno check` (mesmo comando/config do CI, ver `.github/workflows/ci.yml`)**

Run (a partir da raiz do repo): `deno check --config supabase/functions/deno.json supabase/functions/qualify-leads-manual/index.ts`
Expected: sem erros novos além dos já existentes no baseline do projeto (o projeto não tem tipos gerados do Supabase — cascata de `any` em `.rpc()` é conhecida e não é regressão nova, ver `CLAUDE.md`).

- [ ] **Passo 7: Commit**

```bash
git add supabase/functions/qualify-leads-manual/index.ts
git commit -m "feat(ai-cost): instrumenta qualify-leads-manual p/ logar tokens/custo"
```

---

## Task 5: Instrumentar `classify-lead-responses` (subagente)

Mesmo padrão da Task 4, arquivo e função diferentes.

**Files:**
- Modify: `supabase/functions/classify-lead-responses/index.ts`

- [ ] **Passo 1: Adicionar o import**

Linha 14-15 hoje:

```ts
import { reportToSentry } from '../_shared/sentry-report.ts'
import { buildBusinessContext } from '../_shared/business-context.ts'
```

Trocar por:

```ts
import { reportToSentry } from '../_shared/sentry-report.ts'
import { buildBusinessContext } from '../_shared/business-context.ts'
import { logAiUsage } from '../_shared/log-ai-usage.ts'
```

- [ ] **Passo 2: Adicionar parâmetros `supabase`/`orgId` na função `classifyIntent`**

Assinatura hoje (linha 36):

```ts
async function classifyIntent(history: string, businessContext: string): Promise<{
```

Trocar por:

```ts
// deno-lint-ignore no-explicit-any
async function classifyIntent(history: string, businessContext: string, supabase: any, orgId: string): Promise<{
```

- [ ] **Passo 3: Logar o uso logo após a resposta da OpenAI**

Trecho hoje (por volta da linha 92-95):

```ts
  try {
    if (!res?.ok) return null
    const data = await res.json()
    const raw = data.choices?.[0]?.message?.content?.trim() ?? ''
```

Trocar por:

```ts
  try {
    if (!res?.ok) return null
    const data = await res.json()
    await logAiUsage(supabase, {
      orgId,
      usageSite: 'classify_lead_responses',
      provider: 'openai',
      model: 'gpt-4o-mini',
      inputTokens: data.usage?.prompt_tokens,
      outputTokens: data.usage?.completion_tokens,
    })
    const raw = data.choices?.[0]?.message?.content?.trim() ?? ''
```

- [ ] **Passo 4: Atualizar o call site**

Por volta da linha 244:

```ts
      const result = await classifyIntent(history, businessContext)
```

Trocar por:

```ts
      const result = await classifyIntent(history, businessContext, sbService, profile.org_id)
```

- [ ] **Passo 5: `deno check` (mesmo comando/config do CI)**

Run (a partir da raiz do repo): `deno check --config supabase/functions/deno.json supabase/functions/classify-lead-responses/index.ts`
Expected: sem erros novos.

- [ ] **Passo 6: Commit**

```bash
git add supabase/functions/classify-lead-responses/index.ts
git commit -m "feat(ai-cost): instrumenta classify-lead-responses p/ logar tokens/custo"
```

---

## Task 6: Instrumentar `trigger-processor` (nó `ai_qualify_lead`) (subagente)

Este ponto já tem `supabase`/`lead.org_id` diretamente em escopo — não precisa mudar assinatura de função nenhuma.

**Files:**
- Modify: `supabase/functions/trigger-processor/index.ts`

- [ ] **Passo 1: Adicionar o import**

Linha 8 hoje:

```ts
import { logError } from '../_shared/log-error.ts'
```

Trocar por:

```ts
import { logError } from '../_shared/log-error.ts'
import { logAiUsage } from '../_shared/log-ai-usage.ts'
```

- [ ] **Passo 2: Logar o uso logo após a resposta da OpenAI**

O trecho hoje (por volta da linha 1583-1587) é:

```ts
  try {
    if (!res?.ok) return

    const data = await res.json()
    const raw = data.choices?.[0]?.message?.content?.trim() ?? ''
```

Trocar por:

```ts
  try {
    if (!res?.ok) return

    const data = await res.json()
    await logAiUsage(supabase, {
      orgId: lead.org_id,
      usageSite: 'trigger_processor_ai_qualify',
      provider: 'openai',
      model: 'gpt-4o',
      inputTokens: data.usage?.prompt_tokens,
      outputTokens: data.usage?.completion_tokens,
    })
    const raw = data.choices?.[0]?.message?.content?.trim() ?? ''
```

- [ ] **Passo 3: `deno check` (mesmo comando/config do CI)**

Run (a partir da raiz do repo): `deno check --config supabase/functions/deno.json supabase/functions/trigger-processor/index.ts`
Expected: sem erros novos além do baseline conhecido (cascata de `.rpc()` sem tipos gerados, já documentada como não-regressão).

- [ ] **Passo 4: Commit**

```bash
git add supabase/functions/trigger-processor/index.ts
git commit -m "feat(ai-cost): instrumenta trigger-processor (ai_qualify_lead) p/ logar tokens/custo"
```

---

## Task 7: Instrumentar `generate-blog-post` (Responses API — campos diferentes) (subagente)

**Atenção:** esta função usa a Responses API (`/v1/responses`), não Chat Completions — os campos de `usage` são `input_tokens`/`output_tokens`, **não** `prompt_tokens`/`completion_tokens`. Também não tem `org_id`/`profile` (ferramenta interna pro blog público) — `orgId` vai como `null`, o que a coluna já suporta.

**Files:**
- Modify: `supabase/functions/generate-blog-post/index.ts`

- [ ] **Passo 1: Adicionar o import**

Linha 1 hoje:

```ts
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
```

Trocar por:

```ts
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { logAiUsage } from '../_shared/log-ai-usage.ts'
```

- [ ] **Passo 2: Logar o uso logo após a resposta da OpenAI**

O trecho hoje (linha 91) é:

```ts
    const aiResult = await res.json()

    // Responses API retorna output[] com itens de tipo 'message' e 'web_search_call'
```

Trocar por:

```ts
    const aiResult = await res.json()
    await logAiUsage(supabase, {
      orgId: null,
      usageSite: 'generate_blog_post',
      provider: 'openai',
      model: 'gpt-4o',
      inputTokens: aiResult.usage?.input_tokens,
      outputTokens: aiResult.usage?.output_tokens,
    })

    // Responses API retorna output[] com itens de tipo 'message' e 'web_search_call'
```

- [ ] **Passo 3: `deno check` (mesmo comando/config do CI)**

Run (a partir da raiz do repo): `deno check --config supabase/functions/deno.json supabase/functions/generate-blog-post/index.ts`
Expected: sem erros novos.

- [ ] **Passo 4: Commit**

```bash
git add supabase/functions/generate-blog-post/index.ts
git commit -m "feat(ai-cost): instrumenta generate-blog-post (Responses API) p/ logar tokens/custo"
```

---

## Task 8: Instrumentar `generate-message` (só o branch OpenAI) (subagente)

**Não tocar no branch Claude** (linha ~198-219, `claude-haiku-4-5-20251001`) — é código morto na prática (frontend nunca envia `model: 'claude'`), fora de escopo por decisão do usuário.

**Files:**
- Modify: `supabase/functions/generate-message/index.ts`

- [ ] **Passo 1: Adicionar o import**

Linha 4 hoje:

```ts
import { logError } from '../_shared/log-error.ts'
```

Trocar por:

```ts
import { logError } from '../_shared/log-error.ts'
import { logAiUsage } from '../_shared/log-ai-usage.ts'
```

- [ ] **Passo 2: Ampliar o tipo do resultado e logar o uso — só no branch `if (model === 'openai')`**

O trecho hoje (linhas 192-196) é:

```ts
      if (!res.ok) throw new Error(`OpenAI API error: ${await res.text()}`)
      const result = await res.json() as {
        choices: { message: { content: string } }[]
      }
      text = result.choices?.[0]?.message?.content ?? ''
```

Trocar por:

```ts
      if (!res.ok) throw new Error(`OpenAI API error: ${await res.text()}`)
      const result = await res.json() as {
        choices: { message: { content: string } }[]
        usage?: { prompt_tokens?: number; completion_tokens?: number }
      }
      await logAiUsage(adminClient, {
        orgId: profile!.org_id,
        usageSite: 'generate_message',
        provider: 'openai',
        model: 'gpt-4.1-mini',
        inputTokens: result.usage?.prompt_tokens,
        outputTokens: result.usage?.completion_tokens,
      })
      text = result.choices?.[0]?.message?.content ?? ''
```

- [ ] **Passo 3: `deno check` (mesmo comando/config do CI)**

Run (a partir da raiz do repo): `deno check --config supabase/functions/deno.json supabase/functions/generate-message/index.ts`
Expected: sem erros novos.

- [ ] **Passo 4: Commit**

```bash
git add supabase/functions/generate-message/index.ts
git commit -m "feat(ai-cost): instrumenta generate-message (branch OpenAI) p/ logar tokens/custo"
```

---

## Task 9: Embedding do cache de Places — `_shared/embeddings.ts` + `collect-leads` (subagente)

`embedTexts` hoje descarta o `usage` da resposta de embeddings — é usado em 4 lugares: 2 em `collect-leads` (chave PRÓPRIA, dentro do escopo) e 2 em `flow-processor/ai-agent-handler.ts` / `knowledge-base-ingest/index.ts` (credencial da própria org via Vault, fora do escopo). Muda o retorno de `embedTexts` pra incluir `promptTokens` opcional — os 2 pontos fora de escopo só precisam do ajuste mecânico de desestruturação, sem chamar `logAiUsage`.

**Files:**
- Modify: `supabase/functions/_shared/embeddings.ts`
- Modify: `supabase/functions/collect-leads/index.ts`
- Modify: `supabase/functions/flow-processor/ai-agent-handler.ts`
- Modify: `supabase/functions/knowledge-base-ingest/index.ts`

- [ ] **Passo 1: Mudar o retorno de `embedTexts` em `_shared/embeddings.ts`**

O arquivo hoje (linhas 26-60) é:

```ts
async function embedOpenAiCompatible(baseUrl: string, apiKey: string, model: string, input: string[]): Promise<number[][]> {
  const res = await fetch(`${baseUrl}/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ input, model }),
  })
  if (!res.ok) {
    const errBody = await res.text().catch(() => '')
    throw new Error(`Embeddings error ${res.status}: ${errBody.slice(0, 300)}`)
  }
  const data = await res.json() as { data: Array<{ embedding: number[]; index: number }> }
  return data.data.sort((a, b) => a.index - b.index).map((d) => d.embedding)
}

async function embedGemini(apiKey: string, input: string[]): Promise<number[][]> {
  const res = await fetch(GEMINI_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      requests: input.map((text) => ({ model: GEMINI_MODEL, content: { parts: [{ text }] } })),
    }),
  })
  if (!res.ok) {
    const errBody = await res.text().catch(() => '')
    throw new Error(`Gemini embeddings error ${res.status}: ${errBody.slice(0, 300)}`)
  }
  const data = await res.json() as { embeddings: Array<{ values: number[] }> }
  return data.embeddings.map((e) => e.values)
}

export async function embedTexts(provider: EmbeddingProvider, apiKey: string, input: string[]): Promise<number[][]> {
  if (provider === 'gemini') return embedGemini(apiKey, input)
  const config = OPENAI_COMPATIBLE[provider]
  return embedOpenAiCompatible(config.baseUrl, apiKey, config.model, input)
}
```

Trocar por:

```ts
export interface EmbedResult {
  embeddings: number[][]
  promptTokens?: number
}

async function embedOpenAiCompatible(baseUrl: string, apiKey: string, model: string, input: string[]): Promise<EmbedResult> {
  const res = await fetch(`${baseUrl}/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ input, model }),
  })
  if (!res.ok) {
    const errBody = await res.text().catch(() => '')
    throw new Error(`Embeddings error ${res.status}: ${errBody.slice(0, 300)}`)
  }
  const data = await res.json() as {
    data: Array<{ embedding: number[]; index: number }>
    usage?: { prompt_tokens?: number }
  }
  return {
    embeddings: data.data.sort((a, b) => a.index - b.index).map((d) => d.embedding),
    promptTokens: data.usage?.prompt_tokens,
  }
}

async function embedGemini(apiKey: string, input: string[]): Promise<EmbedResult> {
  const res = await fetch(GEMINI_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      requests: input.map((text) => ({ model: GEMINI_MODEL, content: { parts: [{ text }] } })),
    }),
  })
  if (!res.ok) {
    const errBody = await res.text().catch(() => '')
    throw new Error(`Gemini embeddings error ${res.status}: ${errBody.slice(0, 300)}`)
  }
  const data = await res.json() as { embeddings: Array<{ values: number[] }> }
  return { embeddings: data.embeddings.map((e) => e.values) }
}

export async function embedTexts(provider: EmbeddingProvider, apiKey: string, input: string[]): Promise<EmbedResult> {
  if (provider === 'gemini') return embedGemini(apiKey, input)
  const config = OPENAI_COMPATIBLE[provider]
  return embedOpenAiCompatible(config.baseUrl, apiKey, config.model, input)
}
```

- [ ] **Passo 2: Atualizar os 2 call sites fora de escopo (ajuste mecânico, sem `logAiUsage`)**

Em `supabase/functions/flow-processor/ai-agent-handler.ts`, linha 1095 hoje:

```ts
    const [embedding] = await embedTexts(credential.provider as EmbeddingProvider, apiKey as string, [query])
```

Trocar por:

```ts
    const { embeddings: [embedding] } = await embedTexts(credential.provider as EmbeddingProvider, apiKey as string, [query])
```

Em `supabase/functions/knowledge-base-ingest/index.ts`, linha 201 hoje:

```ts
      embeddings = await embedTexts(provider, apiKey as string, chunks)
```

Trocar por:

```ts
      ;({ embeddings } = await embedTexts(provider, apiKey as string, chunks))
```

- [ ] **Passo 3: Instrumentar os 2 call sites de `collect-leads` (dentro de escopo)**

Adicionar o import — linha 4 hoje:

```ts
import { logError } from '../_shared/log-error.ts'
import { embedTexts } from '../_shared/embeddings.ts'
```

Trocar por:

```ts
import { logError } from '../_shared/log-error.ts'
import { logAiUsage } from '../_shared/log-ai-usage.ts'
import { embedTexts } from '../_shared/embeddings.ts'
```

Primeiro call site — trecho hoje (linhas 418-421):

```ts
  if (OPENAI_API_KEY) {
    try {
      const [embedding] = await embedTexts('openai', OPENAI_API_KEY, [queryText])
      queryEmbedding = embedding
```

Trocar por:

```ts
  if (OPENAI_API_KEY) {
    try {
      const { embeddings: [embedding], promptTokens } = await embedTexts('openai', OPENAI_API_KEY, [queryText])
      await logAiUsage(svcClient, {
        orgId,
        usageSite: 'places_cache_embedding',
        provider: 'openai',
        model: 'text-embedding-3-small',
        inputTokens: promptTokens,
      })
      queryEmbedding = embedding
```

Segundo call site — trecho hoje (linhas 469-476):

```ts
    if (embeddingVector === null && OPENAI_API_KEY) {
      // Só recalcula se o estágio 3 não chegou a rodar (OPENAI_API_KEY ausente
      // naquele momento — impossível já que é a mesma constante — ou a própria
      // chamada de embedding lá falhou/lançou antes de atribuir). Evita pagar
      // a mesma chamada de embedding duas vezes por busca.
      try {
        const [emb] = await embedTexts('openai', OPENAI_API_KEY, [queryText])
        embeddingVector = emb
      } catch (e) {
```

Trocar por:

```ts
    if (embeddingVector === null && OPENAI_API_KEY) {
      // Só recalcula se o estágio 3 não chegou a rodar (OPENAI_API_KEY ausente
      // naquele momento — impossível já que é a mesma constante — ou a própria
      // chamada de embedding lá falhou/lançou antes de atribuir). Evita pagar
      // a mesma chamada de embedding duas vezes por busca.
      try {
        const { embeddings: [emb], promptTokens } = await embedTexts('openai', OPENAI_API_KEY, [queryText])
        await logAiUsage(svcClient, {
          orgId,
          usageSite: 'places_cache_embedding',
          provider: 'openai',
          model: 'text-embedding-3-small',
          inputTokens: promptTokens,
        })
        embeddingVector = emb
      } catch (e) {
```

- [ ] **Passo 4: `deno check` nos 4 arquivos tocados (mesmo comando/config do CI)**

Run (a partir da raiz do repo):
```bash
deno check --config supabase/functions/deno.json supabase/functions/_shared/embeddings.ts
deno check --config supabase/functions/deno.json supabase/functions/collect-leads/index.ts
deno check --config supabase/functions/deno.json supabase/functions/flow-processor/ai-agent-handler.ts
deno check --config supabase/functions/deno.json supabase/functions/knowledge-base-ingest/index.ts
```
Expected: sem erros novos em nenhum dos 4.

- [ ] **Passo 5: Rodar a suíte de testes Deno completa (comando exato do CI)**

Run (a partir da raiz do repo): `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions`
Expected: nenhum teste existente quebrou por causa da mudança de assinatura de `embedTexts`.

- [ ] **Passo 6: Commit**

```bash
git add supabase/functions/_shared/embeddings.ts supabase/functions/collect-leads/index.ts supabase/functions/flow-processor/ai-agent-handler.ts supabase/functions/knowledge-base-ingest/index.ts
git commit -m "feat(ai-cost): embedTexts retorna promptTokens, instrumenta embedding do cache de Places"
```

---

## Task 10: Instrumentar `whatsapp-webhook` (Whisper — muda `response_format`) (subagente)

**Único ponto que muda comportamento, não só leitura**: precisa pedir `response_format: 'verbose_json'` pra API devolver a duração do áudio. Sem isso não dá pra calcular custo nenhum desse ponto.

**Files:**
- Modify: `supabase/functions/whatsapp-webhook/index.ts`

- [ ] **Passo 1: Adicionar o import**

Linha 3 hoje:

```ts
import { logError } from '../_shared/log-error.ts'
```

Trocar por:

```ts
import { logError } from '../_shared/log-error.ts'
import { logAiUsage } from '../_shared/log-ai-usage.ts'
```

- [ ] **Passo 2: Pedir `verbose_json` no form do Whisper**

O trecho hoje (linhas 972-975) é:

```ts
    const form = new FormData()
    form.append('file', audioBlob, `audio.${ext}`)
    form.append('model', 'whisper-1')
    form.append('language', 'pt') // português — melhora acurácia e reduz custo de inferência
```

Trocar por:

```ts
    const form = new FormData()
    form.append('file', audioBlob, `audio.${ext}`)
    form.append('model', 'whisper-1')
    form.append('language', 'pt') // português — melhora acurácia e reduz custo de inferência
    // verbose_json traz o campo `duration` (segundos) sem custo/latência
    // extra — necessário pra calcular o gasto real do Whisper, que cobra
    // por minuto de áudio, não por token. Ver ai-pricing.ts.
    form.append('response_format', 'verbose_json')
```

- [ ] **Passo 3: Ler `duration` e logar o uso**

O trecho hoje (linhas 990-993) é:

```ts
    const whisperJson = await whisperRes.json() as { text?: string }
    const transcript = whisperJson.text?.trim() ?? ''
    console.log(`[transcribe] áudio transcrito (${transcript.length} chars): "${transcript.slice(0, 80)}"`)
    return transcript || null
```

Trocar por:

```ts
    const whisperJson = await whisperRes.json() as { text?: string; duration?: number }
    const transcript = whisperJson.text?.trim() ?? ''
    // Duração vem em segundos (float) — custo é proporcional ao segundo,
    // nunca arredondado pra minuto cheio (a maioria dos áudios reais dura
    // segundos, não minutos — arredondar pra cima infla o custo real).
    await logAiUsage(sb, {
      orgId,
      usageSite: 'whatsapp_audio_transcription',
      provider: 'openai',
      model: 'whisper-1',
      audioSeconds: whisperJson.duration,
    })
    console.log(`[transcribe] áudio transcrito (${transcript.length} chars): "${transcript.slice(0, 80)}"`)
    return transcript || null
```

- [ ] **Passo 4: `deno check` (mesmo comando/config do CI)**

Run (a partir da raiz do repo): `deno check --config supabase/functions/deno.json supabase/functions/whatsapp-webhook/index.ts`
Expected: sem erros novos.

- [ ] **Passo 5: Commit**

```bash
git add supabase/functions/whatsapp-webhook/index.ts
git commit -m "feat(ai-cost): whisper pede verbose_json e loga duracao/custo real do audio"
```

---

## Task 11: Painel `AiUsagePanel.tsx` + integração em `AdminSystem.tsx` (subagente)

Depende da Task 1 (migration/RPC já em produção) pra poder testar a chamada real do RPC — se a Task 1 ainda não tiver sido aplicada em produção quando esta tarefa rodar, o subagente pode implementar contra o contrato da spec e validar via `pnpm build`/tipos, deixando a verificação ao vivo pra Task 12.

**Files:**
- Create: `src/features/admin/components/AiUsagePanel.tsx`
- Modify: `src/features/admin/AdminSystem.tsx`

- [ ] **Passo 1: Implementar `AiUsagePanel.tsx`**

Mesmo esqueleto de `src/features/admin/components/PlacesApiUsagePanel.tsx` (poll 15s — mais recente que os 30s do painel de Places — + canal Realtime escutando `INSERT` em `ai_usage_log`):

```tsx
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { CircleNotch, Warning } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'

interface PerSiteRow {
  usage_site: string
  calls: number
  cost_usd: number
}
interface PerOrgRow {
  org_id: string
  org_name: string
  calls: number
  cost_usd: number
}
interface DailyTrendRow {
  date: string
  cost_usd: number
}
interface AiUsage {
  total_cost_usd: number
  total_calls: number
  calls_unknown_price: number
  per_site: PerSiteRow[] | null
  per_org: PerOrgRow[] | null
  daily_trend: DailyTrendRow[] | null
}

const REFETCH_INTERVAL_MS = 15_000
const USD_TO_BRL = 5.75 // ver Acessos/Custos/Custos - DizPARA — mesma constante do painel de Places

// Rótulo amigável por usage_site — mantém a string crua como fallback pra
// nunca esconder um usage_site novo que ainda não ganhou rótulo aqui.
const USAGE_SITE_LABELS: Record<string, string> = {
  qualify_leads_manual: 'Qualificação manual de leads',
  classify_lead_responses: 'Classificação de resposta de lead',
  trigger_processor_ai_qualify: 'Qualificação automática (gatilho)',
  generate_blog_post: 'Geração de post de blog',
  generate_message: 'Geração de mensagem',
  places_cache_embedding: 'Cache semântico de busca (embedding)',
  whatsapp_audio_transcription: 'Transcrição de áudio (WhatsApp)',
}

function formatBRL(usd: number): string {
  return (usd * USD_TO_BRL).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

function formatUsdSmall(usd: number): string {
  return usd.toLocaleString('pt-BR', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6 })
}

function DailyCostChart({ trend }: { trend: DailyTrendRow[] }) {
  const maxDailyCost = Math.max(0.0001, ...trend.map(d => d.cost_usd))
  const firstDate = trend[0]?.date
  const lastDate = trend[trend.length - 1]?.date
  const formatShortDate = (isoDate: string) =>
    new Date(`${isoDate}T00:00:00`).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })

  return (
    <div className="bg-card border rounded-2xl p-3">
      <p className="text-xs text-muted-foreground mb-2">Custo diário (últimos 30 dias)</p>
      <div className="flex items-end gap-1 h-24">
        {trend.map(d => (
          <div
            key={d.date}
            className="flex-1 max-w-[16px] mx-auto flex flex-col justify-end"
            title={`${formatShortDate(d.date)}: ${formatUsdSmall(d.cost_usd)}`}
          >
            <div
              className="bg-fuchsia-600 dark:bg-fuchsia-500 rounded-t-sm"
              style={{ height: `${(d.cost_usd / maxDailyCost) * 100}%` }}
            />
          </div>
        ))}
      </div>
      {firstDate && lastDate && (
        <div className="flex items-center justify-between text-[11px] text-muted-foreground/70 mt-1">
          <span>{formatShortDate(firstDate)}</span>
          <span>{formatShortDate(lastDate)}</span>
        </div>
      )}
    </div>
  )
}

export function AiUsagePanel() {
  const queryClient = useQueryClient()

  const { data, isLoading, isError } = useQuery<AiUsage>({
    queryKey: ['admin-ai-usage'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_ai_usage' as never, { p_days: 30 } as never)
      if (error) throw error
      const row = Array.isArray(data) ? data[0] : data
      return row as AiUsage
    },
    refetchInterval: REFETCH_INTERVAL_MS,
  })

  useEffect(() => {
    const channel = supabase
      .channel('admin-ai-usage')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'ai_usage_log' }, () => {
        queryClient.invalidateQueries({ queryKey: ['admin-ai-usage'] })
      })
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [queryClient])

  if (isLoading) {
    return (
      <div className="py-10 flex justify-center">
        <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
      </div>
    )
  }

  if (isError || !data) {
    return (
      <div className="py-8 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
        <Warning size={20} className="text-amber-500" />
        Não foi possível carregar o custo de IA.
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Custo estimado (30d)</p>
          <p className="text-xl font-bold tabular-nums">{formatBRL(data.total_cost_usd)}</p>
          <p className="text-[11px] text-muted-foreground">{formatUsdSmall(data.total_cost_usd)}</p>
        </div>
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Chamadas (30d)</p>
          <p className="text-xl font-bold tabular-nums">{data.total_calls}</p>
        </div>
        {data.calls_unknown_price > 0 && (
          <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 rounded-2xl p-3">
            <p className="text-xs text-amber-700 dark:text-amber-400 flex items-center gap-1">
              <Warning size={12} /> {data.calls_unknown_price} sem preço mapeado
            </p>
            <p className="text-[11px] text-amber-700/80 dark:text-amber-400/80">Custo pode estar subestimado</p>
          </div>
        )}
      </div>

      {data.daily_trend && data.daily_trend.length > 0 && (
        <DailyCostChart trend={data.daily_trend} />
      )}

      {data.per_site && data.per_site.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-muted-foreground border-b">
                <th className="py-1.5 pr-2">Ponto de uso</th>
                <th className="py-1.5 pr-2 text-right">Chamadas</th>
                <th className="py-1.5 text-right">Custo</th>
              </tr>
            </thead>
            <tbody>
              {data.per_site.map(s => (
                <tr key={s.usage_site} className="border-b border-border/50">
                  <td className="py-1.5 pr-2">{USAGE_SITE_LABELS[s.usage_site] ?? s.usage_site}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums">{s.calls}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatBRL(s.cost_usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data.per_org && data.per_org.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-muted-foreground border-b">
                <th className="py-1.5 pr-2">Organização</th>
                <th className="py-1.5 pr-2 text-right">Chamadas</th>
                <th className="py-1.5 text-right">Custo</th>
              </tr>
            </thead>
            <tbody>
              {data.per_org.map(o => (
                <tr key={o.org_id} className="border-b border-border/50">
                  <td className="py-1.5 pr-2 truncate max-w-[160px]">{o.org_name}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums">{o.calls}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatBRL(o.cost_usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
```

- [ ] **Passo 2: Integrar em `AdminSystem.tsx`**

O import de `CampaignPipelineHealthPanel` hoje (linha 9) é:

```tsx
import { CampaignPipelineHealthPanel } from '@/features/admin/components/CampaignPipelineHealthPanel'
```

Trocar por:

```tsx
import { CampaignPipelineHealthPanel } from '@/features/admin/components/CampaignPipelineHealthPanel'
import { AiUsagePanel } from '@/features/admin/components/AiUsagePanel'
```

Confirmar que `CurrencyDollar` está disponível no import de ícones já existente de `@phosphor-icons/react` no topo do arquivo (mesma linha que já importa `PaperPlaneTilt`, `MagnifyingGlass` etc.) — adicionar `CurrencyDollar` a esse import.

A seção "Pipeline de Campanhas" hoje (linhas 196-198) é:

```tsx
      <SectionCard icon={<PaperPlaneTilt size={16} className="text-indigo-500" />} title="Pipeline de Campanhas">
        <CampaignPipelineHealthPanel />
      </SectionCard>
```

Trocar por:

```tsx
      <SectionCard icon={<PaperPlaneTilt size={16} className="text-indigo-500" />} title="Pipeline de Campanhas">
        <CampaignPipelineHealthPanel />
      </SectionCard>

      <SectionCard icon={<CurrencyDollar size={16} className="text-fuchsia-500" />} title="Custo de IA">
        <AiUsagePanel />
      </SectionCard>
```

- [ ] **Passo 3: `pnpm build`**

Run: `pnpm build`
Expected: build limpo, sem erros de tipo novos (o `as never` no `.rpc()` é o mesmo padrão já usado em `PlacesApiUsagePanel.tsx`/`CampaignPipelineHealthPanel.tsx` pra contornar a ausência de tipos gerados do Supabase — não é uma gambiarra nova).

- [ ] **Passo 4: Commit**

```bash
git add src/features/admin/components/AiUsagePanel.tsx src/features/admin/AdminSystem.tsx
git commit -m "feat(admin): painel de custo de IA em /admin/sistema"
```

---

## Task 12: Deploy e verificação ao vivo (CONTROLLER — sem subagente)

Mesmo processo de sempre: SSH pros arquivos de Edge Function, restart do container `functions`, deploy de frontend via webhook do Easypanel, depois verificação ao vivo ponta a ponta.

- [ ] **Passo 1: Deploy das 7 Edge Functions tocadas**

Via `ssh_exec.py --put` (ou equivalente já usado nesta sessão), com backup `.bak_<timestamp>` antes de sobrescrever cada uma, pros arquivos:
- `supabase/functions/qualify-leads-manual/index.ts`
- `supabase/functions/classify-lead-responses/index.ts`
- `supabase/functions/trigger-processor/index.ts`
- `supabase/functions/generate-blog-post/index.ts`
- `supabase/functions/generate-message/index.ts`
- `supabase/functions/collect-leads/index.ts`
- `supabase/functions/whatsapp-webhook/index.ts`
- `supabase/functions/flow-processor/ai-agent-handler.ts`
- `supabase/functions/knowledge-base-ingest/index.ts`

E os 3 módulos `_shared/` novos/modificados:
- `supabase/functions/_shared/ai-pricing.ts`
- `supabase/functions/_shared/log-ai-usage.ts`
- `supabase/functions/_shared/embeddings.ts`

- [ ] **Passo 2: Restart do container `functions`**

```bash
docker compose -f <compose_path> restart functions
```

Confirmar boot-health-check limpo (401/403/400 esperados, nunca 500).

- [ ] **Passo 3: Confirmar que a migration 464 já está aplicada**

Se a Task 1 rodou antes das outras (ordem recomendada do plano), já está. Confirmar de novo com:

```sql
select count(*) from information_schema.tables where table_name = 'ai_usage_log';
```

- [ ] **Passo 4: Rodar a suíte de regressão completa (comando exato do CI)**

Run (a partir da raiz do repo): `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions`
Expected: mesma contagem de testes passando de antes + os novos de `ai-pricing.test.ts`/`log-ai-usage.test.ts`, 0 falhas.

- [ ] **Passo 5: Push pro GitHub**

```bash
git push
```

- [ ] **Passo 6: Deploy do frontend via Easypanel**

Disparar o webhook (`Acessos/Easypanel.md`), aguardar o build, confirmar o hash do bundle mudando em `https://dizpara.com/`.

- [ ] **Passo 7: Verificação ao vivo — disparar uma chamada real por ponto que for prático de testar sem esperar tráfego orgânico**

No mínimo:
- Disparar uma "Qualificação manual de leads" real em `/pipeline` numa conta de teste.
- Gerar uma mensagem real com IA (`generate_message`, branch OpenAI).

Depois, confirmar via SQL (SSH) que apareceu uma linha nova em `ai_usage_log` pra cada uma, com `cost_usd > 0` e `cost_known = true`:

```sql
select usage_site, model, input_tokens, output_tokens, cost_usd, cost_known, created_at
from ai_usage_log
order by created_at desc
limit 10;
```

- [ ] **Passo 8: Verificar o painel `/admin/sistema` ao vivo**

Login como superadmin, abrir `/admin/sistema`, confirmar que a seção "Custo de IA" aparece com os números refletindo as chamadas do Passo 7 (via poll de 15s ou Realtime).

- [ ] **Passo 9: Confirmar `git status` limpo**

```bash
git status
```
Expected: working tree limpo, nada pendente de commit ou push.
