// Cliente MCP (Model Context Protocol) minimo, sobre o transporte "Streamable
// HTTP": JSON-RPC 2.0 via POST, resposta em JSON puro ou em um unico evento
// SSE. Sem cache de sessao entre chamadas — cada chamada roda o handshake
// completo (initialize -> notifications/initialized -> tools/list|tools/call)
// do zero, coerente com uma Edge Function sem estado. Mesmo principio se
// aplica ao token OAuth (Task de auth): busca um novo a cada chamada.

export type McpToolDef = {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
}

export type McpContentBlock = {
  type: string
  text?: string
}

export type McpAuthType = 'none' | 'bearer' | 'basic' | 'custom_headers' | 'oauth_client_credentials'

// Fase 4a da mega-auditoria (MÉDIO): sem AbortSignal próprio, a corrida
// externa (raceWithSignal, em ai-agent-handler.ts) só faz o CHAMADOR parar
// de esperar — a requisição HTTP em si continua em voo, consumindo socket
// do isolate indefinidamente contra um servidor MCP/OAuth lento ou malicioso.
const MCP_FETCH_TIMEOUT_MS = 20_000

export type McpServerAuth = {
  authType: McpAuthType
  secret?: string
  oauthTokenUrl?: string
  oauthClientId?: string
  oauthScope?: string
}

export function parseJsonRpcResponse(
  bodyText: string,
  contentType: string,
): { result?: unknown; error?: { code: number; message: string } } {
  let jsonText = bodyText
  if (contentType.includes('text/event-stream')) {
    const dataLines = bodyText
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter((line) => line.length > 0)
    if (dataLines.length === 0) throw new Error('Resposta SSE do servidor MCP sem nenhuma linha "data:"')
    jsonText = dataLines[dataLines.length - 1]
  }
  const parsed = JSON.parse(jsonText) as {
    jsonrpc?: string
    result?: unknown
    error?: { code: number; message: string }
  }
  if (parsed.error) return { error: parsed.error }
  return { result: parsed.result }
}

async function fetchOAuthAccessToken(auth: McpServerAuth): Promise<string> {
  if (!auth.secret || !auth.oauthTokenUrl || !auth.oauthClientId) {
    throw new Error('Configuração OAuth incompleta (token URL, client ID ou client secret ausente)')
  }
  const { client_secret } = JSON.parse(auth.secret) as { client_secret: string }
  const params = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: auth.oauthClientId,
    client_secret,
  })
  if (auth.oauthScope) params.set('scope', auth.oauthScope)

  // Fase 7.2 da auditoria completa: sem redirect:'manual', um servidor OAuth
  // malicioso podia responder um 3xx pra um IP privado/interno depois da
  // validação de host em save-mcp-server já ter passado pra URL original —
  // fetch seguiria o redirect automaticamente (SSRF via redirect). Com
  // 'manual', a Deno fetch (spec-compliant) devolve type:'opaqueredirect'
  // em vez de seguir — tratamos isso como erro, nunca seguimos redirect.
  const res = await fetch(auth.oauthTokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
    redirect: 'manual',
    signal: AbortSignal.timeout(MCP_FETCH_TIMEOUT_MS),
  })
  if (res.type === 'opaqueredirect') {
    throw new Error('Servidor OAuth tentou redirecionar a requisição — não permitido por segurança')
  }
  if (!res.ok) {
    const errBody = await res.text().catch(() => '')
    throw new Error(`Erro ao obter access token OAuth: ${res.status} ${errBody.slice(0, 300)}`)
  }
  const data = await res.json() as { access_token: string }
  return data.access_token
}

export async function buildAuthHeaders(auth: McpServerAuth): Promise<Record<string, string>> {
  if (auth.authType === 'none') return {}

  if (auth.authType === 'bearer') {
    return auth.secret ? { Authorization: `Bearer ${auth.secret}` } : {}
  }

  if (auth.authType === 'basic') {
    if (!auth.secret) return {}
    const bytes = new TextEncoder().encode(auth.secret)
    const b64 = btoa(String.fromCharCode(...bytes))
    return { Authorization: `Basic ${b64}` }
  }

  if (auth.authType === 'custom_headers') {
    if (!auth.secret) return {}
    let pairs: Array<{ name: string; value: string }>
    try {
      pairs = JSON.parse(auth.secret) as Array<{ name: string; value: string }>
    } catch {
      throw new Error('Configuração de custom_headers inválida (JSON malformado)')
    }
    const headers: Record<string, string> = {}
    for (const pair of pairs) headers[pair.name] = pair.value
    return headers
  }

  // oauth_client_credentials
  const accessToken = await fetchOAuthAccessToken(auth)
  return { Authorization: `Bearer ${accessToken}` }
}

