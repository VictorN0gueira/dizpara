import { assertEquals, assertStringIncludes } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import {
  INTERNAL_ERROR,
  INVALID_PARAMS,
  INVALID_REQUEST,
  JsonRpcProtocolError,
  METHOD_NOT_FOUND,
  PARSE_ERROR,
  jsonRpcError,
  jsonRpcResult,
  parseJsonRpcRequest,
  toolErrorFromApiError,
  toolErrorInternal,
  toolSuccess,
} from './jsonrpc.ts'

function assertProtocolError(fn: () => unknown, code: number) {
  try {
    fn()
  } catch (e) {
    if (!(e instanceof JsonRpcProtocolError)) {
      throw new Error('deveria lançar JsonRpcProtocolError')
    }
    assertEquals(e.code, code)
    return
  }
  throw new Error('deveria ter lançado')
}

Deno.test('parseJsonRpcRequest: JSON inválido -> JsonRpcProtocolError código PARSE_ERROR', () => {
  // Arrange
  const raw = '{"jsonrpc": "2.0", "id": 1,'

  // Act / Assert
  assertProtocolError(() => parseJsonRpcRequest(raw), PARSE_ERROR)
  assertEquals(PARSE_ERROR, -32700)
})

Deno.test('parseJsonRpcRequest: jsonrpc !== "2.0" -> INVALID_REQUEST', () => {
  assertProtocolError(
    () => parseJsonRpcRequest('{"jsonrpc":"1.0","id":1,"method":"ping"}'),
    INVALID_REQUEST,
  )
  assertProtocolError(
    () => parseJsonRpcRequest('{"id":1,"method":"ping"}'),
    INVALID_REQUEST,
  )
})

Deno.test('parseJsonRpcRequest: method ausente ou não-string -> INVALID_REQUEST', () => {
  assertProtocolError(
    () => parseJsonRpcRequest('{"jsonrpc":"2.0","id":1}'),
    INVALID_REQUEST,
  )
  assertProtocolError(
    () => parseJsonRpcRequest('{"jsonrpc":"2.0","id":1,"method":42}'),
    INVALID_REQUEST,
  )
})

Deno.test('parseJsonRpcRequest: id presente de tipo errado -> INVALID_REQUEST', () => {
  assertProtocolError(
    () => parseJsonRpcRequest('{"jsonrpc":"2.0","id":{"x":1},"method":"ping"}'),
    INVALID_REQUEST,
  )
  assertProtocolError(
    () => parseJsonRpcRequest('{"jsonrpc":"2.0","id":true,"method":"ping"}'),
    INVALID_REQUEST,
  )
  // Array é `object` em JS: o guard de tipo de id tem que recusá-lo também (nunca vira id válido).
  assertProtocolError(
    () => parseJsonRpcRequest('{"jsonrpc":"2.0","id":[1,2],"method":"ping"}'),
    INVALID_REQUEST,
  )
  assertProtocolError(
    () => parseJsonRpcRequest('{"jsonrpc":"2.0","id":[],"method":"ping"}'),
    INVALID_REQUEST,
  )
})

Deno.test('parseJsonRpcRequest: objeto sem a chave id (notificação) parseia sem lançar', () => {
  const req = parseJsonRpcRequest('{"jsonrpc":"2.0","method":"notifications/initialized"}')

  assertEquals(req.id, undefined)
  assertEquals('id' in req, false)
  assertEquals(req.method, 'notifications/initialized')
})

Deno.test('parseJsonRpcRequest: id null continua válido', () => {
  assertEquals(parseJsonRpcRequest('{"jsonrpc":"2.0","id":null,"method":"x"}').id, null)
})

Deno.test('parseJsonRpcRequest: payload que não é objeto JSON -> INVALID_REQUEST', () => {
  assertProtocolError(() => parseJsonRpcRequest('[1,2,3]'), INVALID_REQUEST)
  assertProtocolError(() => parseJsonRpcRequest('null'), INVALID_REQUEST)
  assertProtocolError(() => parseJsonRpcRequest('"ping"'), INVALID_REQUEST)
})

Deno.test('parseJsonRpcRequest: params não-objeto -> INVALID_REQUEST', () => {
  assertProtocolError(
    () => parseJsonRpcRequest('{"jsonrpc":"2.0","id":1,"method":"ping","params":[1]}'),
    INVALID_REQUEST,
  )
})

