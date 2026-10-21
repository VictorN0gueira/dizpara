// Pipeline do gateway MCP (mcp-v1): a MESMA cadeia de segurança da API pública
// (_shared/api/gateway.ts), seguida de despacho JSON-RPC 2.0. Dependências injetadas pra ser
// testável sem rede: `mcp-v1/index.ts` só liga env + Deno.serve a isto.
//
// ORDEM (cada etapa só roda se a anterior passou; as baratas vêm antes das que tocam o banco):
//   0. (boot, createMcpGateway) catálogo de tools x rotas vivas: escopo/classe/idempotência têm que
//      bater (resolveToolRoutes) -- divergência derruba o worker, nunca autoriza pelo catálogo velho
//   1. OPTIONS                          -> 204 (path OAuth/.well-known: CORS de verdade, ver
//                                           handleOAuthPreflight; resto do gateway: só Allow, sem
//                                           CORS -- cliente MCP normal não é navegador)
//   2. chave de borda (x-app-key)       -> 401 (inclusive pra OAuth: é proteção de ORIGEM, não
//                                           específica de Bearer)
//   2.5. path OAuth/.well-known (_shared/mcp/oauth.ts, Plano 3/N) -> desvia AQUI do pipeline
//                                           JSON-RPC inteiro, ANTES do Origin check (achado
//                                           Important #1 da revisão final de segurança do Plano
//                                           3/N: estes 6 paths são, por desenho, alvo de clientes
//                                           de TERCEIROS via navegador -- NUNCA passam por
//                                           assertAllowedOrigin) -- DCR, authorize, token, revoke
//                                           e os dois documentos .well-known fazem a própria
//                                           validação de método/corpo
//   3. Origin, SÓ se presente, SÓ fora de OAuth -> 403 fora das origens do app (sem o header passa:
//                                           é o normal de um cliente MCP servidor-a-servidor)
//   4. método HTTP != POST              -> 405, sem tocar o banco (GET é a sonda de stream SSE do
//                                           transporte Streamable HTTP; este servidor não oferece stream)
//   5. Bearer dzp_mcp_ + validate_api_token(kind='mcp') -> 401/402 (token de API REST nega igual a inválido)
//   6. assinatura ativa                 -> 403
//   7. mcp_enabled_for(org)             -> 403 (a CADA requisição: desligar o MCP vale na hora)
//   8. corpo (teto real de bytes)       -> 413, que também gasta 1 unidade 'read' de rate limit
//   9. envelope JSON-RPC + resolução da tool chamada (puro, sem banco)
//  10. rate limit: UMA unidade por requisição, na classe da tool (tools/call resolvido) ou 'read'
//  11. despacho; tools/call: escopo -> idempotência -> handler REST -> auditoria + idempotência
//
// FRONTEIRA HTTP x JSON-RPC (Review Focus #1 do plano 2026-10-19-mcp-server-plan-2-gateway):
//   - erro ANTES de identificar a tool (etapas 2-8, e o rate limit de quem não é um tools/call
//     resolvido) é resposta HTTP pura, com o envelope de erro da API REST (buildErrorResponse);
//   - violação de protocolo (JSON inválido, envelope inválido, método desconhecido, tools/call sem
//     name/arguments válidos, tool inexistente) é `error` JSON-RPC dentro de HTTP 200;
//   - QUALQUER falha de uma tool já identificada (rate limit da classe dela, escopo, idempotência,
//     ApiError ou erro inesperado do handler) é `result.isError: true` dentro de HTTP 200. Um
//     403/429/500 HTTP cru num tools/call vira "falha de transporte" no cliente MCP (Claude Code),
//     que não mostra ao usuário por que a tool falhou.
//
// Princípio inegociável: tools/call chama o MESMO `def.handler(ctx)` da rota REST (cota, travas,
// isolamento por org e auditoria saem de graça) -- nenhum motor paralelo de regra de negócio.

