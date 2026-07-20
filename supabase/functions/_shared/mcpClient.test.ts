import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { parseJsonRpcResponse } from './mcpClient.ts'

Deno.test('parseJsonRpcResponse - corpo JSON puro com resultado', () => {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [] } })
  const parsed = parseJsonRpcResponse(body, 'application/json')
  assertEquals(parsed.result, { tools: [] })
  assertEquals(parsed.error, undefined)
})

Deno.test('parseJsonRpcResponse - corpo JSON puro com erro', () => {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Method not found' } })
  const parsed = parseJsonRpcResponse(body, 'application/json')
  assertEquals(parsed.error, { code: -32601, message: 'Method not found' })
  assertEquals(parsed.result, undefined)
})

Deno.test('parseJsonRpcResponse - corpo SSE com um único evento data:', () => {
  const body = 'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"ok":true}}\n\n'
  const parsed = parseJsonRpcResponse(body, 'text/event-stream')
  assertEquals(parsed.result, { ok: true })
})

Deno.test('parseJsonRpcResponse - corpo SSE com múltiplas linhas data:, usa a última', () => {
  const body = 'data: {"jsonrpc":"2.0","id":1,"result":{"first":true}}\n\ndata: {"jsonrpc":"2.0","id":2,"result":{"second":true}}\n\n'
  const parsed = parseJsonRpcResponse(body, 'text/event-stream')
  assertEquals(parsed.result, { second: true })
})

Deno.test('parseJsonRpcResponse - SSE sem linha data: lança erro', () => {
  let threw = false
  try {
    parseJsonRpcResponse('event: ping\n\n', 'text/event-stream')
  } catch {
    threw = true
  }
  assertEquals(threw, true)
})

import { buildAuthHeaders } from './mcpClient.ts'

Deno.test('buildAuthHeaders - none não adiciona nenhum header', async () => {
  const headers = await buildAuthHeaders({ authType: 'none' })
  assertEquals(headers, {})
})

Deno.test('buildAuthHeaders - bearer monta Authorization Bearer', async () => {
  const headers = await buildAuthHeaders({ authType: 'bearer', secret: 'meu-token' })
  assertEquals(headers, { Authorization: 'Bearer meu-token' })
})

Deno.test('buildAuthHeaders - basic codifica usuário:senha em base64', async () => {
  const headers = await buildAuthHeaders({ authType: 'basic', secret: 'user:pass' })
  assertEquals(headers, { Authorization: `Basic ${btoa('user:pass')}` })
})

Deno.test('buildAuthHeaders - custom_headers aplica todos os pares do JSON', async () => {
  const secret = JSON.stringify([{ name: 'X-Api-Key', value: 'abc123' }, { name: 'X-Client', value: 'dizpara' }])
  const headers = await buildAuthHeaders({ authType: 'custom_headers', secret })
  assertEquals(headers, { 'X-Api-Key': 'abc123', 'X-Client': 'dizpara' })
})

Deno.test('buildAuthHeaders - custom_headers sem secret retorna vazio', async () => {
  const headers = await buildAuthHeaders({ authType: 'custom_headers' })
  assertEquals(headers, {})
})
