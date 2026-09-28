// Achado real 2026-09-28 (teste de envio de template pago pós-Bloco 10,
// Fase 3): o tratamento de 131042/billing_not_configured do Bloco 9
// (recipient volta pra pendente, campanha pausa com pause_reason='meta_billing',
// notificação) só cobria a rejeição SÍNCRONA em send-whatsapp/index.ts (Meta
// recusa a própria chamada de envio, sem gerar wamid). Um teste real mostrou
// que a Meta também aceita a mensagem (gera wamid) e recusa DEPOIS, de forma
// assíncrona, via webhook de status (meta-whatsapp-webhook) -- caminho que não
// tinha nenhum tratamento equivalente, deixando cada envio pago falhar em
// silêncio (`status='falhou'`, sem pausa nem aviso) em vez de proteger o resto
// da campanha no primeiro sinal, como o Bloco 9 pretendia.
//
// Extraído aqui pra ser reusável pelo caminho assíncrono sem duplicar a lógica
// pela 3ª vez (send-whatsapp/index.ts já tem 2 cópias quase idênticas, uma por
// branch multi/legacy) -- os 2 call sites existentes NÃO foram migrados pra
// este helper nesta correção (são código crítico de despacho já em produção;
// o objetivo aqui era só fechar o gap assíncrono com o menor raio de mudança).
import { logCampaignEvent } from '../campaign-events.ts'

export interface PauseCampaignForMetaBillingParams {
  recipientId: string
  campaignId: string
  orgId: string
  campaignName: string
  instanceName: string
}

export async function pauseCampaignForMetaBilling(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  params: PauseCampaignForMetaBillingParams,
): Promise<void> {
  await supabase.from('campaign_recipients').update({
    status: 'pendente', claimed_at: null, error_msg: null, error_kind: null,
  }).eq('id', params.recipientId)

  await supabase.from('campaigns')
    .update({ status: 'pausada', pause_reason: 'meta_billing' })
    .eq('id', params.campaignId)

  await logCampaignEvent(supabase, {
    campaignId: params.campaignId, orgId: params.orgId, eventType: 'paused_meta_billing', severity: 'error',
  })

  await supabase.from('notifications').insert({
    org_id: params.orgId,
    title: `Pagamento pendente na Meta — campanha "${params.campaignName}" pausada`,
    body: `A WABA da instância "${params.instanceName}" não tem forma de pagamento configurada. Configure em business.facebook.com/wa/manage/home/ e retome a campanha.`,
    type: 'error',
    link: `/campaigns/${params.campaignId}`,
  })
}