import { logError } from '../log-error.ts'
import {
  type AuthenticatedToken,
  authenticateToken,
  extractBearerToken,
  requireActiveSubscription,
  type TokenKind,
  verifyEdgeKey,
} from '../api/auth.ts'
import { flushAudit } from '../api/effects.ts'
import { buildErrorResponse, newRequestId, parseJsonObject, readBodyText } from '../api/http.ts'
import { beginIdempotency, completeIdempotency, hashRequest, releaseIdempotency } from '../api/idempotency.ts'
import { enforceRateLimit } from '../api/rate-limit.ts'
import { type CompiledRoute, matchRoute } from '../api/router.ts'
import { ApiError, type ApiResult, type AuditEntry, errors, type RouteDef, type SupabaseLike } from '../api/types.ts'
import {
  buildSyntheticContext,
  canonicalJson,
  deriveIdempotencyKey,
  findTool,
  isValidIdempotencyKey,
  resolveToolRoutes,
  toolAnnotations,
  visibleTools,
} from './dispatch.ts'
import { handleOAuthPreflight, handleOAuthRoute, isOAuthPath } from './oauth.ts'
import {
  type CallToolResult,
  INVALID_PARAMS,
  jsonRpcError,
  JsonRpcProtocolError,
  type JsonRpcRequest,
  jsonRpcResult,
  MCP_PROTOCOL_VERSION,
  METHOD_NOT_FOUND,
  parseJsonRpcRequest,
  toolErrorFromApiError,
  toolErrorInternal,
  toolSuccess,
} from './jsonrpc.ts'
import type { McpToolDef } from './tools.generated.ts'

const FUNCTION_NAME = 'mcp-v1'
// O tipo de credencial que ESTE gateway aceita: formato dzp_mcp_ e kind='mcp' no banco.
const TOKEN_KIND: TokenKind = 'mcp'
const ALLOW_HEADER = 'POST, OPTIONS'
const MCP_DISABLED_MESSAGE = 'Conexões MCP não estão disponíveis para esta organização no momento.'
const SERVER_INFO = { name: 'dizpara', version: '1.0.0' }
const MAX_LABEL_LENGTH = 64

// "Método" com que a idempotência do MCP é gravada em api_idempotency_keys (o mesmo rótulo de
// deriveIdempotencyKey): uma chave reaproveitada entre REST e MCP cai em 'mismatch' (422).
const IDEMPOTENCY_METHOD = 'MCP'

// Cópia de BASE_HEADERS de _shared/api/http.ts (privado lá; o arquivo fica inalterado). Não dá
// pra usar buildResponse: ele monta o envelope {data,error,meta} da API REST, não o JSON-RPC.
const JSON_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
}

export interface McpGatewayDeps {
  /** Cliente service_role. */
  sb: SupabaseLike
  /** A MESMA tabela compilada da API REST: tools/call executa o handler REST, nunca um motor paralelo. */
  routes: CompiledRoute[]
  tools: McpToolDef[]
  /** Valor esperado em `x-app-key` (MCP_EDGE_SECRET, próprio do MCP). Vazio = nega tudo. */
  appSecret: string
  /**
   * URI canônica deste servidor MCP (RFC 8707 `resource`; RFC 8414/9728 `issuer`/`resource` dos
   * documentos `.well-known`). Vem de `MCP_BASE_URL` em `mcp-v1/index.ts` (Task 4 do plano
   * 2026-10-21-mcp-server-plan-3-oauth.md) -- até a Fase 8 (mcp.dizpara.com) existir, é a própria
   * URL da Edge Function usada em teste/produção direta-à-origem.
   */
  mcpBaseUrl: string
  /** Relógio da janela da chave de idempotência derivada (deriveIdempotencyKey). Só teste injeta. */
  now?: () => number
}

/** Deps + o que é resolvido UMA vez na construção (boot do worker), nunca por requisição. */
interface McpRuntime extends McpGatewayDeps {
  /** tool.name -> RouteDef viva, já conferida contra o catálogo (resolveToolRoutes). */
  toolRoutes: ReadonlyMap<string, RouteDef>
  now: () => number
}

type JsonRpcBody = Record<string, unknown>

