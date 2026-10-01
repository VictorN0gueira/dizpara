import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { parseToolCalls } from './ai-tools-parse.ts'
import type { AiToolName } from './ai-tools-schema.ts'

const OFFERED: AiToolName[] = ['mover_estagio_pipeline', 'aplicar_tag', 'remover_tag', 'registrar_nota']

function call(name: string, args: unknown, id = 'call_1') {
  return { id, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } }
}

Deno.test('parseToolCalls - mensagem sem tool_calls devolve lista vazia', () => {
  assertEquals(parseToolCalls(null, OFFERED), [])
  assertEquals(parseToolCalls(undefined, OFFERED), [])
  assertEquals(parseToolCalls({ content: '{"classification":"neutro"}' }, OFFERED), [])
})

Deno.test('parseToolCalls - converte chamadas válidas preservando ordem e argumentos', () => {
  const result = parseToolCalls({
    tool_calls: [
      call('mover_estagio_pipeline', { status: 'qualificado', motivo: 'Perguntou o preço' }, 'c1'),
      call('aplicar_tag', { tag: 'qualificado-ia' }, 'c2'),
    ],
  }, OFFERED)
  assertEquals(result, [
    { id: 'c1', name: 'mover_estagio_pipeline', args: { status: 'qualificado', motivo: 'Perguntou o preço' } },
    { id: 'c2', name: 'aplicar_tag', args: { tag: 'qualificado-ia' } },
  ])
})

Deno.test('parseToolCalls - descarta arguments que não é JSON de objeto', () => {
  const result = parseToolCalls({
    tool_calls: [
      call('aplicar_tag', '{"tag": "quen', 'c1'),
      call('aplicar_tag', '["quente"]', 'c2'),
      call('aplicar_tag', { tag: 'quente' }, 'c3'),
    ],
  }, OFFERED)
  assertEquals(result.map(c => c.id), ['c3'])
})

Deno.test('parseToolCalls - descarta tool que não foi oferecida nesta chamada (ex.: editar_lead com can_edit_lead=false)', () => {
  const result = parseToolCalls({
    tool_calls: [
      call('editar_lead', { campo: 'email', valor: 'x@y.com' }, 'c1'),
      call('aplicar_tag', { tag: 'quente' }, 'c2'),
    ],
  }, OFFERED)
  assertEquals(result.map(c => c.name), ['aplicar_tag'])
})

Deno.test('parseToolCalls - executa no máximo 5 chamadas válidas por mensagem', () => {
  const calls = Array.from({ length: 7 }, (_, i) => call('aplicar_tag', { tag: `t${i}` }, `c${i}`))
  const result = parseToolCalls({ tool_calls: calls }, OFFERED)
  assertEquals(result.length, 5)
  assertEquals(result.map(c => c.id), ['c0', 'c1', 'c2', 'c3', 'c4'])
})

Deno.test('parseToolCalls - mantém só a primeira mover_estagio_pipeline da resposta', () => {
  const result = parseToolCalls({
    tool_calls: [
      call('mover_estagio_pipeline', { status: 'qualificado', motivo: 'a' }, 'c1'),
      call('mover_estagio_pipeline', { status: 'descartado', motivo: 'b' }, 'c2'),
      call('registrar_nota', { nota: 'ok' }, 'c3'),
    ],
  }, OFFERED)
  assertEquals(result.map(c => c.id), ['c1', 'c3'])
})
