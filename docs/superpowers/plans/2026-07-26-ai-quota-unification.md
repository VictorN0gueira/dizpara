# Unificação da Cota de IA — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fechar os 2 vazamentos de custo de IA sem cota (`generate-message` e transcrição Whisper em `whatsapp-webhook`) unificando-os na mesma cota semanal de IA já usada por qualificação/classificação, com pesos fracionários, e corrigindo a notificação de 80%/100% que hoje só funciona em 1 de 3 chamadores existentes.

**Architecture:** `increment_ai_quota` (Postgres RPC) ganha um parâmetro `p_weight` opcional (default 1, compatível com todas as chamadas existentes). Um novo helper compartilhado `_shared/aiQuota.ts` encapsula a chamada da RPC + as notificações de 80%/100% (hoje duplicadas/ausentes por chamador) — os 3 consumidores existentes (`trigger-processor`, `qualify-leads-manual`, `classify-lead-responses`) e os 2 novos (`generate-message`, `whatsapp-webhook`) passam a usar exclusivamente esse helper, nunca a RPC direto.

**Tech Stack:** Postgres/PL-pgSQL (self-hosted Supabase), Deno Edge Functions (TypeScript). Deploy manual via SSH/SFTP (sem CLI conectado neste projeto — ver `Acessos/Servidor VPS.md`).

**Spec:** `docs/superpowers/specs/2026-07-26-ai-quota-unification-design.md`

---

### Task 1: Migration 306 — cota fracionária + correção de `get_my_ai_quota`

**Files:**
- Create: `supabase/migrations/306_ai_quota_weighted.sql`

- [ ] **Step 1: Escrever a migration completa**

