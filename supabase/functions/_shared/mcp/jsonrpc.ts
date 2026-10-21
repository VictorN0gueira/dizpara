// Envelope JSON-RPC 2.0 e formato de resultado de tool do MCP (CallToolResult).
//
// Módulo puro: sem rede, sem banco, sem imports. O gateway HTTP (task seguinte)
// é quem converte JsonRpcProtocolError em resposta e decide o status HTTP --
// aqui só existe framing JSON-RPC, nunca HTTP.

export const MCP_PROTOCOL_VERSION = '2025-06-18'

export interface JsonRpcRequest {
  jsonrpc: '2.0'
  // Ausente = notificação (JSON-RPC 2.0 §4.1): a chave `id` não existe no objeto.
  id?: string | number | null
  method: string
  params?: Record<string, unknown>
}

export type JsonRpcErrorCode = -32700 | -32600 | -32601 | -32602 | -32603

export const PARSE_ERROR: JsonRpcErrorCode = -32700
export const INVALID_REQUEST: JsonRpcErrorCode = -32600
export const METHOD_NOT_FOUND: JsonRpcErrorCode = -32601
export const INVALID_PARAMS: JsonRpcErrorCode = -32602
export const INTERNAL_ERROR: JsonRpcErrorCode = -32603

/** Erro de framing JSON-RPC (não HTTP): quem chama decide como responder. */
export class JsonRpcProtocolError extends Error {
  readonly code: JsonRpcErrorCode

  constructor(code: JsonRpcErrorCode, message: string) {
    super(message)
    this.name = 'JsonRpcProtocolError'
    this.code = code
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Faz o parse de uma requisição JSON-RPC 2.0 e valida o envelope.
 * Lança JsonRpcProtocolError: PARSE_ERROR se não for JSON, INVALID_REQUEST se o
 * shape não for uma requisição JSON-RPC 2.0 válida.
 */
export function parseJsonRpcRequest(raw: string): JsonRpcRequest {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new JsonRpcProtocolError(PARSE_ERROR, 'JSON inválido')
  }

  if (!isPlainObject(parsed)) {
    throw new JsonRpcProtocolError(INVALID_REQUEST, 'A requisição deve ser um objeto JSON')
  }
  if (parsed.jsonrpc !== '2.0') {
    throw new JsonRpcProtocolError(INVALID_REQUEST, 'jsonrpc deve ser "2.0"')
  }
  if (typeof parsed.method !== 'string') {
    throw new JsonRpcProtocolError(INVALID_REQUEST, 'method é obrigatório e deve ser uma string')
  }

  // id ausente é notificação válida; id presente precisa ser string, número ou null.
  const hasId = 'id' in parsed
  const id = parsed.id
  const isValidId = id === null || typeof id === 'string' || typeof id === 'number'
  if (hasId && !isValidId) {
    throw new JsonRpcProtocolError(INVALID_REQUEST, 'id, quando presente, deve ser string, número ou null')
  }

  if (parsed.params !== undefined && !isPlainObject(parsed.params)) {
    throw new JsonRpcProtocolError(INVALID_REQUEST, 'params, quando presente, deve ser um objeto')
  }

  // id e params ausentes ficam ausentes (sem chave), não viram `undefined` explícito.
  return {
    jsonrpc: '2.0',
    ...(hasId ? { id: id as string | number | null } : {}),
    method: parsed.method,
    ...(parsed.params !== undefined ? { params: parsed.params as Record<string, unknown> } : {}),
  }
}

export function jsonRpcResult(id: JsonRpcRequest['id'], result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id, result }
}

export function jsonRpcError(
  id: JsonRpcRequest['id'],
  code: JsonRpcErrorCode,
  message: string,
): Record<string, unknown> {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

/** Resultado de tool do MCP: conteúdo em texto e flag de erro (ausente = sucesso). */
export interface CallToolResult {
  content: Array<{ type: 'text'; text: string }>
  isError?: boolean
}

/**
 * Sucesso: o mesmo `data` que a API REST devolveria em result.data, sem o envelope. Com `meta`
 * não-vazio (listagens: `has_more`/`next_cursor`), o texto vira `{ data, meta }` -- sem isso o
 * agente nunca vê o cursor que o inputSchema da tool manda copiar e não consegue paginar.
 * `meta` ausente ou `{}` mantém `data` sozinho (formato de sempre pra quem não pagina).
 */
export function toolSuccess(data: unknown, meta?: Record<string, unknown>): CallToolResult {
  const payload = meta !== undefined && Object.keys(meta).length > 0 ? { data, meta } : data
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] }
}

/**
 * Erro de domínio vindo do gateway (ApiError-like): o código e a mensagem são seguros para o cliente.
 * `request_id` vai no MESMO lugar que em toolErrorInternal (`error.request_id`): todo erro de tool
 * pode ser correlacionado com o suporte, como toda resposta de erro da API REST (meta.request_id).
 */
export function toolErrorFromApiError(
  err: { code: string; message: string; details?: unknown },
  requestId: string,
): CallToolResult {
  const error = {
    code: err.code,
    message: err.message,
    ...(err.details !== undefined ? { details: err.details } : {}),
    request_id: requestId,
  }
  return { content: [{ type: 'text', text: JSON.stringify({ error }) }], isError: true }
}

/**
 * Erro inesperado: a mensagem é fixa e só carrega o request_id para o suporte.
 * Nunca recebe nem repassa o texto do erro original (pode vazar detalhe interno).
 */
export function toolErrorInternal(requestId: string): CallToolResult {
  const error = {
    code: 'internal_error',
    message: 'Erro interno. Se persistir, informe o request_id ao suporte.',
    request_id: requestId,
  }
  return { content: [{ type: 'text', text: JSON.stringify({ error }) }], isError: true }
}
