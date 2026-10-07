// Tratamento de statuses[] (delivered/read/failed) do webhook da Meta.
// Extraído de index.ts (mesmo motivo de account-update.ts/
// template-status-update.ts/handle-contact-sync.ts/etc.: index.ts chama
// Deno.serve(...) no escopo do módulo, então importar index.ts direto num
// teste exigiria --allow-net). Motivado pelo achado real 2026-09-28 (ver
// _shared/whatsapp/campaign-billing-pause.ts): o branch 'failed' precisou de
// um tratamento especial pra billing_not_configured, e esse tratamento
// merecia teste de verdade, não só leitura de código.
//
// Correlaciona recibos de entrega com campaign_recipients via wa_message_id
// -- mesmo padrão de whatsapp-webhook/index.ts:196-235 (handleMessagesUpdate),
// incluindo a transição forward-only via .is(campo, null) no UPDATE (nunca
// sobrescreve um ack já registrado) e o escopo obrigatório por org_id
// (Fase 8.9 do projeto: wa_message_id/keyId pode colidir entre orgs
// diferentes). O tratamento de 'failed' é NOVO em relação ao Evolution
// (handleMessagesUpdate não trata falha alguma -- a Meta reporta falha
// assíncrona de um jeito que a Evolution não tem equivalente direto).
import { logError } from '../_shared/log-error.ts'
import { logOfficialWhatsAppUsage } from '../_shared/whatsapp/usage-log.ts'
import { classifyMetaError } from '../_shared/whatsapp/meta-errors.ts'
import { pauseCampaignForMetaBilling } from '../_shared/whatsapp/campaign-billing-pause.ts'
import type { MetaStatus } from './extract-meta.ts'