```sql
-- supabase/migrations/306_ai_quota_weighted.sql
-- Fase 7.3 (unificação de cota de IA): permite que increment_ai_quota
-- receba um peso fracionário, pra generate-message e a transcrição Whisper
-- consumirem menos que 1 unidade cheia (chamadas mais baratas que uma
-- qualificação). Chamadores existentes (sem o novo parâmetro) continuam
-- incrementando exatamente 1 — comportamento idêntico ao de hoje.
--
-- IMPORTANTE: increment_ai_quota(uuid) e increment_ai_quota(uuid, numeric)
-- são funções DISTINTAS pra Postgres (overload por assinatura). Por isso
-- fazemos DROP explícito da versão de 1 argumento antes de criar a nova —
-- senão as duas ficam coexistindo e chamadas antigas continuariam batendo
-- na versão sem peso, nunca notificando 80%/100% pros novos consumidores.

DROP FUNCTION IF EXISTS public.increment_ai_quota(uuid);

ALTER TABLE public.ai_weekly_quota
  ALTER COLUMN count TYPE NUMERIC(10,2),
  ALTER COLUMN count SET DEFAULT 0;

CREATE OR REPLACE FUNCTION public.increment_ai_quota(p_org_id UUID, p_weight NUMERIC DEFAULT 1)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan        TEXT;
  v_limit       INT;
  v_extras      INT;
  v_count       NUMERIC(10,2);
  v_week_start  DATE;
  v_was_80      BOOLEAN;
  v_was_100     BOOLEAN;
  v_cross_80    BOOLEAN := false;
  v_cross_100   BOOLEAN := false;
  v_from_extras BOOLEAN := false;
BEGIN
  v_week_start := date_trunc('week', CURRENT_DATE)::DATE;

  -- Lock pessimista: serializa contra add_extra_ai_qualifications e deduct simultâneos
  SELECT plan, extra_ai_qualifications
    INTO v_plan, v_extras
  FROM public.organizations
  WHERE id = p_org_id
  FOR UPDATE;

  IF v_plan IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'org_not_found', 'count', 0, 'limit', 0);
  END IF;

  v_limit := ai_quota_limit_for_plan(v_plan);

  IF v_limit = 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'plan_not_allowed', 'count', 0, 'limit', 0, 'plan', v_plan);
  END IF;

  SELECT COALESCE(count, 0), COALESCE(notified_80, false), COALESCE(notified_100, false)
    INTO v_count, v_was_80, v_was_100
  FROM public.ai_weekly_quota
  WHERE org_id = p_org_id AND week_start = v_week_start;

  v_count   := COALESCE(v_count,  0);
  v_was_80  := COALESCE(v_was_80,  false);
  v_was_100 := COALESCE(v_was_100, false);

  -- v_count é o estado ANTES de incrementar
  IF v_count < v_limit THEN
    INSERT INTO public.ai_weekly_quota (org_id, week_start, count, notified_80, notified_100)
      VALUES (p_org_id, v_week_start, p_weight, false, false)
      ON CONFLICT (org_id, week_start) DO UPDATE
        SET count = ai_weekly_quota.count + p_weight
      RETURNING count, notified_80, notified_100
        INTO v_count, v_was_80, v_was_100;

    IF v_count >= FLOOR(v_limit * 0.8)::INT AND NOT v_was_80 THEN
      UPDATE public.ai_weekly_quota SET notified_80 = true
        WHERE org_id = p_org_id AND week_start = v_week_start;
      v_cross_80 := true;
    END IF;

    IF v_count >= v_limit AND NOT v_was_100 THEN
      UPDATE public.ai_weekly_quota SET notified_100 = true
        WHERE org_id = p_org_id AND week_start = v_week_start;
      v_cross_100 := true;
    END IF;

  ELSIF v_extras > 0 THEN
    UPDATE public.organizations
       SET extra_ai_qualifications = extra_ai_qualifications - 1
     WHERE id = p_org_id;
    v_extras      := v_extras - 1;
    v_from_extras := true;

  ELSE
    IF NOT v_was_100 THEN
      UPDATE public.ai_weekly_quota SET notified_100 = true
        WHERE org_id = p_org_id AND week_start = v_week_start;
      v_cross_100 := true;
    END IF;

    RETURN jsonb_build_object(
      'ok',          false,
      'reason',      'quota_exceeded',
      'count',       v_count,
      'limit',       v_limit,
      'plan',        v_plan,
      'week_start',  v_week_start::TEXT,
      'notify_100',  v_cross_100,
      'from_extras', false,
      'extra_remaining', v_extras
    );
  END IF;

  RETURN jsonb_build_object(
    'ok',              true,
    'count',           v_count,
    'limit',           v_limit,
    'plan',            v_plan,
    'week_start',      v_week_start::TEXT,
    'notify_80',       v_cross_80,
    'notify_100',      v_cross_100,
    'from_extras',     v_from_extras,
    'extra_remaining', v_extras
  );
END;
$$;

REVOKE ALL ON FUNCTION public.increment_ai_quota(UUID, NUMERIC) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.increment_ai_quota(UUID, NUMERIC) TO service_role;

-- get_my_ai_quota (RPC de leitura pro frontend) — v_count passa a ser
-- NUMERIC internamente, mas o campo 'count' retornado continua um inteiro
-- arredondado, pra não mudar a exibição em /billing e no Header.
CREATE OR REPLACE FUNCTION public.get_my_ai_quota()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id     UUID;
  v_plan       TEXT;
  v_extras     INT;
  v_limit      INT;
  v_count      NUMERIC(10,2);
  v_week_start DATE;
  v_week_end   DATE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Não autenticado';
  END IF;

  SELECT org_id INTO v_org_id FROM profiles WHERE id = auth.uid();
  IF v_org_id IS NULL THEN RAISE EXCEPTION 'Perfil não encontrado'; END IF;

  SELECT plan, extra_ai_qualifications
    INTO v_plan, v_extras
  FROM public.organizations WHERE id = v_org_id;

  v_limit      := ai_quota_limit_for_plan(COALESCE(v_plan, 'inicial'));
  v_week_start := date_trunc('week', CURRENT_DATE)::DATE;
  v_week_end   := v_week_start + 6;

  SELECT COALESCE(count, 0) INTO v_count
    FROM public.ai_weekly_quota
   WHERE org_id = v_org_id AND week_start = v_week_start;

  RETURN jsonb_build_object(
    'count',                   ROUND(COALESCE(v_count, 0))::INT,
    'limit',                   v_limit,
    'plan',                    COALESCE(v_plan, 'inicial'),
    'pct',                     CASE WHEN v_limit > 0
                                 THEN LEAST(ROUND((COALESCE(v_count, 0)::NUMERIC / v_limit) * 100), 100)
                                 ELSE 0
                               END,
    'week_start',              v_week_start::TEXT,
    'week_end',                v_week_end::TEXT,
    'resets_in',               (v_week_start + 7 - CURRENT_DATE),
    'extra_ai_qualifications', COALESCE(v_extras, 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_ai_quota() FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_my_ai_quota() TO authenticated;
```

