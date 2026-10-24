// Tipos e erros compartilhados do gateway da API pública (api-v1).
//
// CONTRATO que todo módulo de rota (`_shared/api/routes/*.ts`) segue:
//   - exporta um array `RouteDef[]` montado com `defineRoute({...})`;
//   - o handler recebe um `ApiContext` e devolve um `ApiResult` (use os helpers
//     de `http.ts`: ok/created/accepted/noContent/list) OU lança `ApiError`;
//   - TODA query ao banco usa `ctx.sb` (service_role, bypassa RLS) e portanto
//     TEM QUE filtrar `.eq('org_id', ctx.orgId)` -- a isolação entre
//     organizações é responsabilidade do handler, não do banco, neste gateway;
//   - toda ação que consome cota/limite reusa o mesmo caminho da UI (RPC
//     atômica, Edge Function existente, trigger de banco) -- NUNCA um caminho
//     de escrita paralelo que pule a regra do plano.

// Fonte única dos escopos no TS. DEVE bater com o array literal de
// `api_token_allowed_scopes()` no banco -- há teste de paridade (parity.test.ts).
// NÃO aponte pra um número de migration fixo aqui: a função já foi reescrita várias
// vezes (571, 624, 626, 627...) e um número citado vira uma armadilha de
// `CREATE OR REPLACE FUNCTION` (CLAUDE.md) -- quem for tocar nela de novo deve ler a
// definição VIVA no banco (`pg_get_functiondef`) ou a migration mais recente que a
// toca, nunca confiar num número citado num comentário antigo.
export const API_SCOPES = [
  'leads:read', 'leads:write', 'leads:delete', 'leads:capture',
  'campaigns:read', 'campaigns:write', 'campaigns:send',
  'forms:read', 'forms:write', 'forms:submit',
  'pipeline:read', 'pipeline:write',
  'automations:read', 'automations:write',
  'groups:read', 'groups:write',
  'smartlists:read', 'smartlists:write',
  'tags:read', 'tags:write',
  'whatsapp:read',
  'email:read',
  'templates:read',
  'org:read',
  'analytics:read',
  'webhooks:manage',
] as const

export type ApiScope = typeof API_SCOPES[number]

/** Classe da rota pro rate limit por minuto (api_rate_limit_per_minute, migration 567). */
export type RouteClass = 'read' | 'write' | 'send'

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

// Os clientes supabase-js deste projeto são tipados como `any` nos helpers
// compartilhados (ReturnType<typeof createClient> resolve pra um generic
// incompatível com esm.sh) -- mesma convenção de subscription-guard.ts.
// deno-lint-ignore no-explicit-any
export type SupabaseLike = any

export interface AuditEntry {
  /** Sufixo do event_type: 'lead_created' vira 'api_lead_created' em org_activity_log. */
  action: string
  /** Nome legível da entidade afetada (nome do lead, da campanha...). */
  entityName?: string | null
  /** Metadados extras. token_id e request_id são adicionados pelo gateway. */
  metadata?: Record<string, unknown>
}

export interface ApiContext {
  readonly requestId: string
  readonly orgId: string
  /** Dono do token: toda ação é auditada e atribuída a este usuário. */
  readonly userId: string
  readonly tokenId: string
  readonly plan: string
  /** Escopos EFETIVOS (token ∩ permissões atuais do dono). */
  readonly scopes: ReadonlySet<string>
  /**
   * O dono do token pode EXPORTAR leads AGORA (`can_export_leads`, a mesma regra da
   * tela, avaliada a cada requisição). Rotas que devolvem leads em massa chamam
   * `assertCanExportLeads(ctx)`; sem isso a API seria um caminho mais largo que a UI.
   */
  readonly canExportLeads: boolean
  /** Cliente service_role. SEMPRE filtre por org_id. */
  readonly sb: SupabaseLike
  readonly req: Request
  readonly url: URL
  readonly params: Readonly<Record<string, string>>
  readonly query: URLSearchParams
  readonly idempotencyKey: string | null
  /**
   * Corpo JSON como OBJETO. Lê uma vez (teto de bytes real, não confia em
   * Content-Length) e cacheia. Corpo vazio -> {}. Não-objeto/JSON inválido ->
   * ApiError 400; corpo grande demais -> ApiError 413.
   */
  body(): Promise<Record<string, unknown>>
  /** Enfileira auditoria (org_activity_log atribuída ao dono do token). Só é gravada se o handler terminar 2xx. */
  audit(entry: AuditEntry): void
}