Deno.test('parseJsonRpcRequest: objeto válido com params ausente -> params undefined, sem lançar', () => {
  const req = parseJsonRpcRequest('{"jsonrpc":"2.0","id":"abc","method":"tools/list"}')

  assertEquals(req, { jsonrpc: '2.0', id: 'abc', method: 'tools/list' })
  assertEquals(req.params, undefined)
  assertEquals(parseJsonRpcRequest('{"jsonrpc":"2.0","id":null,"method":"x"}').id, null)
})

Deno.test('parseJsonRpcRequest: params objeto é preservado', () => {
  const req = parseJsonRpcRequest(
    '{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"leads_list"}}',
  )

  assertEquals(req.params, { name: 'leads_list' })
})

Deno.test('jsonRpcResult/jsonRpcError: shape exato { jsonrpc, id, result|error }', () => {
  assertEquals(jsonRpcResult(1, { ok: true }), { jsonrpc: '2.0', id: 1, result: { ok: true } })
  assertEquals(
    jsonRpcError('x', METHOD_NOT_FOUND, 'Método não encontrado'),
    { jsonrpc: '2.0', id: 'x', error: { code: -32601, message: 'Método não encontrado' } },
  )
  assertEquals(Object.keys(jsonRpcError(null, INVALID_PARAMS, 'x')).sort(), ['error', 'id', 'jsonrpc'])
  assertEquals(INTERNAL_ERROR, -32603)
})

Deno.test('toolSuccess: content é um único bloco text com JSON.stringify(data) cru (sem envelope data/error/meta)', () => {
  const data = { leads: [{ id: 'a', name: 'Ana' }], total: 1 }

  const result = toolSuccess(data)

  assertEquals(result, {
    content: [{ type: 'text', text: JSON.stringify(data) }],
  })
  assertEquals('isError' in result, false)
})

Deno.test('toolSuccess com meta não-vazio -> texto é JSON.stringify({ data, meta }) (cursor de paginação chega ao agente)', () => {
  const data = [{ id: 'a' }]
  const meta = { has_more: true, next_cursor: 'abc' }

  const result = toolSuccess(data, meta)

  assertEquals(result, { content: [{ type: 'text', text: JSON.stringify({ data, meta }) }] })
  assertEquals('isError' in result, false)
})

Deno.test('toolSuccess com meta ausente ou vazio -> texto continua JSON.stringify(data) sozinho (zero mudança pra quem não pagina)', () => {
  const data = { id: 'a' }

  assertEquals(toolSuccess(data, undefined).content[0].text, JSON.stringify(data))
  assertEquals(toolSuccess(data, {}).content[0].text, JSON.stringify(data))
})

Deno.test('toolErrorFromApiError: isError true, texto contém code, message e request_id; details omitido quando undefined', () => {
  const withoutDetails = toolErrorFromApiError({ code: 'not_found', message: 'Lead não encontrado' }, 'req_abc')

  assertEquals(withoutDetails.isError, true)
  assertEquals(withoutDetails.content.length, 1)
  assertEquals(
    JSON.parse(withoutDetails.content[0].text),
    { error: { code: 'not_found', message: 'Lead não encontrado', request_id: 'req_abc' } },
  )

  const withDetails = toolErrorFromApiError({
    code: 'validation_error',
    message: 'Dados inválidos',
    details: { field: 'email' },
  }, 'req_def')
  assertEquals(
    JSON.parse(withDetails.content[0].text),
    { error: { code: 'validation_error', message: 'Dados inválidos', details: { field: 'email' }, request_id: 'req_def' } },
  )
})

Deno.test('toolErrorFromApiError e toolErrorInternal põem o request_id no MESMO lugar (error.request_id), achado M4', () => {
  const domain = JSON.parse(toolErrorFromApiError({ code: 'rate_limited', message: 'x' }, 'req_1').content[0].text)
  const internal = JSON.parse(toolErrorInternal('req_1').content[0].text)
  assertEquals(domain.error.request_id, 'req_1')
  assertEquals(internal.error.request_id, 'req_1')
})

Deno.test('toolErrorInternal: nunca contém o texto de um erro arbitrário passado — só request_id fixo', () => {
  const result = toolErrorInternal('req_123')

  assertEquals(result.isError, true)
  const text = result.content[0].text
  assertStringIncludes(text, 'Erro interno. Se persistir, informe o request_id ao suporte.')
  assertStringIncludes(text, 'req_123')
  assertStringIncludes(text, 'internal_error')
  assertEquals(
    JSON.parse(text),
    {
      error: {
        code: 'internal_error',
        message: 'Erro interno. Se persistir, informe o request_id ao suporte.',
        request_id: 'req_123',
      },
    },
  )
})
