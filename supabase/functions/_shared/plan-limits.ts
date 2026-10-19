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

// Enriquecimento de leads pelo site: leituras por mês e por plano (usado nos e-mails de compra e troca de plano).
// IMPORTANTE: manter em sync com (travado por plan-limits-enrichment.test.ts, que lê os dois):
//   - migration 605_lead_site_enrichment.sql (plan_resource_limit, 'lead_enrichment_monthly')
//   - src/shared/lib/siteEnrichment.ts SITE_ENRICH_LIMITS
// Business tem valor FIXO (30.000): não existe ajuste por organização para esta cota.
export const LEAD_ENRICHMENT_LIMITS: Record<string, number> = {
  basico: 400,
  inicial: 900,
  pro: 2600,
  business: 30000,
}

// Quando o recurso abre para TODOS os clientes (vigência do texto legal 2026-10e-accept). Mesma data de
// src/shared/lib/siteEnrichment.ts SITE_ENRICH_OPENS_AT e de site_enrich_config.effective_at (banco) — nada as sincroniza sozinho.
export const SITE_ENRICH_OPENS_AT = '2026-11-12T00:00:00-03:00'

export function isSiteEnrichOpen(nowMs: number = Date.now()): boolean {
  return nowMs >= Date.parse(SITE_ENRICH_OPENS_AT)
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

// Total de conexões WhatsApp por plano (qualquer combinação de provider --
// migration 535 removeu o sub-limite separado por tipo 'meta_official' que
// existia aqui; "pro" subiu de 3 para 5 na mesma migration).
// IMPORTANTE: manter em sync com:
//   - migration 535_remove_official_whatsapp_instance_type_restriction.sql (plan_resource_limit, whatsapp_instances)
//   - src/app/providers/OrgContext.tsx WHATSAPP_LIMITS
export const WHATSAPP_INSTANCE_LIMITS: Record<string, number> = {
  basico: 0,
  inicial: 2,
  pro: 5,
  business: 5,
}

// Templates aprovados/importados do canal oficial (whatsapp_templates),
// contados por ORG (não por conta Meta) -- decisão do plano macro da Fase 3.
// IMPORTANTE: manter em sync com:
//   - src/app/providers/OrgContext.tsx TEMPLATE_LIMITS
// Achado real (Bloco 4a, 2026-09-25): ao contrário dos limites acima, este
// NÃO tem nenhum trigger de banco (`enforce_..._limit`) fazendo cumprir --
// hoje só existe o botão "+ Novo template" desabilitado no frontend
// (WhatsAppTemplates.tsx, cosmético) e, a partir deste bloco, a checagem em
// handleSync (manage-whatsapp-templates/index.ts) antes de importar
// templates novos da Meta. `handleCreate`/`handleSubmit` continuam sem
// checagem própria de limite -- fora do escopo deste bloco (backend do
// estúdio); considerar fechar esse gap num bloco de hardening futuro.
export const TEMPLATE_LIMITS: Record<string, number> = {
  basico: 0,
  inicial: 10,
  pro: 30,
  business: 100,
}

// Automações (triggers clássicos + Fluxos PLUS) que usam uma conexão
// oficial — cada motor conta SEPARADAMENTE contra este mesmo teto (nunca
// somado). IMPORTANTE: manter em sync com:
//   - migration 524_official_whatsapp_plan_limits.sql (plan_resource_limit, official_automations)
//   - src/app/providers/OrgContext.tsx OFFICIAL_AUTOMATION_LIMITS
export const OFFICIAL_AUTOMATION_LIMITS: Record<string, number> = {
  basico: 0,
  inicial: 2,
  pro: 5,
  business: 15,
}

// Limite de conexões MCP ativas por org. Sincronizar com plan_resource_limit() (migration 613).
// Mesmo estilo das constantes acima (Record<string, number>); basico fica 0 (sem conexão MCP).
export const MCP_CONNECTIONS_LIMITS: Record<string, number> = {
  basico: 0,
  inicial: 1,
  pro: 3,
  business: 10,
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

// Desativa automações (triggers clássicos + Fluxos PLUS) que usam conexão
// oficial (meta_official) acima do novo limite do plano. Cada motor tem seu
// PRÓPRIO contador (migration 524: enforce_official_automations_limit /
// enforce_official_flow_automations_limit já tratam assim) -- esta função
// trata os 2 como pools SEPARADOS, nunca soma antes de comparar com o
// limite. Mesmo padrão de disableExcessFlows: desativa os MAIS RECENTES
// primeiro (nunca deleta).
//
// ARMADILHA (mesma da migration 524): nunca fazer cast pra uuid do campo
// instance_id vindo do JSON -- pode ser string vazia numa automação em
// rascunho. Comparar como texto via Set<string>.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function disableExcessOfficialAutomations(
  supabase: any,
  orgId: string,
  newPlan: string,
): Promise<void> {
  // Fallback `?? 1` (nunca `?? 0`): mesmo raciocínio de disableExcessFlows
  // logo acima -- um `newPlan` fora dos 4 valores conhecidos nunca deveria
  // acontecer nos 5 callers reais (stripe-webhook, admin-actions), mas se
  // acontecer (typo, plano novo ainda não mapeado aqui), falhar pro lado
  // conservador (permite 1) é muito mais seguro que desativar TODAS as
  // automações oficiais da org de uma vez -- achado LOW de consistência
  // entre as 3 funções deste arquivo, 2026-09-23.
  const limit = OFFICIAL_AUTOMATION_LIMITS[newPlan] ?? 1

  const { data: officialInstances } = await supabase
    .from('whatsapp_instances')
    .select('id')
    .eq('org_id', orgId)
    .eq('provider', 'meta_official')
  const officialInstanceIds = new Set((officialInstances ?? []).map((i: { id: string }) => i.id as string))
  if (officialInstanceIds.size === 0) return

  // Triggers clássicos -- mesma detecção de enforce_official_automations_limit.
  interface TriggerRow {
    id: string
    action_type?: string
    action_payload?: { instance_id?: string }
    actions?: { action_type?: string; action_payload?: { instance_id?: string } }[]
  }
  const { data: activeTriggers } = await supabase
    .from('triggers')
    .select('id, action_type, action_payload, actions')
    .eq('org_id', orgId)
    .eq('enabled', true)
    .order('created_at', { ascending: false })

  const usesOfficialTrigger = (t: TriggerRow): boolean => {
    if (t.action_type === 'send_whatsapp' && t.action_payload?.instance_id && officialInstanceIds.has(t.action_payload.instance_id)) return true
    return (t.actions ?? []).some((a) => a.action_type === 'send_whatsapp' && a.action_payload?.instance_id && officialInstanceIds.has(a.action_payload.instance_id))
  }
  const officialTriggers = ((activeTriggers ?? []) as TriggerRow[]).filter(usesOfficialTrigger)
  const excessTriggerCount = officialTriggers.length - limit
  if (excessTriggerCount > 0) {
    const toDisable = officialTriggers.slice(0, excessTriggerCount)
    const { error } = await supabase.from('triggers').update({ enabled: false }).in('id', toDisable.map((t) => t.id)).eq('org_id', orgId)
    if (error) console.error(`[disableExcessOfficialAutomations] falha ao desativar triggers excedentes (org ${orgId}):`, error)
    else console.log(`[disableExcessOfficialAutomations] ${excessTriggerCount} trigger(s) oficial(is) desativado(s) em ${orgId} (novo limite: ${limit})`)
  }

  // Fluxos PLUS -- mesma detecção de enforce_official_flow_automations_limit.
  interface FlowRow {
    id: string
    nodes?: { data?: { payload?: { instance_id?: string } } }[]
  }
  const { data: activeFlows } = await supabase
    .from('flow_automations')
    .select('id, nodes')
    .eq('org_id', orgId)
    .eq('enabled', true)
    .order('created_at', { ascending: false })

  const usesOfficialFlow = (f: FlowRow): boolean =>
    (f.nodes ?? []).some((n) => {
      const instanceId = n.data?.payload?.instance_id
      return !!instanceId && officialInstanceIds.has(instanceId)
    })
  const officialFlows = ((activeFlows ?? []) as FlowRow[]).filter(usesOfficialFlow)
  const excessFlowCount = officialFlows.length - limit
  if (excessFlowCount > 0) {
    const toDisable = officialFlows.slice(0, excessFlowCount)
    const { error } = await supabase.from('flow_automations').update({ enabled: false }).in('id', toDisable.map((f) => f.id)).eq('org_id', orgId)
    if (error) console.error(`[disableExcessOfficialAutomations] falha ao desativar flows excedentes (org ${orgId}):`, error)
    else console.log(`[disableExcessOfficialAutomations] ${excessFlowCount} fluxo(s) PLUS oficial(is) desativado(s) em ${orgId} (novo limite: ${limit})`)
  }
}

// Desconecta (nunca apaga) conexões WhatsApp acima do novo TOTAL do plano --
// qualquer provider, sem distinção de tipo (migration 535 removeu o
// sub-limite por tipo que esta função antes fechava só pro lado
// meta_official). A trigger `enforce_whatsapp_instance_limit` só bloqueia
// CRIAR uma conexão nova acima do limite; esta função fecha o outro lado do
// downgrade (conexões já existentes). Desconecta as MAIS RECENTES primeiro,
// mesma convenção de disableExcessFlows -- o cliente fica com a(s)
// conexão(ões) mais antiga(s) ainda ativa(s).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function disableExcessWhatsappInstances(
  supabase: any,
  orgId: string,
  newPlan: string,
): Promise<void> {
  // Mesmo fallback `?? 1` de disableExcessOfficialAutomations acima (ver
  // comentário lá) -- plano desconhecido nunca deveria chegar aqui, mas se
  // chegar, desconectar TODAS as conexões da org é pior que deixar 1.
  const limit = WHATSAPP_INSTANCE_LIMITS[newPlan] ?? 1
  const { data: connectedInstances } = await supabase
    .from('whatsapp_instances')
    .select('id')
    .eq('org_id', orgId)
    .eq('status', 'connected')
    .order('created_at', { ascending: false })

  const excessCount = (connectedInstances?.length ?? 0) - limit
  if (excessCount <= 0) return

  const toDisconnect = connectedInstances!.slice(0, excessCount)
  const { error } = await supabase
    .from('whatsapp_instances')
    .update({ status: 'disconnected', webhook_registered: false })
    .in('id', toDisconnect.map((i: { id: string }) => i.id))
    .eq('org_id', orgId)
  if (error) console.error(`[disableExcessWhatsappInstances] falha ao desconectar conexoes excedentes (org ${orgId}):`, error)
  else console.log(`[disableExcessWhatsappInstances] ${excessCount} conexao(oes) desconectada(s) em ${orgId} (novo limite: ${limit})`)
}