- [ ] **Step 2: Deploy via SSH (psql direto — sem CLI conectado neste projeto)**

Seguir o runbook de `Acessos/Servidor VPS.md`: SFTP do arquivo pro `/root/` do servidor, depois:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres < /root/306_ai_quota_weighted.sql
```

Esperado: `DROP FUNCTION`, `ALTER TABLE`, `CREATE FUNCTION` (increment_ai_quota), `REVOKE`, `GRANT`, `CREATE FUNCTION` (get_my_ai_quota), `REVOKE`, `GRANT` — sem erro.

- [ ] **Step 3: Verificar via psql que o peso fracionário funciona**

Rodar (substituir `<ORG_ID_DE_TESTE>` por uma org real de teste, nunca uma org de cliente real):

```sql
BEGIN;
SELECT increment_ai_quota('<ORG_ID_DE_TESTE>'::uuid, 1);    -- deve retornar count=1 (ou +1 sobre o que já tinha)
SELECT increment_ai_quota('<ORG_ID_DE_TESTE>'::uuid, 0.3);  -- deve somar 0.3
SELECT increment_ai_quota('<ORG_ID_DE_TESTE>'::uuid, 0.2);  -- deve somar 0.2
SELECT count FROM ai_weekly_quota WHERE org_id = '<ORG_ID_DE_TESTE>'::uuid AND week_start = date_trunc('week', CURRENT_DATE)::date;
-- Esperado: valor anterior + 1.5
ROLLBACK; -- nunca deixar esse teste persistir
```

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/306_ai_quota_weighted.sql
git commit -m "feat(ai-quota): permite peso fracionário em increment_ai_quota"
```

---

### Task 2: Helper compartilhado `_shared/aiQuota.ts`

**Files:**
- Create: `supabase/functions/_shared/aiQuota.ts`

- [ ] **Step 1: Escrever o helper completo**

```ts
// supabase/functions/_shared/aiQuota.ts
import { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const INTERNAL_FUNCTION_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''

export interface AiQuotaResult {
  ok: boolean
  count: number
  limit: number
  plan?: string
  reason?: string
  from_extras?: boolean
  extra_remaining?: number
}

interface RawQuotaResponse {
  ok: boolean
  count: number
  limit: number
  plan?: string
  reason?: string
  notify_80?: boolean
  notify_100?: boolean
  from_extras?: boolean
  extra_remaining?: number
}

// Reserva `weight` unidades da cota semanal de IA da org ANTES de qualquer
// chamada paga a um provedor (Fase 7.3 — nunca depois). weight=1 (padrão)
// para qualificação; pesos menores para ações mais baratas (gerar mensagem,
// transcrever áudio) — ver
// docs/superpowers/specs/2026-07-26-ai-quota-unification-design.md.
//
// Único lugar que dispara as notificações de 80%/100% da cota — antes
// duplicado em trigger-processor e AUSENTE em qualify-leads-manual/
// classify-lead-responses. Qualquer novo consumidor de IA deve chamar esta
// função, nunca a RPC increment_ai_quota direto.
export async function checkAndConsumeAiQuota(
  sb: SupabaseClient,
  orgId: string,
  weight = 1,
): Promise<AiQuotaResult> {
  const { data, error } = await sb.rpc('increment_ai_quota', { p_org_id: orgId, p_weight: weight })
  if (error) {
    console.error('[checkAndConsumeAiQuota] RPC erro:', error.message)
    return { ok: false, count: 0, limit: 0, reason: 'quota_rpc_error' }
  }

  const quota = data as RawQuotaResponse | null
  if (!quota) return { ok: false, count: 0, limit: 0, reason: 'quota_rpc_error' }

  if (!quota.ok) {
    if (quota.notify_100 && quota.plan) {
      await notifyQuotaExhausted(sb, orgId, quota.limit, quota.plan)
    }
    return {
      ok: false, count: quota.count, limit: quota.limit, plan: quota.plan,
      reason: quota.reason, from_extras: false, extra_remaining: quota.extra_remaining,
    }
  }

  if (quota.notify_80 && quota.plan) {
    await notifyQuota80(sb, orgId, quota.count, quota.limit, quota.plan)
  }

  return {
    ok: true, count: quota.count, limit: quota.limit, plan: quota.plan,
    from_extras: quota.from_extras, extra_remaining: quota.extra_remaining,
  }
}

async function notifyQuota80(sb: SupabaseClient, orgId: string, count: number, limit: number, plan: string): Promise<void> {
  const remaining = limit - count
  const { error } = await sb.from('notifications').insert({
    org_id: orgId,
    title: '⚠️ Cota de IA em 80%',
    body: `Você usou ${count} de ${limit} qualificações desta semana (plano ${plan}). Restam apenas ${remaining}. Considere fazer upgrade para aumentar o limite.`,
    type: 'info',
    link: '/pipeline',
  })
  if (error) console.warn('[checkAndConsumeAiQuota] notif 80% falhou:', error.message)
}

async function notifyQuotaExhausted(sb: SupabaseClient, orgId: string, limit: number, plan: string): Promise<void> {
  const { error } = await sb.from('notifications').insert({
    org_id: orgId,
    title: '🚫 Cota de IA esgotada esta semana',
    body: `Você atingiu o limite semanal de ${limit} qualificações automáticas (plano ${plan}). Compre qualificações extras ou aguarde a próxima segunda-feira.`,
    type: 'warning',
    link: '/billing?section=ai-quota',
  })
  if (error) console.warn('[checkAndConsumeAiQuota] notif 100% falhou:', error.message)

  fetch(`${SUPABASE_URL}/functions/v1/send-transactional-email`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      'X-Internal-Token': INTERNAL_FUNCTION_TOKEN,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      type: 'ai_quota_exhausted',
      org_id: orgId,
      weekly_limit: limit,
      plan,
    }),
    signal: AbortSignal.timeout(10_000),
  }).catch((e: unknown) => console.error('[checkAndConsumeAiQuota] email ai_quota_exhausted erro:', e))
}
```

