// Grava envio transacional (e-mail ou WhatsApp automatizado) em
// transactional_send_log (migration 506), visível no painel /admin/sistema.
// Nunca lança -- mesmo contrato de log-ai-usage.ts/log-error.ts: uma falha
// ao gravar o log não pode derrubar o envio real, que já aconteceu com
// sucesso ou já falhou por outro motivo que já está sendo tratado no
// call site. Ver docs/superpowers/specs/2026-09-17-observabilidade-envios-transacionais-design.md.
export type TransactionalChannel = 'email' | 'whatsapp'

export interface LogTransactionalSendParams {
  channel: TransactionalChannel
  sendType: string
  orgId: string | null
  recipient: string | null
  status: 'sent' | 'failed'
  errorMessage?: string
  metadata?: Record<string, unknown>
}

// deno-lint-ignore no-explicit-any
export async function logTransactionalSend(supabase: any, params: LogTransactionalSendParams): Promise<void> {
  try {
    const { error } = await supabase.from('transactional_send_log').insert({
      channel: params.channel,
      send_type: params.sendType,
      org_id: params.orgId,
      recipient: params.recipient,
      status: params.status,
      error_message: params.errorMessage ?? null,
      metadata: params.metadata ?? {},
    })
    if (error) console.warn('[logTransactionalSend] insert retornou erro:', error.message ?? error)
  } catch (e) {
    console.error('[logTransactionalSend] falha ao gravar log:', e instanceof Error ? e.message : String(e))
  }
}
