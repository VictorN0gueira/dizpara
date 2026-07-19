import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { chunkText } from './chunk.ts'

Deno.test('chunkText - texto menor que o tamanho do chunk vira um único pedaço', () => {
  const result = chunkText('Texto curto.', 800, 100)
  assertEquals(result, ['Texto curto.'])
})

Deno.test('chunkText - texto vazio retorna lista vazia', () => {
  assertEquals(chunkText('', 800, 100), [])
  assertEquals(chunkText('   ', 800, 100), [])
})

Deno.test('chunkText - texto exatamente do tamanho do chunk vira um único pedaço', () => {
  const text = 'a'.repeat(800)
  const result = chunkText(text, 800, 100)
  assertEquals(result.length, 1)
  assertEquals(result[0], text)
})

Deno.test('chunkText - texto maior que o chunk quebra em múltiplos pedaços com sobreposição', () => {
  const text = 'a'.repeat(1000)
  const result = chunkText(text, 800, 100)
  assertEquals(result.length, 2)
  assertEquals(result[0].length, 800)
  // segundo pedaço começa 700 caracteres depois do início do primeiro (800 - 100 de overlap)
  assertEquals(result[1], text.slice(700))
})

Deno.test('chunkText - múltiplos pedaços completos', () => {
  const text = 'a'.repeat(2000)
  const result = chunkText(text, 800, 100)
  // passo efetivo = 800 - 100 = 700; posições de início: 0, 700, 1400 (1400+800=2200 > 2000, último pedaço vai até o fim)
  assertEquals(result.length, 3)
  assertEquals(result[2], text.slice(1400))
})
