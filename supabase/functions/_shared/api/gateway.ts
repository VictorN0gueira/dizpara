// Pipeline do gateway da API pública (api-v1), com dependências injetadas pra
// ser testável sem rede: `api-v1/index.ts` só liga env + Deno.serve a isto.
//
// A ORDEM das etapas é a defesa -- cada uma só roda se a anterior passou, e as
// baratas vêm antes das que tocam o banco:
//   1. OPTIONS                     -> 204 (o gateway não emite CORS: a API é server-to-server.
//                                     Atenção: em api.dizpara.com o Kong responde o preflight antes daqui
//                                     com `*`, porque o app usa o mesmo host — ver docs/api/cloudflare-setup.md)
//   2. chave de borda (x-app-key)  -> 401  (só tráfego que passou pelo Cloudflare)
//   3. rota existe? método ok?     -> 404 / 405  (SEM tocar no banco)
//   4. Authorization: Bearer       -> 401  (formato conferido antes de ir ao banco)
//   5. validate_api_token          -> 401  (hash, revogação, expiração, dono ainda
//                                           na org e com permissão, escopo ∩ permissão atual)
//   6. assinatura ativa            -> 403  (mesmo bloqueio da UI)
//   7. rate limit (token + org)    -> 429
//   8. escopo da rota              -> 403
//   9. Idempotency-Key             -> 400/409/422 ou replay da resposta anterior
//  10. handler (service_role SEMPRE filtrando por org_id)
//  11. auditoria (org_activity_log atribuída ao dono do token) + idempotência
//
// Princípio inegociável: toda ação que consome cota/limite passa pelo MESMO
// caminho da UI (RPC atômica, Edge Function existente, trigger de banco). Ver
// types.ts.

import { logError } from '../log-error.ts'
import { authenticateToken, extractBearerToken, requireActiveSubscription, verifyEdgeKey } from './auth.ts'
import { flushAudit } from './effects.ts'
import { buildErrorResponse, buildResponse, newRequestId, parseJsonObject, readBodyText } from './http.ts'
import {
  beginIdempotency,
  completeIdempotency,
  hashRequest,
  parseIdempotencyKey,
  releaseIdempotency,
} from './idempotency.ts'
import { enforceRateLimit } from './rate-limit.ts'
import { type CompiledRoute, matchRoute } from './router.ts'
import { ApiError, type ApiContext, type ApiResult, type AuditEntry, type SupabaseLike } from './types.ts'

const MAX_URL_LENGTH = 4096
const ALLOW_HEADER = 'GET, POST, PUT, PATCH, DELETE, OPTIONS'

export interface GatewayDeps {
  /** Cliente service_role. */
  sb: SupabaseLike
  routes: CompiledRoute[]
  /** Valor esperado em `x-app-key` (API_EDGE_SECRET, injetado só pelo Cloudflare). Vazio = nega tudo. */
  appSecret: string
}

