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
import { ApiError, type ApiContext, type AuditEntry, type RouteDef, type SupabaseLike } from '../api/types.ts'
import type { McpToolDef } from './tools.generated.ts'

const EXPLICIT_IDEMPOTENCY_KEY = '_idempotency_key'

/**
 * Janela da chave DERIVADA: 5 min. O registro de idempotência vive 24h no banco (migration 571,
 * fora deste módulo); sem uma janela no hash, a "mesma" chamada repetida HORAS depois -- ex.
 * dispatch -> pausa -> restart (o caminho de recuperação documentado da API) -> dispatch de novo --
 * derivava a MESMA chave e recebia o 202 guardado da 1ª vez: o agente ouvia "sucesso" e nada era
 * enviado (achado da revisão final do Plano 2, reproduzido contra a tabela de rotas real). 5 min
 * cobre o retry de rede da MESMA tentativa (segundos) sem prender uma ação legítima por 24h.
 * Limite aceito: um retry que cruza a virada da janela ganha chave nova e executa de novo -- quem
 * precisa de dedupe garantido manda `_idempotency_key` explícita (mesma semântica do header REST).
 */
export const DERIVED_IDEMPOTENCY_WINDOW_MS = 5 * 60 * 1000

/**
 * Cópia da regra de KEY_RE de _shared/api/idempotency.ts (privado lá; o arquivo fica inalterado --
 * a paridade é travada por teste contra parseIdempotencyKey, que aplica o KEY_RE original). A chave
 * explícita `_idempotency_key` segue a MESMA regra do header Idempotency-Key: sem isso, uma chave
 * longa estoura o CHECK do banco e volta como um 503 enganoso ("tente novamente") pra sempre.
 */
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_\-:.]{1,255}$/

export function isValidIdempotencyKey(key: string): boolean {
  return IDEMPOTENCY_KEY_RE.test(key)
}

export function findTool(tools: McpToolDef[], name: string): McpToolDef | undefined {
  return tools.find((tool) => tool.name === name)
}

/** scope===null (ex. `GET /me`) é visível pra qualquer conexão; os demais exigem o escopo exato no token. */
export function visibleTools(tools: McpToolDef[], scopes: ReadonlySet<string>): McpToolDef[] {
  return tools.filter((tool) => tool.scope === null || scopes.has(tool.scope))
}

// Métodos que, por natureza, removem ou sobrescrevem dado que já existe.
const OVERWRITING_METHODS: ReadonlySet<string> = new Set(['DELETE', 'PUT', 'PATCH'])

/**
 * POSTs (o método não denuncia) que também SOBRESCREVEM dado existente ou têm efeito que não se
 * desfaz sobre pessoas fora da org. Revisado contra as 18 tools POST do catálogo em 2026-10-20
 * (19, após a Task 7 de 2026-10-21 adicionar `dizpara_campaigns_create`; 20, após a Task 5 de
 * 2026-10-23 adicionar `dizpara_smart_lists_create`; 21, após o plano de automações adicionar
 * `dizpara_automations_create`).
 * Teste em dispatch.test.ts: todo nome aqui existe no catálogo como POST (um rename que escapasse
 * daqui faria a tool voltar, em silêncio, a se anunciar "não destrutiva") e toda tool POST NOVA
 * quebra o teste até alguém classificá-la aqui ou na lista de revisadas do teste.
 * Ficam DE FORA, de propósito: criações e acréscimos (leads_create, add_note, add_tags,
 * lead_search_run, forms/groups/tags/webhooks_endpoints/smart_lists_create, groups_members_add,
 * forms_submissions_create), pausar campanha (o lado seguro: para de enviar e se desfaz com resume)
 * e ping/redeliver de webhook (teste/reenvio pro endpoint da PRÓPRIA org).
 */
