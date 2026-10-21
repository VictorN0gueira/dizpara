// Resolve uma tool MCP (McpToolDef, Task 3) pro MESMO handler da API REST (RouteDef,
// _shared/api/routes/*) e monta o ApiContext sintético que esse handler já espera -- sem
// duplicar NENHUMA lógica de negócio.
//
// Dois mecanismos são deliberadamente REAPROVEITADOS, nunca reinventados:
//   - matchRoute (_shared/api/router.ts) extrai e VALIDA os :params do path -- a mesma
//     checagem de barra/NUL/caractere de controle que a API REST aplica a um path real. Pra
//     isso funcionar, cada valor de :param é URL-encoded antes de entrar no template (um
//     client HTTP real faria o mesmo): um valor com "/" embutido vira "%2F", e matchRoute,
//     ao decodificar de volta, recusa com o MESMO ApiError 400 que recusaria numa URL real.
//   - hashRequest (_shared/api/idempotency.ts) é o SHA-256 que a API REST já usa pro header
//     Idempotency-Key -- a idempotência derivada aqui ('MCP' como método, o nome da tool como
//     "caminho") é só um rótulo diferente pro MESMO cálculo, nunca um mecanismo paralelo.

import type { AuthenticatedToken } from '../api/auth.ts'
import { hashRequest } from '../api/idempotency.ts'
import { type CompiledRoute, matchRoute } from '../api/router.ts'
import { ApiError, type ApiContext, type AuditEntry, type SupabaseLike } from '../api/types.ts'
import type { McpToolDef } from './tools.generated.ts'

const EXPLICIT_IDEMPOTENCY_KEY = '_idempotency_key'

export function findTool(tools: McpToolDef[], name: string): McpToolDef | undefined {
  return tools.find((tool) => tool.name === name)
}

/** scope===null (ex. `GET /me`) é visível pra qualquer conexão; os demais exigem o escopo exato no token. */
export function visibleTools(tools: McpToolDef[], scopes: ReadonlySet<string>): McpToolDef[] {
  return tools.filter((tool) => tool.scope === null || scopes.has(tool.scope))
}

/**
 * 'none' nunca usa idempotência, mesmo que o chamador mande `_idempotency_key` por engano --
 * a tool simplesmente ignora. 'optional'/'required' honram `_idempotency_key` quando é uma
 * STRING; sem ela, só 'required' deriva uma chave determinística (os MESMOS argumentos, em
 * QUALQUER ordem de chave, produzem o MESMO hash -- `JSON.stringify(args, chaves_ordenadas)`
 * serializa sempre na ordem do array de chaves, não na ordem de inserção do objeto original).
 *
 * A chave DERIVADA inclui o `tokenId` da conexão: api_idempotency_keys é escopada por org, e sem o
 * token duas conexões MCP diferentes da MESMA org fazendo a "mesma" chamada em 24h gerariam a mesma
 * chave -- a segunda receberia o replay da primeira sem executar a própria chamada. (Na API REST a
 * chave é escolhida pelo cliente, um UUID, então isso não acontece.) A chave EXPLÍCITA continua
 * exatamente o valor do chamador, sem o token: mesma semântica do header Idempotency-Key.
 */
export async function deriveIdempotencyKey(
  tool: McpToolDef,
  args: Record<string, unknown>,
  tokenId: string,
): Promise<string | null> {
  if (tool.idempotency === 'none') return null
  const explicit = args[EXPLICIT_IDEMPOTENCY_KEY]
  if (typeof explicit === 'string') return explicit
  if (tool.idempotency === 'optional') return null
  const orderedBody = JSON.stringify(args, Object.keys(args).sort())
  return await hashRequest('MCP', `${tokenId}:${tool.name}`, orderedBody)
}

/**
 * Substitui cada `:nome` do template pelo valor de `toolArgs[nome]`, URL-encoded (ver
 * cabeçalho do arquivo). O regex evita um nome de param que é PREFIXO de outro colidir (ex.
 * `:id` não deveria casar dentro de um futuro `:idx`) -- nenhuma rota real tem esse caso hoje
 * (compileRoutes já recusa parâmetro repetido no MESMO path), mas o replace por string simples
 * casaria a substring errada se isso um dia existisse.
 */
function interpolatePath(path: string, pathParams: readonly string[], toolArgs: Record<string, unknown>): string {
  let interpolated = path
  for (const name of pathParams) {
    const value = toolArgs[name]
    if (value === undefined || value === null) {
      throw new ApiError(400, 'invalid_request', `Parâmetro obrigatório ausente: "${name}".`)
    }
    const token = new RegExp(`:${name}(?![a-zA-Z0-9_])`)
    interpolated = interpolated.replace(token, encodeURIComponent(String(value)))
  }
  return interpolated
}

export function buildSyntheticContext(args: {
  tool: McpToolDef
  routes: CompiledRoute[]
  toolArgs: Record<string, unknown>
  auth: AuthenticatedToken
  sb: SupabaseLike
  requestId: string
}): { ctx: ApiContext; auditEntries: AuditEntry[] } {
  const { tool, routes, toolArgs, auth, sb, requestId } = args

  const interpolatedPath = interpolatePath(tool.path, tool.pathParams, toolArgs)

  const match = matchRoute(routes, tool.method, interpolatedPath)
  if (match.kind === 'method_not_allowed') {
    throw new ApiError(405, 'method_not_allowed', 'Método não permitido para esta rota.', {
      headers: { Allow: match.allow.join(', ') },
    })
  }
  if (match.kind === 'not_found') {
    // Defensivo: tool.method+tool.path vêm da MESMA tabela de rotas da API REST (Task 3), então
    // isso só aconteceria se `routes` não fosse a tabela compilada correspondente -- bug de
    // integração de quem chamou buildSyntheticContext, nunca algo que o usuário final provocou.
    throw new ApiError(404, 'not_found', 'Rota não encontrada. Consulte a documentação da API.')
  }

  // query/body: nomes vindos das 3 listas da Task 3 (nunca "o resto de toolArgs"), pra não
  // vazar `_idempotency_key` (escape hatch não documentado) nem nenhuma chave desconhecida pro
  // corpo que o handler REST vai validar.
  const url = new URL(`https://mcp.dizpara.com/v1${interpolatedPath}`)
  for (const name of tool.queryParams) {
    const value = toolArgs[name]
    if (value === undefined || value === null) continue
    // Querystring HTTP real só carrega texto -- o handler REST já espera coerção de string
    // (ex. `s.boolean({ coerce: true })`), igual um client HTTP de verdade mandaria.
    url.searchParams.set(name, String(value))
  }

  const body: Record<string, unknown> = {}
  for (const name of tool.bodyParams) {
    const value = toolArgs[name]
    if (value !== undefined) body[name] = value
  }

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
    req: new Request(url, { method: tool.method }),
    url,
    params: match.params,
    query: url.searchParams,
    // A idempotência do MCP é resolvida por deriveIdempotencyKey + o gateway (Task 5), nunca
    // por este campo: nenhum handler de rota hoje lê ctx.idempotencyKey (só o gateway REST o
    // preenche, puramente informativo, a partir do header Idempotency-Key).
    idempotencyKey: null,
    body: () => Promise.resolve(body),
    audit: (entry) => {
      auditEntries.push(entry)
    },
  }

  return { ctx, auditEntries }
}