- [ ] **Step 2: Type-check**

Run: `cd c:/Users/santo/Documents/Github/diz-para && deno check supabase/functions/_shared/aiQuota.ts`
Expected: sem erros (arquivo não depende de nenhum tipo do Database gerado).

- [ ] **Step 3: Commit**

```bash
git add supabase/functions/_shared/aiQuota.ts
git commit -m "feat(ai-quota): extrai helper compartilhado checkAndConsumeAiQuota"
```

---

### Task 3: Migrar `trigger-processor` para o helper

**Files:**
- Modify: `supabase/functions/trigger-processor/index.ts:1-4` (import) e `:872-933` (bloco de cota)

- [ ] **Step 1: Adicionar o import**

Em `supabase/functions/trigger-processor/index.ts`, logo após a linha 4 (`import { MIME_MAP, composingDelayMs } from '../_shared/whatsapp-media.ts'`), adicionar:

```ts
import { checkAndConsumeAiQuota } from '../_shared/aiQuota.ts'
```

- [ ] **Step 2: Substituir o bloco de cota (linhas 872-933)**

Remover este bloco inteiro (do comentário `// P3 — Rate limiting...` até o fechamento do `if (quota.notify_80)`):

```ts
  // P3 — Rate limiting de IA: máximo 500 qualificações por org por dia.
  // Evita bill shock quando uma instância WhatsApp recebe flood de mensagens.
  // Quota segura: RPC SECURITY DEFINER lê o limite do plano direto no banco.
  // O limite NUNCA vem de parâmetro externo — impossível de burlar via HTTP/SQL.
  const { data: quotaData, error: quotaErr } = await supabase.rpc('increment_ai_quota', {
    p_org_id: lead.org_id,
  })
  if (quotaErr) {
    console.error(`[ai_qualify_lead] quota RPC erro — abortando: ${quotaErr.message}`)
    return
  }
  const quota = quotaData as { ok: boolean; count: number; limit: number; plan: string; reason?: string; notify_80?: boolean; notify_100?: boolean; from_extras?: boolean; extra_remaining?: number } | null
  if (!quota || !quota.ok) {
    const reason = quota?.reason ?? 'quota_exceeded'
    console.warn(`[ai_qualify_lead] quota bloqueou — org=${lead.org_id} reason=${reason} count=${quota?.count}/${quota?.limit}`)

    // Notifica quando plano semanal esgota pela primeira vez (sem extras disponíveis)
    if (quota?.notify_100) {
      const { error: notif100Err } = await supabase.from('notifications').insert({
        org_id: lead.org_id,
        title: '🚫 Cota de IA esgotada esta semana',
        body: `Você atingiu o limite semanal de ${quota.limit} qualificações automáticas (plano ${quota.plan}). Compre qualificações extras ou aguarde a próxima segunda-feira.`,
        type: 'warning',
        link: '/billing?section=ai-quota',
      })
      if (notif100Err) console.warn('[ai_qualify_lead] notif cota 100% falhou:', notif100Err.message)

      // Email com CTA direto para comprar pack de qualificações — 1× por semana (flag notify_100 garante)
      const supabaseUrl = SUPABASE_URL
      const serviceKey  = SUPABASE_SERVICE_ROLE_KEY
      const internalToken = INTERNAL_FUNCTION_TOKEN
      fetch(`${supabaseUrl}/functions/v1/send-transactional-email`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${serviceKey}`,
          'X-Internal-Token': internalToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          type: 'ai_quota_exhausted',
          org_id: lead.org_id,
          weekly_limit: quota.limit,
          plan: quota.plan,
        }),
        signal: AbortSignal.timeout(10_000),
      }).catch((e: unknown) => console.error('[ai_qualify_lead] email ai_quota_exhausted erro:', e))
    }
    return
  }

  // Notifica ao cruzar 80% (apenas uma vez por semana)
  if (quota.notify_80) {
    const remaining = quota.limit - quota.count
    const { error: notif80Err } = await supabase.from('notifications').insert({
      org_id: lead.org_id,
      title: '⚠️ Cota de IA em 80%',
      body: `Você usou ${quota.count} de ${quota.limit} qualificações desta semana (plano ${quota.plan}). Restam apenas ${remaining}. Considere fazer upgrade para aumentar o limite.`,
      type: 'info',
      link: '/pipeline',
    })
    if (notif80Err) console.warn('[ai_qualify_lead] notif cota 80% falhou:', notif80Err.message)
  }