// deno-lint-ignore no-explicit-any
export async function handleStatuses(supabase: any, statuses: MetaStatus[], orgId: string, instanceId: string): Promise<void> {
  for (const st of statuses) {
    if (!st.id || !st.status) continue

    // ─── Metering de custo (Bloco E, Task 3) -- fire-and-forget: nunca
    // deve atrasar/bloquear o resto do processamento do batch de statuses[]
    // (a inserção em whatsapp_official_usage_log é auxiliar, não crítica
    // pro fluxo de delivered_at/read_at/failed abaixo). st.pricing só vem
    // preenchido em status faturável -- logOfficialWhatsAppUsage já trata a
    // ausência como "não cobrar" (ver _shared/whatsapp/usage-log.ts). ───
    if (st.pricing) {
      // Resolve campaign_id (Fase 2, Bloco 2) -- mesma correlação por
      // wa_message_id que já é feita logo abaixo pros campos delivered_at/
      // read_at/failed, só que precisa vir ANTES pra poder passar adiante
      // pro metering de custo. maybeSingle() porque nem todo envio Meta vem
      // de campanha (automação avulsa não tem campaign_recipients).
      const { data: usageRecipient } = await supabase
        .from('campaign_recipients')
        .select('campaign_id')
        .eq('wa_message_id', st.id)
        .eq('org_id', orgId)
        .maybeSingle()

      logOfficialWhatsAppUsage({
        supabase,
        orgId,
        instanceId,
        wamid: st.id,
        pricing: st.pricing,
        campaignId: usageRecipient?.campaign_id ?? null,
      }).catch((e: unknown) => console.error('[meta-whatsapp-webhook] logOfficialWhatsAppUsage falhou:', e))
    }

    // Envolvido em try/catch por item, mesmo padrão de
    // whatsapp-webhook/index.ts:216-234 (handleMessagesUpdate) -- uma
    // exceção num status (ex.: falha de rede pontual) nunca deve abortar o
    // processamento do resto de statuses[]/changes[]/entries[] da mesma
    // entrega HTTP. As operações já são idempotentes via .is(campo, null) /
    // .eq('status', 'enviado'), então um retry da Meta reprocessa sem
    // duplicar efeito -- mas isolar por item evita que UM erro transitório
    // derrube 500 pro payload inteiro.
    try {
      if (st.status === 'delivered' || st.status === 'read') {
        await supabase.from('campaign_recipients')
          .update({ delivered_at: new Date().toISOString() })
          .eq('wa_message_id', st.id).eq('org_id', orgId).is('delivered_at', null)
      }
      if (st.status === 'read') {
        await supabase.from('campaign_recipients')
          .update({ read_at: new Date().toISOString() })
          .eq('wa_message_id', st.id).eq('org_id', orgId).is('read_at', null)
      }
      if (st.status === 'failed') {
        const rawError = JSON.stringify({ error: st.errors?.[0] ?? {} })
        const kind = classifyMetaError(rawError)

        // Achado real 2026-09-28: diferente da rejeição SÍNCRONA que
        // send-whatsapp/index.ts já trata (Meta recusa a própria chamada de
        // envio, sem gerar wamid), aqui a Meta ACEITOU a mensagem (wamid
        // existe) e recusou depois, de forma assíncrona -- exatamente o que
        // aconteceu no teste real de template pago desta sessão. Sem este
        // branch, cada envio pago falharia em silêncio um por um
        // (status='falhou' comum, sem pausa nem aviso) em vez de proteger o
        // resto da campanha no primeiro sinal, como o Bloco 9 pretendia.
        if (kind === 'billing_not_configured') {
          // Achado silent-failure-hunter 2026-09-30: os 2 selects abaixo não
          // destructuravam `error` -- se qualquer um falhasse (erro
          // transitório de rede/DB), recipient/campaign ficavam `undefined`,
          // o `if` seguinte simplesmente não entrava, e
          // pauseCampaignForMetaBilling nunca era chamado, SEM NENHUM log
          // indicando que o sinal de billing foi perdido. A campanha
          // continuaria batendo no mesmo erro de billing recipient por
          // recipient, sem proteção nem aviso. Logar explicitamente aqui é o
          // que torna essa falha diagnosticável -- distinto de "recipient
          // não encontrado" (não é erro, é esperado quando o envio não veio
          // de campanha) vs. "erro real ao consultar" (merece alarme).
          const { data: recipient, error: recipientError } = await supabase
            .from('campaign_recipients')
            .select('id, campaign_id')
            .eq('wa_message_id', st.id).eq('org_id', orgId).eq('status', 'enviado')
            .maybeSingle()
          if (recipientError) {
            // wamid truncado de propósito: o id embute o telefone em base64 e o log não tem retenção.
            console.error(`[meta-whatsapp-webhook] falha ao buscar recipient pra avaliar pausa de billing (wamid=…${String(st.id).slice(-6)}): ${recipientError.message} -- pausa pode não ter sido aplicada`)
          }
          if (recipient) {
            const { data: campaign, error: campaignError } = await supabase
              .from('campaigns').select('id, name, status').eq('id', recipient.campaign_id).maybeSingle()
            if (campaignError) {
              console.error(`[meta-whatsapp-webhook] falha ao buscar campaign ${recipient.campaign_id} pra avaliar pausa de billing: ${campaignError.message} -- pausa pode não ter sido aplicada`)
            }
            // campaign.status !== 'pausada': evita pausar/notificar de novo
            // se outro item do mesmo batch (ou uma reentrega da Meta) já
            // pausou esta campanha por este mesmo motivo.
            if (campaign && campaign.status !== 'pausada') {
              const { data: inst } = await supabase.from('whatsapp_instances').select('name').eq('id', instanceId).maybeSingle()
              await pauseCampaignForMetaBilling(supabase, {
                recipientId: recipient.id,
                campaignId: campaign.id,
                orgId,
                campaignName: campaign.name,
                instanceName: inst?.name ?? 'desconhecida',
              })
            }
          }
        } else {
          await supabase.from('campaign_recipients')
            .update({ status: 'falhou', error_kind: kind, error_msg: st.errors?.[0]?.message ?? 'Falha reportada pela Meta' })
            .eq('wa_message_id', st.id).eq('org_id', orgId).eq('status', 'enviado')
          // .eq('status', 'enviado'): só transiciona recipients que ainda
          // estavam no estado "enviado, aguardando confirmação" -- nunca
          // reverte um recipient que já avançou pra 'abriu'/'clicou'
          // (engajamento real e observado não pode ser desfeito por um
          // 'failed' assíncrono/fora de ordem chegando depois).
        }
      }
    } catch (e) {
      await logError(supabase, { functionName: 'meta-whatsapp-webhook', error: e, orgId })
      console.error('[meta-whatsapp-webhook] falha ao processar status (ignorado):', e)
    }
  }
}
