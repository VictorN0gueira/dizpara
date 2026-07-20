// Cliente MCP (Model Context Protocol) minimo, sobre o transporte "Streamable
// HTTP": JSON-RPC 2.0 via POST, resposta em JSON puro ou em um unico evento
// SSE. Sem cache de sessao entre chamadas — cada chamada roda o handshake
// completo (initialize -> notifications/initialized -> tools/list|tools/call)
// do zero, coerente com uma Edge Function sem estado.

export type McpToolDef = {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
}

export type McpContentBlock = {
  type: string
  text?: string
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

async function mcpRequest(
  url: string,
  token: string | undefined,
  method: string,
  params: unknown,
  id: number | null,
  sessionId?: string,
): Promise<{ result?: unknown; sessionId?: string }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/event-stream',
  }
  if (token) headers['Authorization'] = `Bearer ${token}`
  if (sessionId) headers['Mcp-Session-Id'] = sessionId

  const body: Record<string, unknown> = { jsonrpc: '2.0', method, params: params ?? {} }
  if (id !== null) body.id = id

  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) })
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

async function mcpHandshake(url: string, token?: string): Promise<string | undefined> {
  const initResult = await mcpRequest(url, token, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'DizPara', version: '1.0.0' },
  }, 1)
  const sessionId = initResult.sessionId
  await mcpRequest(url, token, 'notifications/initialized', {}, null, sessionId)
  return sessionId
}

export async function mcpListTools(url: string, token?: string): Promise<McpToolDef[]> {
  const sessionId = await mcpHandshake(url, token)
  const { result } = await mcpRequest(url, token, 'tools/list', {}, 2, sessionId)
  const tools = (result as { tools?: McpToolDef[] } | undefined)?.tools ?? []
  return tools
}

export async function mcpCallTool(
  url: string,
  token: string | undefined,
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpContentBlock[]> {
  const sessionId = await mcpHandshake(url, token)
  const { result } = await mcpRequest(url, token, 'tools/call', { name: toolName, arguments: args }, 2, sessionId)
  const content = (result as { content?: McpContentBlock[] } | undefined)?.content ?? []
  return content
}