```

Substituir por:

```ts
  // Cota reservada ANTES de qualquer chamada paga (Fase 7.3) — nunca depois.
  // Notificações de 80%/100% (e o e-mail de esgotamento) são disparadas
  // dentro do helper — nunca duplicar essa lógica aqui de novo.
  const quota = await checkAndConsumeAiQuota(supabase, lead.org_id)
  if (!quota.ok) {
    console.warn(`[ai_qualify_lead] quota bloqueou — org=${lead.org_id} reason=${quota.reason} count=${quota.count}/${quota.limit}`)
    return
  }
```

- [ ] **Step 3: Type-check**

Run: `cd c:/Users/santo/Documents/Github/diz-para && deno check supabase/functions/trigger-processor/index.ts 2>&1 | tail -60`

Este arquivo usa `createClient()` sem generic `Database` — já se sabe de sessões anteriores que isso produz uma classe conhecida de falso-positivo (`argument not assignable to type 'never'/'undefined'`) em praticamente toda chamada `.rpc()`/`.update()` do arquivo. Antes de aceitar o resultado, rodar `git stash` (com as mudanças desta task ainda não commitadas) e o mesmo `deno check` para contar quantos erros já existiam ANTES desta mudança — comparar as duas contagens. Só prosseguir se a contagem for igual ou se os erros novos forem exatamente dessa mesma classe (nunca um erro genuinamente novo tipo "Cannot find name" ou "Property does not exist" ligado ao código desta task). Depois, `git stash pop` para restaurar as mudanças.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/trigger-processor/index.ts
git commit -m "refactor(ai-quota): trigger-processor usa checkAndConsumeAiQuota"
```

---

### Task 4: Migrar `qualify-leads-manual` para o helper

**Files:**
- Modify: `supabase/functions/qualify-leads-manual/index.ts:13-14` (import) e `:235-244` (bloco de cota)

- [ ] **Step 1: Adicionar o import**

Após a linha 14 (`import { requireActiveSubscription } from '../_shared/subscription-guard.ts'`):

```ts
import { checkAndConsumeAiQuota } from '../_shared/aiQuota.ts'
```

- [ ] **Step 2: Substituir o bloco de cota (linhas 235-244)**

Remover:

