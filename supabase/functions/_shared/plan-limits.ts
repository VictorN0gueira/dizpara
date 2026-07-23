// Limites de Fluxos PLUS por plano.
// IMPORTANTE: manter em sync com:
//   - migration 230_flow_automations_plan_limit.sql
//   - src/contexts/OrgContext.tsx FLOW_AUTOMATIONS_LIMITS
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
//   - src/contexts/OrgContext.tsx WHATSAPP_CAMPAIGN_LIMITS
export const WHATSAPP_CAMPAIGN_LIMITS: Record<string, number> = {
  basico: 0,
  inicial: 50,
  pro: 150,
  business: 250,
}