interface ToolTarget {
  tool: McpToolDef
  args: Record<string, unknown>
}

type Envelope = { rpc: JsonRpcRequest; protocolError: null } | { rpc: null; protocolError: JsonRpcProtocolError }

type ToolResolution = { target: ToolTarget; invalid: null } | { target: null; invalid: string }

/** UMA requisição: id de correlação + o que foi pedido e como terminou. Só observabilidade (sem corpo nem token). */
interface Trace {
  requestId: string
  orgId?: string
  label: string
  /**
   * Status do ApiError (500 pra erro inesperado) que virou `isError` num tools/call. Essa falha
   * viaja dentro de HTTP 200, então o log de atenção (429/5xx) olha isto além do status HTTP --
   * senão um 503/429 de tool nunca apareceria no log, ao contrário do mesmo erro na API REST.
   */
  toolErrorStatus?: number
}

/**
 * Origens de NAVEGADOR aceitas (as do app, as mesmas de _shared/cors.ts sem o localhost de
 * desenvolvimento -- teste de paridade em gateway.test.ts). Cliente MCP de verdade (Claude Code,
 * Claude.ai, Cursor, n8n) chama servidor-a-servidor e NÃO manda `Origin`: requisição sem o header
 * passa intocada. Com o header, só uma origem do app passa -- defesa barata contra uma página
 * qualquer usando o navegador da vítima (checklist de transporte do spec 2026-10-18-mcp-server-design).
 */
const ALLOWED_BROWSER_ORIGINS: ReadonlySet<string> = new Set([
  'https://dizpara.com',
  'https://www.dizpara.com',
  'https://dizpara.com.br',
  'https://www.dizpara.com.br',
  'https://app.dizpara.com',
])

/**
 * Lança na CONSTRUÇÃO (mcp-v1/index.ts chama no boot, junto de compileRoutes) se o catálogo de
 * tools divergir da tabela de rotas viva -- ver resolveToolRoutes. Nunca em runtime de request.
 */
export function createMcpGateway(deps: McpGatewayDeps): (req: Request) => Promise<Response> {
  const runtime: McpRuntime = {
    ...deps,
    toolRoutes: resolveToolRoutes(deps.tools, deps.routes),
    now: deps.now ?? Date.now,
  }
  const { sb, appSecret } = runtime

  return async function handle(req: Request): Promise<Response> {
    const startedAt = Date.now()
    const trace: Trace = { requestId: newRequestId(), label: 'pre-jsonrpc' }
    let response: Response

    try {
      const url = new URL(req.url)
      const oauthRoute = isOAuthPath(url.pathname)

      if (req.method === 'OPTIONS') {
        // Preflight de um path OAuth precisa dos headers Access-Control-Allow-* de verdade (achado
        // Important #1 da revisão final de segurança do Plano 3/N): o preflight genérico do resto
        // do gateway (só `Allow`, sem CORS) continua intacto -- cliente MCP normal não é navegador.
        return oauthRoute
          ? handleOAuthPreflight(trace.requestId)
          : new Response(null, { status: 204, headers: { Allow: ALLOW_HEADER, 'X-Request-Id': trace.requestId } })
      }
      verifyEdgeKey(req, appSecret)
      // Endpoints OAuth 2.1 NUNCA passam por assertAllowedOrigin (achado Important #1 da revisão
      // final de segurança): por DESENHO, estes 6 paths são alvo de clientes de TERCEIROS
      // (Claude.ai, ChatGPT, Cursor, n8n) via DCR aberto -- a segurança deles nunca dependeu de
      // restrição de Origin (vem de PKCE + validação de client/redirect_uri + posse de code/token,
      // ver cabeçalho de oauth.ts). A chave de borda acima continua obrigatória pra OAuth; só a
      // restrição de Origin não se aplica a estas 6 rotas.
      if (!oauthRoute) assertAllowedOrigin(req)

      if (oauthRoute) {
        // Endpoints OAuth 2.1 (DCR, authorize, token, revoke, well-known -- _shared/mcp/oauth.ts):
        // desvio por path ANTES do pipeline JSON-RPC (method!==POST->405, Bearer,
        // requireActiveSubscription, mcp_enabled_for). A chave de borda acima continua
        // obrigatória -- é proteção de ORIGEM, não específica de Bearer (Global Constraints do
        // plano 3/N). DCR e /oauth/authorize são, por natureza, pré-login: o cliente MCP ainda não
        // tem credencial nenhuma quando chama estas rotas.
        trace.label = `oauth ${req.method} ${url.pathname}`.slice(0, MAX_LABEL_LENGTH)
        response = await handleOAuthRoute(sb, req, url, runtime.mcpBaseUrl)
      } else {
        if (req.method !== 'POST') {
          throw new ApiError(405, 'method_not_allowed', 'O servidor MCP só aceita POST com JSON-RPC 2.0.', {
            headers: { Allow: ALLOW_HEADER },
          })
        }

        const auth = await authenticateToken(sb, extractBearerToken(req, TOKEN_KIND), TOKEN_KIND)
        trace.orgId = auth.orgId
        await requireActiveSubscription(sb, auth.orgId)
        await requireMcpEnabled(sb, auth.orgId)

        const rawBody = await readBodyCharged(sb, auth, req)
        response = await processJsonRpc(runtime, auth, rawBody, trace)
      }
    } catch (e) {
      response = await httpErrorResponse(sb, e, trace)
    }

    // Observabilidade barata: só o que pede atenção (5xx e 429), nunca corpo nem token -- inclusive
    // a falha de tool que voltou como isError dentro de HTTP 200.
    if (needsAttention(response.status) || needsAttention(trace.toolErrorStatus)) {
      console.warn(JSON.stringify({
        src: FUNCTION_NAME, request_id: trace.requestId, rpc: trace.label, status: response.status,
        tool_error_status: trace.toolErrorStatus ?? null, org_id: trace.orgId ?? null, ms: Date.now() - startedAt,
      }))
    }
    return response
  }
}

