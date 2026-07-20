import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { formatMcpToolResult, translateJsonSchemaToGeminiSchema } from './ai-agent-handler.ts'

Deno.test('formatMcpToolResult - lista de conteúdo vazia', () => {
  assertEquals(formatMcpToolResult([]), 'A ferramenta MCP não retornou conteúdo de texto.')
})

Deno.test('formatMcpToolResult - um bloco de texto', () => {
  assertEquals(formatMcpToolResult([{ type: 'text', text: 'Resultado da ferramenta.' }]), 'Resultado da ferramenta.')
})

Deno.test('formatMcpToolResult - múltiplos blocos de texto concatenados', () => {
  const result = formatMcpToolResult([
    { type: 'text', text: 'Primeiro bloco.' },
    { type: 'text', text: 'Segundo bloco.' },
  ])
  assertEquals(result, 'Primeiro bloco.\n\nSegundo bloco.')
})

Deno.test('formatMcpToolResult - ignora blocos que não são texto', () => {
  const result = formatMcpToolResult([
    { type: 'image', text: undefined },
    { type: 'text', text: 'Só este conta.' },
  ])
  assertEquals(result, 'Só este conta.')
})

Deno.test('translateJsonSchemaToGeminiSchema - tipos primitivos', () => {
  assertEquals(translateJsonSchemaToGeminiSchema({ type: 'string' }), { type: 'STRING' })
  assertEquals(translateJsonSchemaToGeminiSchema({ type: 'number' }), { type: 'NUMBER' })
  assertEquals(translateJsonSchemaToGeminiSchema({ type: 'boolean' }), { type: 'BOOLEAN' })
})

Deno.test('translateJsonSchemaToGeminiSchema - objeto com propriedades aninhadas', () => {
  const input = {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'A busca' },
      limit: { type: 'number' },
    },
    required: ['query'],
  }
  const result = translateJsonSchemaToGeminiSchema(input)
  assertEquals(result, {
    type: 'OBJECT',
    properties: {
      query: { type: 'STRING', description: 'A busca' },
      limit: { type: 'NUMBER' },
    },
    required: ['query'],
  })
})

Deno.test('translateJsonSchemaToGeminiSchema - array de objetos', () => {
  const input = { type: 'array', items: { type: 'object', properties: { id: { type: 'string' } } } }
  const result = translateJsonSchemaToGeminiSchema(input)
  assertEquals(result, { type: 'ARRAY', items: { type: 'OBJECT', properties: { id: { type: 'STRING' } } } })
})

Deno.test('translateJsonSchemaToGeminiSchema - schema vazio', () => {
  assertEquals(translateJsonSchemaToGeminiSchema({}), {})
})
