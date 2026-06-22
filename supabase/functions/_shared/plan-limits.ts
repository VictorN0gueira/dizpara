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
