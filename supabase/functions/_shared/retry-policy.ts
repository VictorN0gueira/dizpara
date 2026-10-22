// Erros permanentes: não fazer retry — problema no destinatário, não na infra
const PERMANENT_ERRORS = new Set([
  'invalid_number',
  'invalid_format',
  'missing_phone',
  'missing_email',
  'recipient_invalid',
  'recipient_inexistent',
  'recipient_blocked',
  'instance_unauthorized',
  'auth_failure',
  'lead_deleted',
  'lead_discarded',
  'invalid_phone',
  'group_unavailable',
  'outside_24h_window',
  'template_invalid',
  'billing_not_configured',
  'unsupported_by_provider',
  // Bloco E: nenhum dos 3 abaixo se resolve sozinho com retry — RED exige
  // ação humana pra recuperar a qualidade do número, kill-switch/plano são
  // decisões administrativas/de assinatura. Mesmo tratamento de
  // outside_24h_window/billing_not_configured (retentar não muda o motivo).
  'meta_quality_red',
  'meta_org_blocked',
  'meta_plan_ineligible',
  // Achado LOW da auditoria 2026-10-02: já existiam em PERMANENT_ERROR_KINDS
  // (src/shared/lib/retryEligibility.ts) mas nunca tinham sido espelhados
  // aqui -- sem efeito prático hoje (nenhum dos 3 está em TRANSIENT_ERRORS,
  // então isTransientError já retornava false), mas por precaução contra
  // drift futuro (alguém adicionar um deles em TRANSIENT_ERRORS sem saber
  // que é permanente).
  'media_unavailable',
  'meta_marketing_limited',
  'marketing_opted_out',
  // BSUID (131062): a Meta recusa este tipo de mensagem para destinatário só com
  // BSUID -- retentar nunca muda o motivo.
  'bsuid_unsupported',
  // Achado real (2026-10-21, campanha de teste): destinatário é o mesmo
  // número conectado à instância -- condição permanente, a Meta nunca vai
  // aceitar isso, retentar só reproduz o mesmo "(#100) Invalid parameter".
  'self_send_blocked',
])

// Erros transitórios: problema de infra/rede — vale tentar de novo até 3x
//
// 'send_timeout' fica de FORA de propósito (não readicionar): é o timeout do
// AbortSignal do NOSSO lado, não uma resposta da Evolution — não sabemos se o
// envio chegou. Reenviar automaticamente pode duplicar a mensagem (e, pior,
// duplicar em cima de um fallback texto de uma interativa). Ver _shared/send-errors.ts.
const TRANSIENT_ERRORS = new Set([
  'server_error',
  'network',
  'rate_limited',
  'instance_disconnected',
  'connection',
  'tls_error',
  'quota_exceeded',
  'relay_denied',
  'unknown',
])

export const MAX_RETRIES = 3

/** Delay base em segundos para o primeiro retry (2^0 * 60 = 60s). */
const RETRY_BASE_DELAY_SECONDS = 60

export function isTransientError(errorKind: string | null | undefined): boolean {
  if (!errorKind) return false
  return TRANSIENT_ERRORS.has(errorKind) && !PERMANENT_ERRORS.has(errorKind)
}

export function isRetryEligible(errorKind: string | null | undefined, retryCount: number): boolean {
  return isTransientError(errorKind) && retryCount < MAX_RETRIES
}

/**
 * Calcula o timestamp a partir do qual o destinatário pode ser reprocessado.
 * Usa backoff exponencial: delay = 2^retryCount * 60s
 *   retry 1 (retryCount=0 antes do incremento) → 60s
 *   retry 2 (retryCount=1) → 120s
 *   retry 3 (retryCount=2) → 240s
 *
 * @param retryCount — valor ANTES de ser incrementado nesta tentativa
 * @returns ISO string do timestamp retry_after
 */
export function calcRetryAfter(retryCount: number): string {
  const delaySeconds = Math.pow(2, retryCount) * RETRY_BASE_DELAY_SECONDS
  const retryAfter = new Date(Date.now() + delaySeconds * 1000)
  return retryAfter.toISOString()
}