export const DESTRUCTIVE_POST_TOOLS: ReadonlySet<string> = new Set([
  'dizpara_leads_set_score', // "define um valor": sobrescreve o score anterior
  'dizpara_campaigns_dispatch', // envia mensagens a leads reais: não tem como desfazer
  'dizpara_campaigns_resume', // volta a enviar mensagens a leads reais: idem
  'dizpara_campaigns_restart', // "irreversível": zera o progresso e a marca de cota já contada
  'dizpara_webhooks_endpoints_rotate_secret', // o segredo anterior deixa de valer na hora
  // Criação "pura" (dispatch omitido/false) é tão inofensiva quanto leads_create/forms_create --
  // mas com dispatch:true esta MESMA chamada envia mensagens reais a leads reais na hora, exatamente
  // o risco de dizpara_campaigns_dispatch (ver campaigns-create.ts). Um host que confiasse em
  // destructiveHint:false pra pular a confirmação do usuário estaria escondendo esse risco -- a
  // tool entra aqui, não na lista de "revisadas não destrutivas" do teste.
  'dizpara_campaigns_create',
  // A automação nasce ATIVA (enabled omitido = true) e passa a enviar WhatsApp/e-mail a leads reais
  // sempre que o gatilho disparar, sem nova confirmação. Nada é enviado na hora da chamada, mas o
  // efeito sobre quem está fora da org é o mesmo de campaigns_create, só adiado: na dúvida, o host
  // pede confirmação. Desfazer é possível (PATCH enabled:false ou DELETE), então vale rever isto
  // se o produto decidir que criar regra é tão inofensivo quanto criar formulário.
  'dizpara_automations_create',
])

export interface McpToolAnnotations {
  readOnlyHint: boolean
  destructiveHint: boolean
  idempotentHint: boolean
}

/**
 * Anotações `Tool.annotations` da spec MCP. Hosts as usam pra decidir quando pedir confirmação ao
 * usuário: uma anotação otimista demais é uma promessa de segurança FALSA (achado M1 da revisão
 * final -- antes só `category === 'danger'` era destrutiva, e apagar tag/formulário/grupo/endpoint,
 * substituir tags e reiniciar campanha se anunciavam inofensivos).
 *   - readOnlyHint: só GET (nenhuma rota GET da API tem efeito colateral). Inclui os GETs de
 *     webhook (categoria 'admin'), que antes saíam false.
 *   - destructiveHint: DELETE/PUT/PATCH, categoria 'danger' ou DESTRUCTIVE_POST_TOOLS.
 *   - idempotentHint: sempre false. Com a janela de 5 min da chave derivada (achado I1), nem as
 *     tools 'required' são idempotentes de forma incondicional como a spec define ("repetir com os
 *     mesmos argumentos não tem efeito adicional"): lead_search_run repetida 10 min depois busca e
 *     cobra de novo. O retry imediato continua deduplicado no servidor -- a dica só não promete mais.
 */
export function toolAnnotations(tool: McpToolDef): McpToolAnnotations {
  const readOnly = tool.method === 'GET'
  return {
    readOnlyHint: readOnly,
    destructiveHint: !readOnly &&
      (OVERWRITING_METHODS.has(tool.method) || tool.category === 'danger' || DESTRUCTIVE_POST_TOOLS.has(tool.name)),
    idempotentHint: false,
  }
}

// Campos que o gateway MCP aplica a partir do CATÁLOGO gerado (escopo, classe de rate limit,
// idempotência) e que por isso têm que ser idênticos aos da rota REST viva.
const AUTHORIZATION_FIELDS = ['scope', 'rateClass', 'idempotency'] as const

/**
 * Resolve, UMA vez no boot, a RouteDef viva de cada tool (mesma identidade `MÉTODO caminho` que
 * compileRoutes usa pra recusar rota duplicada) e confere que escopo, classe de rate limit e
 * idempotência do catálogo batem com a rota. tools.generated.ts é regenerado à mão e a CI deste
 * repo está desligada: se uma rota mudar de escopo e ninguém regenerar o catálogo, o MCP seguiria
 * autorizando pelo escopo VELHO enquanto a API REST cobra o novo. Lança (derruba o boot do worker,
 * que o boot-health-check do deploy pega), igual compileRoutes -- nunca descobre isso numa
 * requisição. Fail-closed: qualquer divergência, em qualquer tool, e nada sobe.
 */
export function resolveToolRoutes(tools: McpToolDef[], routes: CompiledRoute[]): ReadonlyMap<string, RouteDef> {
  const byId = new Map(routes.map((route) => [`${route.def.method} ${route.def.path}`, route.def]))
  const resolved = new Map<string, RouteDef>()
  const problems: string[] = []
  for (const tool of tools) {
    const id = `${tool.method} ${tool.path}`
    const def = byId.get(id)
    if (!def) {
      problems.push(`${tool.name}: nenhuma rota ${id} na tabela da API REST`)
      continue
    }
    for (const field of AUTHORIZATION_FIELDS) {
      if (def[field] !== tool[field]) {
        problems.push(
          `${tool.name} (${id}): ${field} do catálogo = ${JSON.stringify(tool[field])}, da rota = ${JSON.stringify(def[field])}`,
        )
      }
    }
    resolved.set(tool.name, def)
  }
  if (problems.length > 0) {
    throw new Error(
      `[mcp-gateway] catálogo de tools divergente da tabela de rotas -- regenere tools.generated.ts ` +
        `(UPDATE_MCP_TOOLS=1 pnpm exec vitest run src/features/api/lib/__tests__/mcpTools.test.ts):\n  - ` +
        problems.join('\n  - '),
    )
  }
  return resolved
}