function needsAttention(status: number | undefined): boolean {
  return status !== undefined && (status >= 500 || status === 429)
}

/** Sem `Origin` (cliente servidor-a-servidor) passa; com ele, só as origens do app. Ver ALLOWED_BROWSER_ORIGINS. */
function assertAllowedOrigin(req: Request): void {
  const origin = req.headers.get('origin')
  if (origin !== null && !ALLOWED_BROWSER_ORIGINS.has(origin)) {
    throw new ApiError(403, 'forbidden', 'Origem não permitida para o servidor MCP.')
  }
}

/**
 * Lê o corpo; se a leitura falhar (413 corpo grande demais, ou o cliente derrubou a conexão no
 * meio), gasta UMA unidade 'read' de rate limit antes de propagar o erro. O rate limit normal só
 * roda depois do corpo (a classe depende da tool chamada): sem isto, um Bearer válido mandando
 * corpos gigantes dispararia as 3 RPCs de auth acima sem limite nenhum. Estourou o limite -> o 429
 * (ou 503 do contador) vence o 413. O 413 sai com os headers X-RateLimit-*.
 */
async function readBodyCharged(sb: SupabaseLike, auth: AuthenticatedToken, req: Request): Promise<string> {
  try {
    return await readBodyText(req)
  } catch (e) {
    const rateHeaders = await enforceRateLimit(sb, {
      tokenId: auth.tokenId,
      orgId: auth.orgId,
      plan: auth.plan,
      routeClass: 'read',
    })
    if (!(e instanceof ApiError)) throw e
    throw new ApiError(e.status, e.code, e.message, {
      details: e.details,
      headers: { ...rateHeaders, ...(e.headers ?? {}) },
    })
  }
}