export interface ApiResult {
  status: number
  data: unknown
  meta?: Record<string, unknown>
  headers?: Record<string, string>
}

export interface RouteDef {
  method: HttpMethod
  /** Caminho sob /v1, com :params -- ex.: '/leads/:id/tags/:tag'. */
  path: string
  /** null = qualquer token válido (ex.: GET /me). */
  scope: ApiScope | null
  rateClass: RouteClass
  /** required = 400 sem Idempotency-Key; optional = honra se enviada. */
  idempotency: 'none' | 'optional' | 'required'
  /** Uma linha, em português, usada pela documentação. */
  summary: string
  handler: (ctx: ApiContext) => Promise<ApiResult>
}

/** Mantém `defineRoute` como o único jeito de montar rota (checa o shape em compile-time). */
export function defineRoute(route: RouteDef): RouteDef {
  return route
}

export type ApiErrorCode =
  | 'invalid_request'
  | 'unauthorized'
  | 'forbidden'
  | 'insufficient_scope'
  | 'subscription_inactive'
  | 'not_found'
  | 'method_not_allowed'
  | 'conflict'
  | 'duplicate_lead'
  | 'idempotency_key_required'
  | 'idempotency_key_reused'
  | 'idempotency_in_progress'
  | 'payload_too_large'
  | 'unprocessable'
  | 'rate_limited'
  | 'quota_exceeded'
  | 'plan_limit_reached'
  | 'upstream_error'
  | 'internal_error'

export class ApiError extends Error {
  readonly status: number
  readonly code: ApiErrorCode
  readonly details?: unknown
  readonly headers?: Record<string, string>

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    opts: { details?: unknown; headers?: Record<string, string> } = {},
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = opts.details
    this.headers = opts.headers
  }
}

/**
 * Trava das rotas que devolvem leads EM MASSA (listagens paginadas): na tela, quem
 * tem a exportação negada não baixa a base; pela API vale a mesma regra (migration
 * 579). Consulta de UM lead que o integrador já conhece não passa por aqui.
 */
export function assertCanExportLeads(ctx: Pick<ApiContext, 'canExportLeads' | 'scopes'>): void {
  if (!ctx.canExportLeads) {
    throw new ApiError(
      403,
      'forbidden',
      'O dono deste token não tem a permissão de exportar leads. Peça ao proprietário da conta para liberá-la em Configurações → Equipe.',
      { details: { required_permission: 'can_export_leads' } },
    )
  }
  // Menor privilégio (revisão 2026-10-03): quem lista leads em massa pelo escopo "vizinho" (groups:read, smartlists:read,
  // forms:read, campaigns:read) também precisa do `leads:read` -- senão um token de leitura de grupos pagina a base inteira.
  if (!ctx.scopes.has('leads:read')) throw errors.insufficientScope('leads:read')
}

// Atalhos pros erros mais comuns -- mensagens em português (o público é BR) e
// SEM vazar detalhe interno (nada de SQLERRM, stack ou nome de tabela).
export const errors = {
  invalid: (message: string, details?: unknown) =>
    new ApiError(400, 'invalid_request', message, { details }),
  notFound: (what = 'Recurso') =>
    new ApiError(404, 'not_found', `${what} não encontrado.`),
  forbidden: (message = 'Você não tem permissão para esta ação.') =>
    new ApiError(403, 'forbidden', message),
  /** Escopo exigido por UMA parte da rota (o gateway já checa o escopo da rota inteira). */
  insufficientScope: (scope: string) =>
    new ApiError(403, 'insufficient_scope', `Este token não tem o escopo necessário: ${scope}.`, {
      details: { required_scope: scope },
    }),
  conflict: (message: string, details?: unknown) =>
    new ApiError(409, 'conflict', message, { details }),
  unprocessable: (message: string, details?: unknown) =>
    new ApiError(422, 'unprocessable', message, { details }),
  quotaExceeded: (message: string, details?: unknown) =>
    new ApiError(402, 'quota_exceeded', message, { details }),
  planLimit: (message: string, details?: unknown) =>
    new ApiError(402, 'plan_limit_reached', message, { details }),
  upstream: (message = 'Falha ao processar a solicitação em um serviço interno. Tente novamente.') =>
    new ApiError(503, 'upstream_error', message),
}