```ts
      // Cota reservada ANTES da chamada à OpenAI (Fase 7.3) — nunca depois.
      const { data: quotaData, error: quotaErr } = await sbService.rpc('increment_ai_quota', { p_org_id: profile.org_id })
      if (quotaErr) { results.push({ lead_id: leadId, tag: null, error: 'quota_rpc_error' }); continue }
      const quota = quotaData as { ok: boolean; count: number; limit: number } | null
      if (!quota || !quota.ok) {
        quotaExhausted = true
        quotaRemaining = 0
        break // para exatamente aqui — preserva o que já foi processado
      }
      quotaRemaining = Math.max(0, quota.limit - quota.count)
```

Substituir por:

```ts
      // Cota reservada ANTES da chamada à OpenAI (Fase 7.3) — nunca depois.
      // Notificações de 80%/100% agora disparadas pelo helper — antes esta
      // função nunca notificava o cliente ao esgotar a cota por essa via.
      const quota = await checkAndConsumeAiQuota(sbService, profile.org_id)
      if (!quota.ok) {
        quotaExhausted = true
        quotaRemaining = 0
        break // para exatamente aqui — preserva o que já foi processado
      }
      quotaRemaining = Math.max(0, quota.limit - quota.count)
```

- [ ] **Step 3: Type-check**

Run: `cd c:/Users/santo/Documents/Github/diz-para && deno check supabase/functions/qualify-leads-manual/index.ts 2>&1 | tail -60`

Mesmo procedimento de comparação pré/pós via `git stash` do Task 3, Step 3.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/qualify-leads-manual/index.ts
git commit -m "refactor(ai-quota): qualify-leads-manual usa checkAndConsumeAiQuota (ganha notificação 80%/100% que faltava)"
```

---

### Task 5: Migrar `classify-lead-responses` para o helper

**Files:**
- Modify: `supabase/functions/classify-lead-responses/index.ts:10-11` (import) e `:201-210` (bloco de cota)

- [ ] **Step 1: Adicionar o import**

Após a linha 11 (`import { requireActiveSubscription } from '../_shared/subscription-guard.ts'`):

```ts
import { checkAndConsumeAiQuota } from '../_shared/aiQuota.ts'
```

- [ ] **Step 2: Substituir o bloco de cota (linhas 201-210)**

Remover:

```ts
      // Cota reservada ANTES da chamada à OpenAI (Fase 7.3) — nunca depois.
      const { data: quotaData, error: quotaErr } = await sbService.rpc('increment_ai_quota', { p_org_id: profile.org_id })
      if (quotaErr) { results.push({ lead_id: leadId, tag: null, error: 'quota_rpc_error' }); continue }
      const quota = quotaData as { ok: boolean; count: number; limit: number } | null
      if (!quota || !quota.ok) {
        quotaExhausted = true
        quotaRemaining = 0
        break // para exatamente aqui — preserva o que já foi processado
      }
      quotaRemaining = Math.max(0, quota.limit - quota.count)
```

Substituir por:

```ts
      // Cota reservada ANTES da chamada à OpenAI (Fase 7.3) — nunca depois.
      // Notificações de 80%/100% agora disparadas pelo helper — antes esta
      // função nunca notificava o cliente ao esgotar a cota por essa via.
      const quota = await checkAndConsumeAiQuota(sbService, profile.org_id)
      if (!quota.ok) {
        quotaExhausted = true
        quotaRemaining = 0
        break // para exatamente aqui — preserva o que já foi processado
      }
      quotaRemaining = Math.max(0, quota.limit - quota.count)
```

- [ ] **Step 3: Type-check**

Run: `cd c:/Users/santo/Documents/Github/diz-para && deno check supabase/functions/classify-lead-responses/index.ts 2>&1 | tail -60`

Mesmo procedimento de comparação pré/pós via `git stash`.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/classify-lead-responses/index.ts
git commit -m "refactor(ai-quota): classify-lead-responses usa checkAndConsumeAiQuota (ganha notificação 80%/100% que faltava)"
```

---

### Task 6: `generate-message` passa a consumir cota (peso 0.3)

**Files:**
- Modify: `supabase/functions/generate-message/index.ts:1-2` (import), `:155` (ponto de inserção)

- [ ] **Step 1: Adicionar o import**

Após a linha 2 (`import { requireActiveSubscription } from '../_shared/subscription-guard.ts'`):

```ts
import { checkAndConsumeAiQuota } from '../_shared/aiQuota.ts'
```