/** Erro antes de identificar a tool: resposta HTTP pura, mesmo envelope e códigos da API REST. */
async function httpErrorResponse(sb: SupabaseLike, e: unknown, trace: Trace): Promise<Response> {
  const { requestId } = trace
  if (e instanceof ApiError) return buildErrorResponse(e, requestId)
  // Falha inesperada: detalhe vai pro platform_error_log, o cliente só recebe o request_id.
  console.error('[mcp-v1] erro inesperado:', e)
  await logError(sb, {
    functionName: FUNCTION_NAME,
    error: e,
    orgId: trace.orgId,
    context: { request_id: requestId, rpc: trace.label },
  })
  return buildErrorResponse(
    new ApiError(500, 'internal_error', 'Erro interno. Se persistir, informe o request_id ao suporte.'),
    requestId,
  )
}

/**
 * Fail-closed: só `true` libera. Consultado a CADA requisição (nunca cacheado por conexão), então
 * o dono desligar o MCP, um downgrade de plano ou o interruptor global valem na próxima chamada --
 * inclusive pra uma tool que a conexão já tinha listado (Review Focus #3). Erro de RPC é 503 (como
 * requireActiveSubscription e as demais checagens de banco): nega, mas diz que é transitório.
 */
async function requireMcpEnabled(sb: SupabaseLike, orgId: string): Promise<void> {
  const { data, error } = await sb.rpc('mcp_enabled_for', { p_org_id: orgId })
  if (error) {
    console.error('[mcp-v1] mcp_enabled_for falhou:', error.message)
    throw new ApiError(
      503,
      'internal_error',
      'Não foi possível verificar se as conexões MCP estão disponíveis agora. Tente novamente.',
    )
  }
  if (data !== true) throw new ApiError(403, 'forbidden', MCP_DISABLED_MESSAGE)
}

async function processJsonRpc(
  deps: McpRuntime,
  auth: AuthenticatedToken,
  rawBody: string,
  trace: Trace,
): Promise<Response> {
  const { requestId } = trace
  const envelope = readEnvelope(rawBody)
  const isCall = envelope.rpc !== null && !isNotification(envelope.rpc) && envelope.rpc.method === 'tools/call'
  const resolution = isCall ? resolveToolCall(envelope.rpc?.params, rawBody, deps.tools) : null
  const target = resolution?.target ?? null
  trace.label = target ? `tools/call ${target.tool.name}` : (envelope.rpc?.method.slice(0, MAX_LABEL_LENGTH) ?? 'invalid')

  // UMA unidade por requisição autenticada -- inclusive erro de protocolo, senão um token válido
  // dispararia as RPCs de auth acima sem limite. Na classe DA TOOL quando há uma (o mesmo orçamento
  // que a rota REST equivalente gasta), senão 'read'.
  let rateHeaders: Record<string, string>
  try {
    rateHeaders = await enforceRateLimit(deps.sb, {
      tokenId: auth.tokenId,
      orgId: auth.orgId,
      plan: auth.plan,
      routeClass: target?.tool.rateClass ?? 'read',
    })
  } catch (e) {
    // Sem tool identificada, o limite é do transporte: HTTP 429/503 puro, com Retry-After.
    if (target === null || envelope.rpc === null) throw e
    const failure = await toolFailure(deps.sb, e, { orgId: auth.orgId, toolName: target.tool.name }, trace)
    return buildJsonRpcHttpResponse(jsonRpcResult(envelope.rpc.id, failure), requestId)
  }

  if (envelope.rpc === null) {
    // Sem como confiar no id de um envelope inválido, a spec JSON-RPC 2.0 manda responder id: null.
    const { code, message } = envelope.protocolError
    return buildJsonRpcHttpResponse(jsonRpcError(null, code, message), requestId, rateHeaders)
  }
  if (isNotification(envelope.rpc)) {
    // Notification nunca recebe resposta (nem de erro): 202 sem corpo, como manda o transporte HTTP do MCP.
    return new Response(null, { status: 202, headers: { 'X-Request-Id': requestId, ...rateHeaders } })
  }
  const body = await dispatchMethod(deps, auth, envelope.rpc, resolution, trace)
  return buildJsonRpcHttpResponse(body, requestId, rateHeaders)
}

