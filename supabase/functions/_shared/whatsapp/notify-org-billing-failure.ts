// supabase/functions/_shared/whatsapp/notify-org-billing-failure.ts
//
// Notifica o dono da org quando um envio de mensagem de serviço (resposta
// livre) falha por billing_not_configured (código Meta 131042) FORA do
// motor de campanhas. trigger-processor e flow-processor já classificam o
// erro com classifyMetaError (meta-errors.ts) mas hoje só logam e propagam
// a exceção -- silencioso pro cliente (achado real, 2026-09-30, motivado
// pela mudança de cobrança da Meta em 1º/out/2026: mensagem de serviço
// deixa de ser grátis, então uma WABA sem pagamento configurado vai
// começar a falhar em envios que antes sempre funcionavam).
//
// Mesmo padrão de insert em `notifications` já usado por
// _shared/whatsapp/campaign-billing-pause.ts (campanhas) e
// meta-whatsapp-webhook/account-update.ts (qualidade RED/YELLOW). Sem nada
// pra "pausar" aqui -- automações/fluxos são disparados por evento, não têm
// o conceito de "campanha em andamento" pra colocar em pausa.
//
// Dedup: sem isso, toda automação disparada por lead geraria 1 notificação
// por falha -- um bot de qualificação de IA recebendo várias mensagens/dia
// numa WABA sem pagamento geraria uma notificação idêntica por mensagem.
// Verifica se já existe notificação da mesma categoria pra essa org nas
// últimas 6h antes de inserir. Em caso de falha na checagem de dedup,
// prefere notificar demais a nunca avisar um problema real de pagamento.
export interface NotifyOrgBillingFailureParams {
  // deno-lint-ignore no-explicit-any
  supabase: any
  orgId: string
  instanceName: string
}

export const BILLING_FAILURE_NOTIFICATION_CATEGORY = 'whatsapp_service_billing'
const DEDUP_WINDOW_HOURS = 6

export async function notifyOrgBillingFailure(params: NotifyOrgBillingFailureParams): Promise<void> {
  const { supabase, orgId, instanceName } = params
  const since = new Date(Date.now() - DEDUP_WINDOW_HOURS * 60 * 60 * 1000).toISOString()

  const { data: recent, error: lookupError } = await supabase
    .from('notifications')
    .select('id')
    .eq('org_id', orgId)
    .eq('category', BILLING_FAILURE_NOTIFICATION_CATEGORY)
    .gte('created_at', since)
    .limit(1)
    .maybeSingle()

  if (lookupError) {
    console.error('[notify-org-billing-failure] falha ao checar dedup, notificando mesmo assim:', lookupError.message)
  } else if (recent) {
    return
  }

  const { error: insertError } = await supabase.from('notifications').insert({
    org_id: orgId,
    title: 'Pagamento pendente na Meta — respostas automáticas de WhatsApp podem estar falhando',
    body: `A WABA da instância "${instanceName}" não tem forma de pagamento configurada ou excedeu a cota gratuita de mensagens de atendimento da Meta. Automações, Fluxos PLUS e a qualificação por IA podem parar de responder pelo WhatsApp até isso ser resolvido. Configure em business.facebook.com/wa/manage/home/.`,
    type: 'error',
    link: '/connections',
    category: BILLING_FAILURE_NOTIFICATION_CATEGORY,
  })

  if (insertError) {
    console.error('[notify-org-billing-failure] falha ao gravar notificação:', insertError.message)
  }
}
