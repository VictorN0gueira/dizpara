// supabase/functions/_shared/campaign-template-resume.ts
//
// Bloco 6a (Fase 3), Task 7: retoma (ou marca indisponível) campanhas
// pausadas esperando UM template específico mudar de status -- extraído do
// loop inline que a Task 6 escreveu em auto-resume-campaigns/index.ts pra
// ser compartilhado com o fast-path do webhook
// (meta-whatsapp-webhook/template-status-update.ts). Os dois call sites
// resolvem o status REAL do template de formas diferentes (auto-resume
// consulta o banco pra cada template distinto entre as campanhas pendentes;
// o webhook já sabe o status novo, é literalmente o evento que chegou) e
// passam pra esta função, que só cuida da parte comum: encontrar as
// campanhas esperando, e agir.
//
// 'approved' retoma automaticamente (claim atômico + dispara o próximo lote,
// mesmo padrão de invocação HTTP interna já usado pelos outros triggers de
// auto-resume-campaigns). Qualquer status "final" que não seja aprovação
// (rejected/paused/disabled) marca pause_reason='template_unavailable' --
// exige ação humana, nunca retoma sozinho (Task 6, Passo 3, cuida do
// lembrete periódico pra esse estado). 'pending'/'draft' (ou status
// desconhecido) não fazem nada -- a campanha continua esperando.
import { logCampaignEvent } from './campaign-events.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

const FINAL_UNAVAILABLE_STATUSES = new Set(['rejected', 'paused', 'disabled'])

interface WaitingCampaignRow {
  id: string
  org_id: string
  name: string
  channel: string
  next_batch_step_id: string | null
}

async function dispatchNextBatch(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  campaign: WaitingCampaignRow,
): Promise<boolean> {
  let channel = campaign.channel
  if (campaign.next_batch_step_id) {
    const { data: stepRow } = await supabase
      .from('campaign_steps').select('channel').eq('id', campaign.next_batch_step_id).single()
    if (stepRow?.channel) channel = stepRow.channel
  }
  const fn = channel === 'email' ? 'send-email' : 'send-whatsapp'
  const body: Record<string, string> = { campaign_id: campaign.id }
  if (campaign.next_batch_step_id) body.step_id = campaign.next_batch_step_id
  const res = await fetch(`${SUPABASE_URL}/functions/v1/${fn}`, {
    method: 'POST',
    signal: AbortSignal.timeout(20_000),
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${SERVICE_KEY}` },
    body: JSON.stringify(body),
  }).catch(() => null)
  return res?.ok ?? false
}

export async function resumeCampaignsWaitingForTemplate(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  templateId: string,
  newStatus: string,
): Promise<void> {
  const isApproved = newStatus === 'approved'
  const isFinalUnavailable = FINAL_UNAVAILABLE_STATUSES.has(newStatus)
  if (!isApproved && !isFinalUnavailable) {
    return // pending/draft/status desconhecido -- nada muda, a campanha continua esperando
  }

  const { data: waitingCampaigns } = await supabase
    .from('campaigns')
    .select('id, org_id, name, channel, next_batch_step_id')
    .eq('status', 'pausada')
    .eq('pause_reason', 'template_pending')
    .eq('whatsapp_template_id', templateId)

  for (const c of (waitingCampaigns ?? []) as WaitingCampaignRow[]) {
    try {
      if (isApproved) {
        const { data: claimed } = await supabase
          .from('campaigns')
          .update({ status: 'enviando', pause_reason: null })
          .eq('id', c.id)
          .eq('status', 'pausada')
          .eq('pause_reason', 'template_pending')
          .select('id')
          .maybeSingle()
        if (!claimed) continue // outra instância (cron ou webhook) já pegou esta campanha

        const dispatched = await dispatchNextBatch(supabase, c)
        console.log(`[campaign-template-resume] template ${templateId} aprovado -- campanha=${c.id} retomada=${dispatched}`)
      } else {
        const { data: claimed } = await supabase
          .from('campaigns')
          .update({ pause_reason: 'template_unavailable' })
          .eq('id', c.id)
          .eq('status', 'pausada')
          .eq('pause_reason', 'template_pending')
          .select('id')
          .maybeSingle()
        if (!claimed) continue

        await logCampaignEvent(supabase, {
          campaignId: c.id, orgId: c.org_id, eventType: 'paused_template_unavailable', severity: 'warning',
          metadata: { template_id: templateId, template_status: newStatus },
        })
        await supabase.from('notifications').insert({
          org_id: c.org_id,
          title: `Campanha "${c.name}" pausada — template indisponível`,
          body: 'O template vinculado a esta campanha não está mais disponível (rejeitado, pausado ou desativado). Corrija o template ou desvincule-o da campanha antes de usar "Retomar".',
          type: 'warning',
          link: `/campaigns/${c.id}`,
        })
      }
    } catch (e) {
      console.error(`[campaign-template-resume] falha ao processar campanha ${c.id} (template=${templateId}, status=${newStatus}):`, e instanceof Error ? e.message : String(e))
    }
  }
}
