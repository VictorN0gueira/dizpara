// Log cronológico de eventos de campanha — histórico persistido (pausas,
// retomadas, lotes enviados, disparos de circuit breaker/sentinela) que hoje
// só existe como notificação transiente (sino) ou não existe (ex: falha de
// step de sequência só ia pro console.error).
//
// Best-effort: nunca lança. Uma falha ao logar um evento não pode interromper
// o envio real de mensagens — mesma filosofia dos notifications.insert()
// já espalhados por send-whatsapp/index.ts.

export interface LogCampaignEventParams {
  campaignId: string
  orgId: string
  eventType: string
  severity?: 'info' | 'warning' | 'error' | 'success'
  message?: string
  stepId?: string
  metadata?: Record<string, unknown>
}

export interface LogBatchSentParams {
  campaignId: string
  orgId: string
  sent: number
  failed: number
  durationMs: number
}

/**
 * Registra um evento na timeline da campanha. Nunca lança — falhas vão para
 * console.warn, pois logging não deve interromper o fluxo de envio real.
 */
export async function logCampaignEvent(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  params: LogCampaignEventParams,
): Promise<void> {
  try {
    const { error } = await supabase.from('campaign_events').insert({
      campaign_id: params.campaignId,
      org_id: params.orgId,
      step_id: params.stepId ?? null,
      event_type: params.eventType,
      severity: params.severity ?? 'info',
      message: params.message ?? null,
      metadata: params.metadata ?? {},
    })
    if (error) {
      console.warn('[campaign-events] falha ao inserir evento:', error.message)
    }
  } catch (err) {
    console.warn('[campaign-events] exceção ao inserir evento:', err instanceof Error ? err.message : String(err))
  }
}

/**
 * Como logCampaignEvent, mas só grava se a campanha ainda NÃO tem um evento igual (mesmo tipo, mesmo passo e, quando
 * `metadata.reason` existe, mesmo motivo). Serve para eventos que se repetem a cada invocação do motor (com batchSize
 * 1, uma por destinatário): sem isso a linha do tempo, que a tela e a nota de saúde leem só nos 200 mais recentes,
 * ficaria cheia da mesma linha e empurraria para fora o que importa (pausas, circuit breaker).
 *
 * Best-effort como o resto: nunca lança. Se a checagem falhar, grava mesmo assim (um evento a mais é melhor que
 * nenhum). Duas invocações simultâneas podem gravar a mesma linha duas vezes; é aceitável e raro.
 */
export async function logCampaignEventOnce(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  params: LogCampaignEventParams,
): Promise<void> {
  try {
    let consulta = supabase
      .from('campaign_events')
      .select('id')
      .eq('campaign_id', params.campaignId)
      .eq('event_type', params.eventType)
    consulta = params.stepId ? consulta.eq('step_id', params.stepId) : consulta.is('step_id', null)
    const reason = params.metadata?.reason
    if (typeof reason === 'string' && reason) consulta = consulta.eq('metadata->>reason', reason)
    const { data, error } = await consulta.limit(1)
    if (!error && Array.isArray(data) && data.length > 0) return
  } catch (err) {
    console.warn('[campaign-events] falha ao checar evento repetido:', err instanceof Error ? err.message : String(err))
  }
  await logCampaignEvent(supabase, params)
}

/**
 * Wrapper de conveniência para o evento mais frequente (um por invocação de
 * lote enviado), evitando montar o objeto metadata na mão em cada call site.
 */
export async function logBatchSent(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  params: LogBatchSentParams,
): Promise<void> {
  await logCampaignEvent(supabase, {
    campaignId: params.campaignId,
    orgId: params.orgId,
    eventType: 'batch_sent',
    metadata: {
      sent: params.sent,
      failed: params.failed,
      duration_ms: params.durationMs,
    },
  })
}
