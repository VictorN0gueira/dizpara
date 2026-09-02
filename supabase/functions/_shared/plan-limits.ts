// Limite de leads armazenados por plano.
// Fase 20.3: consolida 3 cópias idênticas (stripe-webhook, cancel-subscription,
// change-plan) que arriscavam dessincronia se um plano mudasse de valor.
// IMPORTANTE: manter em sync com migration 134 / plan_leads_limit() SQL.
export const PLAN_LIMITS: Record<string, number> = {
  basico: 200,
  inicial: 450,
  pro: 1300,
  business: 15000,
}

// Limites de Fluxos PLUS por plano.
// IMPORTANTE: manter em sync com:
//   - migration 230_flow_automations_plan_limit.sql
//   - src/app/providers/OrgContext.tsx FLOW_AUTOMATIONS_LIMITS
export const FLOW_AUTOMATIONS_LIMITS: Record<string, number> = {
  basico: 1,
  inicial: 5,
  pro: 10,
  business: 25,
}

// Campanhas de WhatsApp DISPARADAS por ciclo (não é nº de mensagens — cada
// campanha conta 1). Só WhatsApp; e-mail continua ilimitado.
// IMPORTANTE: manter em sync com:
//   - migration 279_whatsapp_campaign_quota.sql (whatsapp_campaign_limit_for_plan)
//   - src/app/providers/OrgContext.tsx WHATSAPP_CAMPAIGN_LIMITS
export const WHATSAPP_CAMPAIGN_LIMITS: Record<string, number> = {
  basico: 0,
  inicial: 50,
  pro: 150,
  business: 250,
}

// Recorrências de campanha ATIVAS (enabled=true; encerradas/pausadas não
// ocupam vaga).
// IMPORTANTE: manter em sync com:
//   - migration 452_campaign_schedules_plan_limit.sql
//   - src/app/providers/OrgContext.tsx CAMPAIGN_SCHEDULES_LIMITS
export const CAMPAIGN_SCHEDULES_LIMITS: Record<string, number> = {
  basico: 1,
  inicial: 3,
  pro: 10,
  business: 25,
}

// Desativa flows excedentes ao limite do novo plano. Usada em downgrade
// (webhook e ação administrativa), cancelamento e pausa de assinatura.
// WHERE org_id explícito — service_role bypassa RLS, isolamento manual obrigatório.
// Fase 28.4: extraída de stripe-webhook/index.ts pra `updateOrgPlan`
// (admin-actions) poder reusar a MESMA lógica em vez de duplicar — o
// downgrade manual pelo admin deixava flows/cota de WhatsApp do plano
// antigo ativos indefinidamente porque só tocava `organizations`.
//
// `supabase` tipado `any` de propósito: os dois callers (stripe-webhook,
// admin-actions) usam tipos concretos de SupabaseClient incompatíveis entre
// si na inferência do TS (mesmo gap sistêmico dos outros clients Supabase
// não tipados deste projeto — ver `deno check` de qualquer Edge Function).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function disableExcessFlows(
  supabase: any,
  orgId: string,
  newPlan: string,
): Promise<void> {
  const newFlowLimit = FLOW_AUTOMATIONS_LIMITS[newPlan] ?? 1
  const { data: activeFlows } = await supabase
    .from('flow_automations')
    .select('id')
    .eq('org_id', orgId)
    .eq('enabled', true)
    .order('created_at', { ascending: false })

  const excessCount = (activeFlows?.length ?? 0) - newFlowLimit
  if (excessCount <= 0) return

  const toDisable = activeFlows!.slice(0, excessCount)
  const { error: disableErr } = await supabase
    .from('flow_automations')
    .update({ enabled: false })
    .in('id', toDisable.map((f: { id: string }) => f.id))
    .eq('org_id', orgId)
  if (disableErr) {
    console.error(`[disableExcessFlows] falha ao desativar flows excedentes (org ${orgId}):`, disableErr)
  } else {
    console.log(`[disableExcessFlows] ${excessCount} flow(s) desativados em ${orgId} (novo limite: ${newFlowLimit})`)
  }
}