/**
 * JSON com as chaves ordenadas em TODOS os níveis: os mesmos argumentos em qualquer ordem dão a
 * mesma serialização. Usado TANTO pra derivar a chave quanto pro hash de requisição do gateway --
 * um replacer em array (`JSON.stringify(args, chaves_do_topo)`) filtraria as chaves aninhadas pela
 * lista do nível de cima e daria a MESMA chave a argumentos aninhados diferentes. Profundidade já
 * limitada por parseJsonObject (gateway.ts, resolveToolCall) antes de chegar aqui.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (isPlainObject(value)) {
    const entries = Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 'none' nunca usa idempotência, mesmo que o chamador mande `_idempotency_key` por engano --
 * a tool simplesmente ignora. 'optional'/'required' honram `_idempotency_key` quando é uma
 * STRING (o valor literal, sem token nem janela: mesma semântica do header Idempotency-Key, o
 * chamador controla); sem ela, só 'required' deriva uma chave determinística: os MESMOS
 * argumentos, em QUALQUER ordem de chave e em qualquer nível (canonicalJson), na MESMA janela de
 * DERIVED_IDEMPOTENCY_WINDOW_MS, produzem a MESMA chave.
 *
 * A chave DERIVADA inclui o `tokenId` da conexão: api_idempotency_keys é escopada por org, e sem o
 * token duas conexões MCP diferentes da MESMA org fazendo a "mesma" chamada gerariam a mesma
 * chave -- a segunda receberia o replay da primeira sem executar a própria chamada. (Na API REST a
 * chave é escolhida pelo cliente, um UUID, então isso não acontece.)
 *
 * `now` é injetável só pra teste (provar a troca de janela sem esperar 5 min de verdade).
 */
export async function deriveIdempotencyKey(
  tool: McpToolDef,
  args: Record<string, unknown>,
  tokenId: string,
  now: () => number = Date.now,
): Promise<string | null> {
  if (tool.idempotency === 'none') return null
  const explicit = args[EXPLICIT_IDEMPOTENCY_KEY]
  if (typeof explicit === 'string') return explicit
  if (tool.idempotency === 'optional') return null
  const windowIndex = Math.floor(now() / DERIVED_IDEMPOTENCY_WINDOW_MS)
  return await hashRequest('MCP', `${tokenId}:${tool.name}:${windowIndex}`, canonicalJson(args))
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
    // String vazia = "deixei em branco" (agente de IA preenchendo o schema), igual a ausente: todo
    // query param do catálogo é filtro ou paginação, onde vazio só pode significar "sem filtro". Sem
    // isto `limit: ''` virava `?limit=` e o handler REST respondia 400 ("limit deve ser um inteiro").
    // Feito só aqui, no contexto sintético do MCP: a API REST segue tratando `?limit=` como antes.
    if (value === undefined || value === null || value === '') continue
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
    // por este campo -- que fica SEMPRE null aqui, pro MCP, não importa o `tool.idempotency`
    // nem se `_idempotency_key` foi enviado (ver deriveIdempotencyKey acima). Isso deixou de
    // ser puramente informativo: createCampaign (POST /campaigns, campaigns-create.ts) passou
    // a EXIGIR ctx.idempotencyKey quando dispatch:true é pedido, e como aqui ele é sempre
    // null, a tool dizpara_campaigns_create com dispatch:true SEMPRE falha com
    // idempotency_key_required -- limitação conhecida e documentada na própria referência do
    // endpoint (src/features/api/lib/reference/campaigns.ts): crie sem dispatch e chame
    // dizpara_campaigns_dispatch em seguida (idempotency 'required', que ESTE arquivo já
    // deriva sozinho e funciona normalmente).
    idempotencyKey: null,
    body: () => Promise.resolve(body),
    audit: (entry) => {
      auditEntries.push(entry)
    },
  }

  return { ctx, auditEntries }
}
