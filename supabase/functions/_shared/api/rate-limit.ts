// Rate limit do gateway da API pública: por token+classe de rota E teto agregado
// da organização (fixed window de 60s, contadores em rate_limit_counters).
//
// Os números por plano/classe vivem SÓ no banco (`api_rate_limit_per_minute`,
// migration 567) -- aqui só se lê, com cache curto por isolate, pra um ajuste
// de limites nunca ficar dessincronizado entre SQL e TypeScript.

import { ApiError, type RouteClass, type SupabaseLike } from './types.ts'

const WINDOW_SECONDS = 60
const LIMIT_CACHE_TTL_MS = 10 * 60 * 1000
const limitCache = new Map<string, { value: number; at: number }>()

const CLASS_LABEL: Record<RouteClass, string> = {
  read: 'leitura',
  write: 'escrita',
  send: 'envio',
}

async function limitFor(sb: SupabaseLike, plan: string, routeClass: RouteClass | 'org'): Promise<number> {
  const key = `${plan}:${routeClass}`
  const hit = limitCache.get(key)
  if (hit && Date.now() - hit.at < LIMIT_CACHE_TTL_MS) return hit.value
  const { data, error } = await sb.rpc('api_rate_limit_per_minute', { p_plan: plan, p_route_class: routeClass })
  if (error || typeof data !== 'number' || data < 1) {
    console.error('[api-v1] api_rate_limit_per_minute falhou:', error?.message ?? `valor inválido: ${data}`)
    throw new ApiError(503, 'internal_error', 'Não foi possível verificar o limite de uso agora. Tente novamente.')
  }
  limitCache.set(key, { value: data, at: Date.now() })
  return data
}

/** Limites por minuto do plano (usado por GET /me, pro integrador se auto-regular). */
export async function getPlanRateLimits(sb: SupabaseLike, plan: string): Promise<Record<RouteClass | 'org', number>> {
  const [read, write, send, org] = await Promise.all([
    limitFor(sb, plan, 'read'),
    limitFor(sb, plan, 'write'),
    limitFor(sb, plan, 'send'),
    limitFor(sb, plan, 'org'),
  ])
  return { read, write, send, org }
}

/**
 * Consome 1 unidade do orçamento do token (na classe da rota) e, se o token
 * passou, 1 do teto agregado da org. Devolve os headers X-RateLimit-* da
 * resposta; estourou -> ApiError 429 com Retry-After.
 * Falha fechada: se o contador não responde, a requisição não passa.
 */
export async function enforceRateLimit(
  sb: SupabaseLike,
  args: { tokenId: string; orgId: string; plan: string; routeClass: RouteClass },
): Promise<Record<string, string>> {
  const [tokenMax, orgMax] = await Promise.all([
    limitFor(sb, args.plan, args.routeClass),
    limitFor(sb, args.plan, 'org'),
  ])

  const { data, error } = await sb.rpc('api_check_rate_limits', {
    p_token_key: `api:t:${args.tokenId}:${args.routeClass}`,
    p_token_max: tokenMax,
    p_org_key: `api:o:${args.orgId}`,
    p_org_max: orgMax,
    p_window_seconds: WINDOW_SECONDS,
  })
  const row = Array.isArray(data) ? data[0] : data
  if (error || !row) {
    console.error('[api-v1] api_check_rate_limits falhou:', error?.message ?? 'sem retorno')
    throw new ApiError(503, 'internal_error', 'Não foi possível verificar o limite de uso agora. Tente novamente.')
  }

  const headers = {
    'X-RateLimit-Limit': String(row.limit_value),
    'X-RateLimit-Remaining': String(row.remaining),
    'X-RateLimit-Reset': String(row.reset_in_seconds),
  }
  if (row.allowed) return headers

  const byOrg = row.limited_by === 'org'
  throw new ApiError(
    429,
    'rate_limited',
    byOrg
      ? `Limite agregado da organização atingido (${row.limit_value} requisições por minuto). Aguarde ${row.reset_in_seconds}s.`
      : `Limite de ${row.limit_value} requisições de ${CLASS_LABEL[args.routeClass]} por minuto atingido para este token. Aguarde ${row.reset_in_seconds}s.`,
    {
      details: { limited_by: byOrg ? 'organization' : 'token', retry_after_seconds: row.reset_in_seconds },
      headers: { ...headers, 'Retry-After': String(row.reset_in_seconds) },
    },
  )
}