async function dispatchMethod(
  deps: McpRuntime,
  auth: AuthenticatedToken,
  rpc: JsonRpcRequest,
  resolution: ToolResolution | null,
  trace: Trace,
): Promise<JsonRpcBody> {
  switch (rpc.method) {
    case 'initialize':
      return jsonRpcResult(rpc.id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      })
    case 'ping':
      return jsonRpcResult(rpc.id, {})
    case 'tools/list':
      return jsonRpcResult(rpc.id, { tools: visibleTools(deps.tools, auth.scopes).map(toolToMcpSchema) })
    // Não implementamos resources/prompts: lista vazia em vez de METHOD_NOT_FOUND, pra um host que
    // sempre pergunta não tratar o servidor como quebrado.
    case 'resources/list':
      return jsonRpcResult(rpc.id, { resources: [] })
    case 'prompts/list':
      return jsonRpcResult(rpc.id, { prompts: [] })
    case 'tools/call': {
      if (resolution === null || resolution.target === null) {
        return jsonRpcError(rpc.id, INVALID_PARAMS, resolution?.invalid ?? 'params inválidos para tools/call.')
      }
      const { target } = resolution
      // Rede de segurança: o que escapar de executeTool continua sendo erro DA TOOL, nunca HTTP 500.
      const result = await executeTool(deps, auth, target, trace).catch((e) =>
        toolFailure(deps.sb, e, { orgId: auth.orgId, toolName: target.tool.name }, trace)
      )
      return jsonRpcResult(rpc.id, result)
    }
    default:
      return jsonRpcError(rpc.id, METHOD_NOT_FOUND, 'Método JSON-RPC não suportado por este servidor MCP.')
  }
}

async function executeTool(
  deps: McpRuntime,
  auth: AuthenticatedToken,
  target: ToolTarget,
  trace: Trace,
): Promise<CallToolResult> {
  const { sb, routes } = deps
  const { requestId } = trace
  const { tool, args } = target
  // O MESMO predicado de tools/list: o que não aparece na lista da conexão também não pode ser chamado.
  if (visibleTools([tool], auth.scopes).length === 0) {
    return toolApiError(errors.insufficientScope(String(tool.scope)), trace)
  }

  let heldKey: string | null = null
  let run: { result: ApiResult; auditEntries: AuditEntry[] }
  try {
    const idem = await beginToolIdempotency(deps, auth, tool, args)
    // Replay devolve o que a 1ª chamada devolveu (completeIdempotency guarda data E meta), marcado
    // `meta.idempotent_replay: true` (o equivalente do header Idempotent-Replay da API REST): sem a
    // marca, o agente não distingue "executei agora" de "isto é o resultado guardado de antes".
    if (idem.replay !== null) {
      return toolSuccess(idem.replay.data, { ...(idem.replay.meta ?? {}), idempotent_replay: true })
    }
    heldKey = idem.key
    // Daqui em diante a chave (se houver) está reservada: QUALQUER erro -- inclusive o ApiError 400
    // que buildSyntheticContext lança pra um :param ausente/inválido, ANTES do handler -- a libera.
    const { ctx, auditEntries } = buildSyntheticContext({ tool, routes, toolArgs: args, auth, sb, requestId })
    const def = declaredRoute(deps, tool, ctx.url.pathname)
    run = { result: await def.handler(ctx), auditEntries }
  } catch (e) {
    if (heldKey !== null) await releaseIdempotency(sb, auth.orgId, heldKey)
    return await toolFailure(sb, e, { orgId: auth.orgId, toolName: tool.name }, trace)
  }
  return await settleToolRun(sb, auth, heldKey, { ...run, toolName: tool.name }, trace)
}

/**
 * Chave derivada (por conexão: entra o tokenId) ou explícita + begin. Sem chave: nada a fazer. Se o
 * begin recusar (422 mismatch, 409 em andamento, 503), a chave NÃO é desta chamada -- quem chama não
 * pode liberá-la.
 */
