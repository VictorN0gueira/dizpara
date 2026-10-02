import type { DbOrganization, Plan } from '@/shared/types/database'

// Limites da API pública por plano. TODOS são espelhos manuais de regras que
// vivem no banco -- cada um tem teste de paridade (__tests__/parity.test.ts)
// pra uma mudança de plano não deixar esta tela mostrando número antigo (mesma
// classe de bug do "preço duplicado em 6 lugares" do CLAUDE.md).

/** plan_resource_limit('api_tokens'), migration 566. Conta tokens ATIVOS (não revogados/expirados). */
export const API_TOKEN_LIMITS: Record<Plan, number> = { basico: 1, inicial: 2, pro: 5, business: 20 }

/** plan_resource_limit('api_webhook_endpoints'), migration 566. Conta TODOS os endpoints (ativo, pausado, desativado). */
export const API_WEBHOOK_ENDPOINT_LIMITS: Record<Plan, number> = { basico: 1, inicial: 3, pro: 10, business: 25 }

export type RateClass = 'read' | 'write' | 'send'

/** api_rate_limit_per_minute(), migration 567 -- requisições por minuto, POR TOKEN. */
export const API_RATE_LIMITS: Record<RateClass | 'org', Record<Plan, number>> = {
  read: { basico: 30, inicial: 60, pro: 300, business: 1000 },
  write: { basico: 15, inicial: 30, pro: 120, business: 400 },
  send: { basico: 5, inicial: 10, pro: 30, business: 100 },
  // Teto agregado de TODOS os tokens da organização somados.
  org: { basico: 60, inicial: 120, pro: 600, business: 2000 },
}

export const RATE_CLASS_LABELS: Record<RateClass, string> = {
  read: 'Leitura',
  write: 'Escrita',
  send: 'Envio',
}

export const RATE_CLASS_HINTS: Record<RateClass, string> = {
  read: 'Consultas (GET).',
  write: 'Criação e alteração de dados.',
  send: 'Disparos e ações que geram envio de mensagens ou consumo de cota.',
}

export const PLAN_ORDER: readonly Plan[] = ['basico', 'inicial', 'pro', 'business']

export interface ApiLimits {
  tokens: number
  webhookEndpoints: number
}

type OrgWithApiOverrides = Pick<DbOrganization, 'plan'> & {
  api_tokens_limit?: number | null
  api_webhook_endpoints_limit?: number | null
}

/**
 * Limite EFETIVO da organização: o override por org (colunas
 * `organizations.api_tokens_limit` / `api_webhook_endpoints_limit`, migration
 * 566 -- plano Business "sob medida") quando definido, senão o padrão do plano.
 * As colunas chegam em runtime via get_my_org_context() (to_jsonb(o) devolve a
 * linha inteira) mas ainda não estão no tipo DbOrganization -- por isso o
 * estreitamento local, no mesmo estilo de OrgContext para `leads_stored`.
 */
export function resolveApiLimits(org: OrgWithApiOverrides | null, plan: Plan): ApiLimits {
  return {
    tokens: org?.api_tokens_limit ?? API_TOKEN_LIMITS[plan],
    webhookEndpoints: org?.api_webhook_endpoints_limit ?? API_WEBHOOK_ENDPOINT_LIMITS[plan],
  }
}
