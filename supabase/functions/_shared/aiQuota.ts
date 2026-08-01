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

// Fase 9.3 (Ultimate Code Review, ALTO): checkAndConsumeAiQuota reserva a
// cota ANTES da chamada ao provedor de IA — correto, evita reservar depois
// de já ter gasto. Mas quando a chamada falha (OpenAI instável, timeout),
// a unidade reservada nunca era devolvida. Chame isto sempre que um
// `checkAndConsumeAiQuota` bem-sucedido for seguido de uma falha na chamada
// de IA em si — passe `quota.from_extras` de volta pra creditar o bucket
// correto. Nunca lança: reembolso é best-effort, não deve mascarar o erro
// original da chamada de IA que já falhou.
export async function refundAiQuota(
  sb: SupabaseClient,
  orgId: string,
  weight: number,
  fromExtras: boolean,
): Promise<void> {
  const { error } = await sb.rpc('refund_ai_quota', { p_org_id: orgId, p_weight: weight, p_from_extras: fromExtras })
  if (error) console.error('[refundAiQuota] falha ao reembolsar cota (org=' + orgId + '):', error.message)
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

  await fetch(`${SUPABASE_URL}/functions/v1/send-transactional-email`, {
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