- [ ] **Step 2: Inserir a checagem de cota antes do `try {` (linha 155)**

Localizar em `generate-message/index.ts`:

```ts
  try {
    let text = ''

    if (model === 'openai') {
```

Substituir por:

```ts
  // Cota reservada ANTES da chamada à OpenAI/Anthropic (Fase 7.3) — nunca
  // depois. Peso 0.3 (não 1 cheio): gerar mensagem é uma chamada bem mais
  // barata que uma qualificação de lead — ver
  // docs/superpowers/specs/2026-07-26-ai-quota-unification-design.md.
  // profile é garantidamente não-nulo aqui: se fosse null, `org` também
  // seria null e a função já teria retornado no gate de plano acima.
  const quota = await checkAndConsumeAiQuota(adminClient, profile!.org_id, 0.3)
  if (!quota.ok) {
    return new Response(JSON.stringify({
      error: 'Cota de IA esgotada esta semana. Compre qualificações extras em Planos & Faturamento ou aguarde a renovação semanal.',
      reason: quota.reason,
    }), { status: 402, headers: { ...CORS, 'Content-Type': 'application/json' } })
  }

  try {
    let text = ''

    if (model === 'openai') {
```

- [ ] **Step 3: Type-check**

Run: `cd c:/Users/santo/Documents/Github/diz-para && deno check supabase/functions/generate-message/index.ts 2>&1 | tail -60`

