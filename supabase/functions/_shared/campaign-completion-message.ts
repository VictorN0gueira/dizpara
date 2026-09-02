/**
 * Formata duração em ms no mesmo estilo já usado no frontend
 * (src/features/campaigns/components/CampaignSummaryCard.tsx::formatDuration) —
 * mantido separado aqui porque Edge Functions (Deno) não compartilham
 * bundle com o frontend (Vite).
 */
export function formatCompletionDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  const totalMinutes = Math.round(ms / 60_000)
  const days = Math.floor(totalMinutes / 1440)
  const hours = Math.floor((totalMinutes % 1440) / 60)
  const minutes = totalMinutes % 60
  if (days > 0) return `${days} dia${days > 1 ? 's' : ''}${hours > 0 ? ` e ${hours}h` : ''}`
  if (hours > 0) return `${hours}h${minutes > 0 ? `${minutes}min` : ''}`
  return `${minutes}min`
}

export interface CompletionMessageInput {
  sent: number
  total: number
  failed: number
  startedAt: string | null
  dispatcherName?: string | null
  unit: string
  prefix?: string
}

/**
 * Monta o corpo da notificação "Campanha finalizada", enriquecido com
 * duração (started_at até agora — o momento da chamada É o momento de
 * conclusão, completed_at acabou de ser gravado como now() por quem chama
 * esta função) e taxa de entrega. Usada pelos 3 pontos do sistema que
 * disparam essa notificação: send-whatsapp, send-email, advance-sequence.
 */
export function buildCompletionMessageBody(input: CompletionMessageInput): string {
  const { sent, total, failed, startedAt, dispatcherName, unit, prefix } = input
  const failNote = failed > 0 ? ` · ${failed} falha${failed > 1 ? 's' : ''}` : ' com sucesso'
  const byNote = dispatcherName ? ` · disparada por ${dispatcherName}` : ''
  const deliveryRatePct = total > 0 ? Math.round((sent / total) * 100) : 0
  const startedMs = startedAt ? new Date(startedAt).getTime() : NaN
  const durationText = Number.isFinite(startedMs) ? formatCompletionDuration(Date.now() - startedMs) : null
  const durationNote = durationText && durationText !== '—' ? ` · duração ${durationText}` : ''
  const prefixText = prefix ? `${prefix}: ` : ''
  return `${prefixText}${sent} de ${total} ${unit}${failNote}${byNote}${durationNote} · ${deliveryRatePct}% de entrega.`
}
