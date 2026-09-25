// supabase/functions/_shared/whatsapp/waba-health.ts
//
// Saúde/pagamento da WABA (Fase 3, Bloco 5) -- decisão do spike S5 (Bloco 0,
// docs/superpowers/specs/2026-09-23-meta-fase3-spikes.md:26-33):
// primary_funding_id/currency NÃO são legíveis por um Tech Provider comum
// (erro 10 / campo omitido). O sinal real de pagamento é health_status:
// GET /{phone_number_id}?fields=health_status,quality_rating,messaging_limit_tier
// -- health_status.entities[] traz can_send_message (AVAILABLE/LIMITED/BLOCKED)
// e errors[] (cada um com error_code). Erro 141006 = "There is an error with
// the payment method" -- confirmado ao vivo contra a WABA de teste sem cartão.
//
// O shape exato de entities[] nunca foi confirmado campo-a-campo (ex.: nome
// exato do campo que identifica o tipo de entidade) -- por isso o parser
// abaixo NUNCA assume um índice fixo nem um nome de campo específico pra
// distinguir WABA de PHONE_NUMBER: escaneia os `errors[]` de TODAS as
// entidades, e o pior status de `can_send_message` entre todas. Mesmo padrão
// defensivo já usado em handle-history-sync.ts/handle-contact-sync.ts pra
// payloads nunca vistos byte-a-byte.

import { metaGraphGet } from './meta.ts'

export type BillingStatus = 'unknown' | 'ok' | 'missing' | 'limited' | 'blocked'

const PAYMENT_ERROR_CODE = 141006

interface HealthEntity {
  can_send_message?: string
  errors?: { error_code?: number }[]
}

interface HealthStatusShape {
  entities?: HealthEntity[]
}

// Nunca lança -- entrada pode vir de JSON.parse de um payload real da Meta
// cujo shape exato não é garantido. Qualquer formato inesperado cai em
// 'unknown', nunca trava a leitura do resto da resposta.
export function deriveBillingStatus(healthStatus: unknown): BillingStatus {
  const entities = (healthStatus as HealthStatusShape | undefined)?.entities
  if (!Array.isArray(entities) || entities.length === 0) return 'unknown'

  const hasPaymentError = entities.some(e =>
    Array.isArray(e?.errors) && e.errors.some(err => err?.error_code === PAYMENT_ERROR_CODE)
  )
  if (hasPaymentError) return 'missing'

  const statuses = entities.map(e => e?.can_send_message).filter((s): s is string => typeof s === 'string')
  if (statuses.length === 0) return 'unknown'
  if (statuses.includes('BLOCKED')) return 'blocked'
  if (statuses.includes('LIMITED')) return 'limited'
  if (statuses.every(s => s === 'AVAILABLE')) return 'ok'
  return 'unknown'
}

// Sinal de "número não existe mais na Meta" -- mesmo espírito do tratamento
// de 404 já usado pra Evolution em check-whatsapp-status/index.ts:194-236,
// mas a Graph API não devolve 404 puro pra ID inválido: devolve 400 com
// error.code=100 ("Unsupported get request... does not exist"). Nunca trata
// 401/erro de token (code 190) como "número apagado" -- token vencido não
// significa que o número sumiu, e marcar como disconnected nesse caso
// destruiria uma conexão válida por um problema de token, não de número.
export function isPhoneNumberGone(status: number, rawBody: string): boolean {
  if (status === 404) return true
  if (status !== 400) return false
  try {
    const parsed = JSON.parse(rawBody) as { error?: { code?: number } }
    return parsed?.error?.code === 100
  } catch {
    return false
  }
}

export interface WabaHealthResult {
  ok: boolean
  isGone: boolean
  billingStatus: BillingStatus
  qualityRating: string | null
  messagingLimitTier: string | null
  rawHealth: unknown
}

// GET único que alimenta os 3 call sites (check-whatsapp-status sob demanda,
// meta-embedded-signup-callback pós-conexão, meta-token-refresh no cron
// diário) -- nunca lança, todo erro de rede/parse vira ok:false com os
// demais campos em estado neutro (o chamador decide o que fazer).
export async function fetchWabaHealth(phoneNumberId: string, accessToken: string): Promise<WabaHealthResult> {
  const res = await metaGraphGet(
    `/${encodeURIComponent(phoneNumberId)}?fields=health_status,quality_rating,messaging_limit_tier`,
    accessToken,
  )
  if (!res.ok) {
    return {
      ok: false,
      isGone: isPhoneNumberGone(res.status, res.rawBody),
      billingStatus: 'unknown',
      qualityRating: null,
      messagingLimitTier: null,
      rawHealth: null,
    }
  }
  let parsed: { health_status?: unknown; quality_rating?: string; messaging_limit_tier?: string }
  try {
    parsed = JSON.parse(res.rawBody)
  } catch {
    return { ok: false, isGone: false, billingStatus: 'unknown', qualityRating: null, messagingLimitTier: null, rawHealth: null }
  }
  return {
    ok: true,
    isGone: false,
    billingStatus: deriveBillingStatus(parsed.health_status),
    qualityRating: parsed.quality_rating ?? null,
    messagingLimitTier: parsed.messaging_limit_tier ?? null,
    rawHealth: parsed.health_status ?? null,
  }
}