export function createGateway(deps: GatewayDeps): (req: Request) => Promise<Response> {
  const { sb, routes, appSecret } = deps

  return async function handle(req: Request): Promise<Response> {
    const requestId = newRequestId()
    const startedAt = Date.now()
    let rateHeaders: Record<string, string> = {}
    let orgId: string | undefined
    let routeLabel = 'unmatched'
    let response: Response

    try {
      const url = new URL(req.url)

      if (req.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: { Allow: ALLOW_HEADER, 'X-Request-Id': requestId } })
      }
      if (req.url.length > MAX_URL_LENGTH) {
        throw new ApiError(414, 'invalid_request', 'URL longa demais.')
      }

      verifyEdgeKey(req, appSecret)

      const match = matchRoute(routes, req.method, url.pathname)
      if (match.kind === 'not_found') {
        throw new ApiError(404, 'not_found', 'Rota não encontrada. Consulte a documentação da API.')
      }
      if (match.kind === 'method_not_allowed') {
        throw new ApiError(405, 'method_not_allowed', 'Método não permitido para esta rota.', {
          headers: { Allow: match.allow.join(', ') },
        })
      }
      const def = match.route.def
      routeLabel = `${def.method} ${def.path}`

      const token = extractBearerToken(req)
      const auth = await authenticateToken(sb, token)
      orgId = auth.orgId
      await requireActiveSubscription(sb, auth.orgId)

      rateHeaders = await enforceRateLimit(sb, {
        tokenId: auth.tokenId,
        orgId: auth.orgId,
        plan: auth.plan,
        routeClass: def.rateClass,
      })

      if (def.scope && !auth.scopes.has(def.scope)) {
        throw new ApiError(403, 'insufficient_scope', `Este token não tem o escopo necessário: ${def.scope}.`, {
          details: { required_scope: def.scope },
        })
      }

      // ── corpo + idempotência ────────────────────────────────────────────
      const idemKey = parseIdempotencyKey(req)
      if (def.idempotency === 'required' && !idemKey) {
        throw new ApiError(
          400,
          'idempotency_key_required',
          'Esta rota exige o header Idempotency-Key (um valor único por operação, ex.: um UUID). Ele evita cobrança em dobro se a requisição for repetida.',
        )
      }

      const hasBody = req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH'
      const rawBody = hasBody ? await readBodyText(req) : ''
      let parsedBody: Record<string, unknown> | null = null

      const useIdempotency = idemKey !== null && def.idempotency !== 'none'
      if (useIdempotency) {
        const hash = await hashRequest(req.method, url.pathname + url.search, rawBody)
        const begin = await beginIdempotency(sb, auth.orgId, idemKey!, req.method, url.pathname + url.search, hash)
        if (begin.state === 'replay') {
          return buildResponse(begin.result, requestId, rateHeaders)
        }
      }

      // ── handler ─────────────────────────────────────────────────────────
      const auditEntries: AuditEntry[] = []
      const ctx: ApiContext = {
        requestId,
        orgId: auth.orgId,
        userId: auth.userId,
        tokenId: auth.tokenId,
        plan: auth.plan,
        scopes: auth.scopes,
        canExportLeads: auth.canExportLeads,
        sb,
        req,
        url,
        params: match.params,
        query: url.searchParams,
        idempotencyKey: idemKey,
        body: () => {
          parsedBody ??= parseJsonObject(rawBody)
          return Promise.resolve(parsedBody)
        },
        audit: (entry) => {
          auditEntries.push(entry)
        },
      }

      let result: ApiResult
      try {
        result = await def.handler(ctx)
      } catch (e) {
        if (useIdempotency) await releaseIdempotency(sb, auth.orgId, idemKey!)
        throw e
      }

      const success = result.status >= 200 && result.status < 300
      if (success) {
        await flushAudit(sb, {
          orgId: auth.orgId,
          userId: auth.userId,
          tokenId: auth.tokenId,
          requestId,
          entries: auditEntries,
        })
        if (useIdempotency) await completeIdempotency(sb, auth.orgId, idemKey!, result)
      } else if (useIdempotency) {
        await releaseIdempotency(sb, auth.orgId, idemKey!)
      }

      response = buildResponse(result, requestId, rateHeaders)
    } catch (e) {
      if (e instanceof ApiError) {
        response = buildErrorResponse(e, requestId, rateHeaders)
      } else {
        // Falha inesperada: detalhe vai pro log da plataforma (platform_error_log),
        // o cliente só recebe o request_id pra correlacionar com o suporte.
        console.error('[api-v1] erro inesperado:', e)
        await logError(sb, {
          functionName: 'api-v1',
          error: e,
          orgId,
          context: { request_id: requestId, route: routeLabel, method: req.method },
        })
        response = buildErrorResponse(
          new ApiError(500, 'internal_error', 'Erro interno. Se persistir, informe o request_id ao suporte.'),
          requestId,
          rateHeaders,
        )
      }
    }

    // Observabilidade barata: só o que pede atenção (5xx e 429), nunca corpo nem token.
    if (response.status >= 500 || response.status === 429) {
      console.warn(JSON.stringify({
        src: 'api-v1', request_id: requestId, route: routeLabel, status: response.status,
        org_id: orgId ?? null, ms: Date.now() - startedAt,
      }))
    }
    return response
  }
}