async function beginToolIdempotency(
  deps: McpRuntime,
  auth: AuthenticatedToken,
  tool: McpToolDef,
  args: Record<string, unknown>,
): Promise<{ key: string | null; replay: ApiResult | null }> {
  const { sb } = deps
  const { orgId } = auth
  const key = await deriveIdempotencyKey(tool, args, auth.tokenId, deps.now)
  if (key === null) return { key: null, replay: null }
  if (!isValidIdempotencyKey(key)) {
    throw new ApiError(
      400,
      'invalid_request',
      '_idempotency_key inválida: use de 1 a 255 caracteres entre letras, números, "_", "-", ":" e ".".',
    )
  }
  const requestHash = await hashRequest(IDEMPOTENCY_METHOD, tool.name, canonicalJson(args))
  const begin = await beginIdempotency(sb, orgId, key, IDEMPOTENCY_METHOD, tool.name, requestHash)
  return begin.state === 'replay' ? { key: null, replay: begin.result } : { key, replay: null }
}

/**
 * O handler a executar é o da rota DECLARADA pela tool -- a MESMA RouteDef que resolveToolRoutes
 * conferiu no boot (escopo/classe/idempotência iguais aos do catálogo) --, confirmada contra o
 * caminho que o handler vai enxergar em ctx.url: um valor de :param que, depois da normalização de
 * URL (ex. "." ou ".."), fizesse o caminho casar com OUTRA rota executaria outro handler sob o
 * escopo checado pra ESTA tool -- recusa em vez de seguir.
 */
function declaredRoute(deps: McpRuntime, tool: McpToolDef, pathname: string): RouteDef {
  const expected = deps.toolRoutes.get(tool.name)
  const match = matchRoute(deps.routes, tool.method, pathname)
  if (expected === undefined || match.kind !== 'match' || match.route.def !== expected) {
    throw new ApiError(400, 'invalid_request', 'Parâmetro inválido para esta tool.')
  }
  return expected
}

async function settleToolRun(
  sb: SupabaseLike,
  auth: AuthenticatedToken,
  heldKey: string | null,
  run: { result: ApiResult; auditEntries: AuditEntry[]; toolName: string },
  trace: Trace,
): Promise<CallToolResult> {
  const { result, auditEntries, toolName } = run
  if (result.status < 200 || result.status >= 300) {
    // Não-2xx sem exceção (nenhum handler atual faz isso; espelha o gateway REST): libera a chave
    // e devolve erro da tool no MESMO formato dos demais ({error:{code,message,details,request_id}}),
    // com o corpo que a API REST teria devolvido em details.data -- o agente lê um formato só.
    if (heldKey !== null) await releaseIdempotency(sb, auth.orgId, heldKey)
    trace.toolErrorStatus = result.status
    return toolErrorFromApiError({
      code: 'unexpected_status',
      message: `A operação não foi concluída (a rota respondeu com status ${result.status}).`,
      details: { status: result.status, ...(result.data !== undefined && result.data !== null ? { data: result.data } : {}) },
    }, trace.requestId)
  }
  try {
    await flushAudit(sb, {
      orgId: auth.orgId,
      userId: auth.userId,
      tokenId: auth.tokenId,
      requestId: trace.requestId,
      entries: tagMcpAudit(auditEntries, toolName),
    })
    if (heldKey !== null) await completeIdempotency(sb, auth.orgId, heldKey, result)
  } catch (e) {
    // O handler JÁ executou: falhar aqui nunca vira erro da tool nem libera a chave -- um retry
    // repetiria o efeito (mesma regra de completeIdempotency: gravação não derruba a resposta).
    console.error('[mcp-v1] falha ao gravar auditoria/idempotência depois da tool:', e)
  }
  return toolSuccess(result.data, result.meta)
}

/**
 * Marca as entradas de auditoria como vindas do MCP sem tocar em _shared/api/effects.ts (compartilhado
 * com o gateway REST em produção): flushAudit espalha `entry.metadata` ANTES de gravar
 * token_id/request_id/via, e log_org_event (migration 170) grava o jsonb como veio. Por isso `via`
 * continua 'api' (sobrescrito lá; é o que acende o selo "API" no Histórico de Atividades, via
 * isViaApi) e o canal vai numa chave própria. As chaves do MCP vêm DEPOIS das do handler: nenhum
 * handler consegue mascarar a origem.
 */