async function mcpRequest(
  url: string,
  authHeaders: Record<string, string>,
  method: string,
  params: unknown,
  id: number | null,
  sessionId?: string,
): Promise<{ result?: unknown; sessionId?: string }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/event-stream',
    ...authHeaders,
  }
  if (sessionId) headers['Mcp-Session-Id'] = sessionId

  const body: Record<string, unknown> = { jsonrpc: '2.0', method, params: params ?? {} }
  if (id !== null) body.id = id

  // Fase 7.2 da auditoria completa: mesma proteção do fetch OAuth acima —
  // sem redirect:'manual', o servidor MCP (URL validada em save-mcp-server)
  // podia responder um 3xx pra host interno e a Edge Function seguiria,
  // devolvendo a resposta desse host pro chamador (SSRF com leitura).
  const res = await fetch(url, {
    method: 'POST', headers, body: JSON.stringify(body), redirect: 'manual',
    signal: AbortSignal.timeout(MCP_FETCH_TIMEOUT_MS),
  })
  if (res.type === 'opaqueredirect') {
    throw new Error('Servidor MCP tentou redirecionar a requisição — não permitido por segurança')
  }
  const returnedSessionId = res.headers.get('Mcp-Session-Id') ?? undefined

  if (id === null) {
    // notificacao (ex: notifications/initialized) — sem corpo de resposta esperado
    return { sessionId: returnedSessionId }
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Servidor MCP retornou ${res.status}: ${text.slice(0, 300)}`)
  }

  const contentType = res.headers.get('Content-Type') ?? ''
  const bodyText = await res.text()
  const { result, error } = parseJsonRpcResponse(bodyText, contentType)
  if (error) throw new Error(`Erro MCP: ${error.message}`)
  return { result, sessionId: returnedSessionId }
}

async function mcpHandshake(url: string, authHeaders: Record<string, string>): Promise<string | undefined> {
  const initResult = await mcpRequest(url, authHeaders, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'DizPara', version: '1.0.0' },
  }, 1)
  const sessionId = initResult.sessionId
  await mcpRequest(url, authHeaders, 'notifications/initialized', {}, null, sessionId)
  return sessionId
}

// Fase 30.1: teto de descrição — sem isso, um servidor MCP malicioso ou
// comprometido pode injetar uma `description` gigante que vai direto pro
// prompt do LLM (prompt injection por volume/conteúdo).
const MAX_TOOL_DESCRIPTION_CHARS = 2000
// Teto de quantidade — evita que um servidor MCP ofereça uma lista
// absurdamente longa (custo de prompt, UI travando o dropdown).
const MAX_TOOLS_COUNT = 100

// Fase 30.1: o retorno de tools/list de um servidor MCP externo nunca era
// validado antes de ser oferecido ao agente de IA — puro type-cast. Um
// servidor malicioso/comprometido podia injetar uma `description`
// manipuladora (vetor de prompt injection) ou nomes duplicados, colapsando
// o dropdown de seleção de ferramenta em McpToolConfigPanel.tsx.
function sanitizeMcpTools(rawTools: unknown[]): McpToolDef[] {
  const seen = new Set<string>()
  const out: McpToolDef[] = []
  for (const raw of rawTools) {
    if (out.length >= MAX_TOOLS_COUNT) break
    if (!raw || typeof raw !== 'object') continue
    const t = raw as Record<string, unknown>
    if (typeof t.name !== 'string' || t.name.trim().length === 0 || t.name.length > 200) continue
    if (seen.has(t.name)) continue
    seen.add(t.name)
    const description = typeof t.description === 'string'
      ? t.description.slice(0, MAX_TOOL_DESCRIPTION_CHARS)
      : undefined
    const inputSchema = t.inputSchema && typeof t.inputSchema === 'object'
      ? t.inputSchema as Record<string, unknown>
      : {}
    out.push({ name: t.name, description, inputSchema })
  }
  return out
}

export async function mcpListTools(url: string, auth: McpServerAuth): Promise<McpToolDef[]> {
  const authHeaders = await buildAuthHeaders(auth)
  const sessionId = await mcpHandshake(url, authHeaders)
  const { result } = await mcpRequest(url, authHeaders, 'tools/list', {}, 2, sessionId)
  const rawTools = (result as { tools?: unknown[] } | undefined)?.tools ?? []
  return sanitizeMcpTools(rawTools)
}

export async function mcpCallTool(
  url: string,
  auth: McpServerAuth,
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpContentBlock[]> {
  const authHeaders = await buildAuthHeaders(auth)
  const sessionId = await mcpHandshake(url, authHeaders)
  const { result } = await mcpRequest(url, authHeaders, 'tools/call', { name: toolName, arguments: args }, 2, sessionId)
  const content = (result as { content?: McpContentBlock[] } | undefined)?.content ?? []
  return content
}