Mesmo procedimento de comparação pré/pós via `git stash`.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/generate-message/index.ts
git commit -m "fix(ai-quota): generate-message passa a consumir cota de IA (peso 0.3) — fechava vazamento de custo"
```

---

### Task 7: Transcrição Whisper em `whatsapp-webhook` passa a consumir cota (peso 0.2)

**Files:**
- Modify: `supabase/functions/whatsapp-webhook/index.ts` (import no topo, assinatura de `transcribeAudio`, corpo da função, e o único call site na linha ~393)

- [ ] **Step 1: Adicionar o import**

No topo de `supabase/functions/whatsapp-webhook/index.ts`, junto aos outros imports de `_shared`:

```ts
import { checkAndConsumeAiQuota } from '../_shared/aiQuota.ts'
```

- [ ] **Step 2: Mudar a assinatura de `transcribeAudio` pra receber `sb` e `orgId`**

Localizar:

```ts
// Transcreve áudio de uma mensagem WhatsApp usando OpenAI Whisper.
// Tenta usar o base64 inline do payload (se webhookBase64=true na instância),
// caso contrário busca via Evolution API. Retorna null se falhar (sem quebrar o fluxo).
async function transcribeAudio(msg: EvoMessage, instanceName: string): Promise<string | null> {
  if (!OPENAI_API_KEY) {
    console.warn('[transcribe] OPENAI_API_KEY não configurado — áudio ignorado')
    return null
  }
```

Substituir por:

```ts
// Transcreve áudio de uma mensagem WhatsApp usando OpenAI Whisper.
// Tenta usar o base64 inline do payload (se webhookBase64=true na instância),
// caso contrário busca via Evolution API. Retorna null se falhar (sem quebrar o fluxo).
//
// Fase 7.3 — consome 0,2 unidade da cota de IA da org ANTES de chamar o
// Whisper (nunca depois). Diferente dos outros consumidores, esta chamada é
// disparada pelo LEAD (mandando áudio), não por um clique da org — decisão
// explícita do usuário: mesmo assim consome a mesma cota compartilhada, sem
// exceção. Se a cota estiver esgotada, retorna null e o chamador (linha
// ~393) já trata null salvando a mensagem sem transcrição — sem custo
// Whisper e sem quebrar o recebimento da mensagem.
async function transcribeAudio(sb: SupabaseClient, orgId: string, msg: EvoMessage, instanceName: string): Promise<string | null> {
  if (!OPENAI_API_KEY) {
    console.warn('[transcribe] OPENAI_API_KEY não configurado — áudio ignorado')
    return null
  }

  const quota = await checkAndConsumeAiQuota(sb, orgId, 0.2)
  if (!quota.ok) {
    console.warn(`[transcribe] cota de IA esgotada — org=${orgId} reason=${quota.reason} — salvando mensagem sem transcrição`)
    return null
  }
```

- [ ] **Step 3: Adicionar o tipo `SupabaseClient` ao import do supabase-js no topo do arquivo**

Localizar a linha 1 do arquivo:

```ts
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
```

Substituir por:

```ts
import { createClient, SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
```

- [ ] **Step 4: Atualizar o call site (linha ~393) pra passar `supabase` e `org_id`**

Localizar:

```ts
    let body: string
    if (!rawBody && isAudioMessage(msg)) {
      const transcript = await transcribeAudio(msg, instanceName)
```

Substituir por:

```ts
    let body: string
    if (!rawBody && isAudioMessage(msg)) {
      const transcript = await transcribeAudio(supabase, org_id, msg, instanceName)
```

- [ ] **Step 5: Type-check**

Run: `cd c:/Users/santo/Documents/Github/diz-para && deno check supabase/functions/whatsapp-webhook/index.ts 2>&1 | tail -60`

Mesmo procedimento de comparação pré/pós via `git stash` (este arquivo já tinha ~28 erros da classe conhecida antes desta sessão tocar nele — confirmar que a contagem não sobe além do esperado por essa mesma classe).

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/whatsapp-webhook/index.ts
git commit -m "fix(ai-quota): transcrição Whisper passa a consumir cota de IA (peso 0.2) — fechava vazamento de custo disparado pelo lead"
```

---

### Task 8: Deploy e verificação ao vivo

**Files:** nenhum novo — só deploy dos artefatos das Tasks 1-7.

- [ ] **Step 1: Deploy da migration (se ainda não feito na Task 1)**

Já coberto na Task 1, Step 2. Confirmar que rodou antes de prosseguir.

- [ ] **Step 2: Deploy das 6 Edge Functions modificadas/criadas**

Via SSH/SFTP (`Acessos/Servidor VPS.md`) — subir todos estes arquivos pro caminho real
`/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions/<nome-da-funcao>/index.ts`
(e `_shared/aiQuota.ts` pro subdiretório `_shared/`):

```
supabase/functions/_shared/aiQuota.ts
supabase/functions/trigger-processor/index.ts
supabase/functions/qualify-leads-manual/index.ts
supabase/functions/classify-lead-responses/index.ts
supabase/functions/generate-message/index.ts
supabase/functions/whatsapp-webhook/index.ts
```

Depois reiniciar SÓ o container de functions:

```bash
cd /etc/easypanel/projects/dizpara/supabase/code/supabase/code
docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.dizpara-secrets.yml restart functions
docker inspect dizpara_supabase-functions-1 --format "{{.State.Status}}"
```

Esperado: `running`.

- [ ] **Step 3: Verificar `qualify-leads-manual` ao vivo (org de teste real, nunca cliente real)**

Rodar uma qualificação manual de 1 lead via UI (`/leads` → selecionar 1 lead → "Qualificar por IA") numa org de teste. Depois, via psql:

```sql
SELECT count, notified_80, notified_100
FROM ai_weekly_quota
WHERE org_id = '<ORG_ID_DE_TESTE>'::uuid AND week_start = date_trunc('week', CURRENT_DATE)::date;
```

Esperado: `count` subiu exatamente 1 em relação ao valor antes do teste.

- [ ] **Step 4: Verificar `generate-message` ao vivo**

Na UI, usar o gerador de mensagens com IA (`/campaigns` → criar campanha → gerar mensagem) numa org de teste em plano Pro/Business. Depois, via psql, confirmar que `count` subiu exatamente `0.3` em relação ao valor antes do teste.

- [ ] **Step 5: Verificar a transcrição Whisper ao vivo**

Mandar um áudio de teste via WhatsApp pro número conectado da org de teste. Depois, via psql, confirmar que `count` subiu exatamente `0.2`. Confirmar também que a mensagem foi salva em `whatsapp_messages` com o texto transcrito (não `[áudio]` cru), indicando que a cota não estava esgotada e a transcrição rodou normalmente.

- [ ] **Step 6: Verificar que o `pct` e o `count` continuam corretos em `/billing`**

Abrir `/billing` (ou `/billing?section=ai-quota`) da org de teste no navegador e conferir que a barra de "Qualificações IA esta semana" mostra um número inteiro coerente com a soma das Steps 3-5 (arredondado), sem quebrar o layout com casas decimais.

- [ ] **Step 7: Checar console do navegador**

Sem erros novos relacionados a `ai-quota` ou `get_my_ai_quota` no console.