function tagMcpAudit(entries: AuditEntry[], toolName: string): AuditEntry[] {
  return entries.map((entry) => ({
    ...entry,
    metadata: { ...(entry.metadata ?? {}), transport: 'mcp', mcp_tool: toolName },
  }))
}

/** Falha de uma tool já identificada: sempre CallToolResult com isError, nunca HTTP de erro. */
async function toolFailure(
  sb: SupabaseLike,
  e: unknown,
  info: { orgId: string; toolName: string },
  trace: Trace,
): Promise<CallToolResult> {
  if (e instanceof ApiError) return toolApiError(e, trace)
  // Erro inesperado: a mensagem crua (pode citar tabela/coluna) vai só pro platform_error_log; o
  // agente recebe uma mensagem fixa + request_id, igual ao branch 500 do gateway REST.
  console.error('[mcp-v1] erro inesperado na tool:', e)
  await logError(sb, {
    functionName: FUNCTION_NAME,
    error: e,
    orgId: info.orgId,
    context: { request_id: trace.requestId, tool: info.toolName },
  })
  trace.toolErrorStatus = 500
  return toolErrorInternal(trace.requestId)
}

/** ApiError -> isError, guardando o status no rastro (log de atenção) e carregando o request_id. */
function toolApiError(e: ApiError, trace: Trace): CallToolResult {
  trace.toolErrorStatus = e.status
  return toolErrorFromApiError(e, trace.requestId)
}

function readEnvelope(rawBody: string): Envelope {
  try {
    return { rpc: parseJsonRpcRequest(rawBody), protocolError: null }
  } catch (e) {
    if (e instanceof JsonRpcProtocolError) return { rpc: null, protocolError: e }
    throw e
  }
}

/**
 * Notification (JSON-RPC 2.0 §4.1) não tem `id` e nunca recebe resposta. O prefixo
 * `notifications/` é reservado pelo MCP a notifications, então também é tratado assim.
 */
function isNotification(rpc: JsonRpcRequest): boolean {
  return !('id' in rpc) || rpc.method.startsWith('notifications/')
}

/**
 * Puro (sem banco): valida os params do tools/call e acha a tool. Falha aqui é violação de
 * PROTOCOLO (INVALID_PARAMS): a tool ainda não foi identificada, não há CallToolResult a devolver.
 */
function resolveToolCall(
  params: Record<string, unknown> | undefined,
  rawBody: string,
  tools: McpToolDef[],
): ToolResolution {
  const invalid = (message: string): ToolResolution => ({ target: null, invalid: message })
  const name = params?.name
  if (typeof name !== 'string') return invalid('params.name é obrigatório e deve ser uma string.')
  // `arguments` é opcional na spec MCP (tool sem parâmetros); presente, tem que ser objeto.
  const args = params?.arguments === undefined ? {} : params.arguments
  if (!isPlainObject(args)) return invalid('params.arguments, quando presente, deve ser um objeto.')
  try {
    // A MESMA barreira de entrada da API REST (aninhamento máximo, surrogate UTF-16 solto) --
    // sem ela o handler recebe o que o validador/Postgres recusariam e vira erro interno.
    parseJsonObject(rawBody)
  } catch (e) {
    if (e instanceof ApiError) return invalid(`params.arguments inválido: ${e.message}`)
    throw e
  }
  const tool = findTool(tools, name)
  if (!tool) return invalid('Tool não encontrada. Use tools/list para ver as tools disponíveis para esta conexão.')
  return { target: { tool, args }, invalid: null }
}

/** Projeção de McpToolDef no formato `Tool` da spec MCP -- sem path/escopo/classe internos. */
function toolToMcpSchema(tool: McpToolDef): Record<string, unknown> {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: toolAnnotations(tool),
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function buildJsonRpcHttpResponse(
  body: JsonRpcBody,
  requestId: string,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { ...JSON_HEADERS, 'X-Request-Id': requestId, ...extraHeaders },
  })
}
