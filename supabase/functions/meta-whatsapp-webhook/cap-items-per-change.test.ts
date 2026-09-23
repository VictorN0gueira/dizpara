import { assertEquals, assertStrictEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { capItemsPerChange, MAX_ITEMS_PER_CHANGE } from './cap-items-per-change.ts'

Deno.test('capItemsPerChange - combinado abaixo do teto retorna as mesmas listas sem drop', () => {
  const messages = [1, 2, 3]
  const statuses = [4, 5]
  const result = capItemsPerChange(messages, statuses, 10)

  assertStrictEquals(result.messages, messages)
  assertStrictEquals(result.statuses, statuses)
  assertEquals(result.droppedCount, 0)
})

Deno.test('capItemsPerChange - combinado exatamente no teto nao dropa nada', () => {
  const messages = new Array(5).fill(0)
  const statuses = new Array(5).fill(0)
  const result = capItemsPerChange(messages, statuses, 10)

  assertEquals(result.messages.length, 5)
  assertEquals(result.statuses.length, 5)
  assertEquals(result.droppedCount, 0)
})

Deno.test('capItemsPerChange - so messages[] acima do teto corta messages e mantem droppedCount correto', () => {
  const messages = new Array(15).fill(0)
  const result = capItemsPerChange(messages, undefined, 10)

  assertEquals(result.messages.length, 10)
  assertEquals(result.statuses.length, 0)
  assertEquals(result.droppedCount, 5)
})

Deno.test('capItemsPerChange - so statuses[] acima do teto corta statuses e mantem droppedCount correto', () => {
  const statuses = new Array(15).fill(0)
  const result = capItemsPerChange(undefined, statuses, 10)

  assertEquals(result.messages.length, 0)
  assertEquals(result.statuses.length, 10)
  assertEquals(result.droppedCount, 5)
})

Deno.test('capItemsPerChange - messages[] sozinho ja estoura o teto -- statuses[] fica zerado, nao so reduzido', () => {
  // messages=12 (> teto=10) + statuses=3 -- messages tem prioridade no
  // orcamento, entao statuses nao recebe NENHUM item do orcamento restante.
  const messages = new Array(12).fill(0)
  const statuses = new Array(3).fill(0)
  const result = capItemsPerChange(messages, statuses, 10)

  assertEquals(result.messages.length, 10)
  assertEquals(result.statuses.length, 0)
  assertEquals(result.droppedCount, 5) // 15 total - 10 processados
})

Deno.test('capItemsPerChange - combinado acima do teto reparte o orcamento: messages primeiro, statuses com o restante', () => {
  // messages=6 (< teto) + statuses=8 -- messages cabe inteiro (6), sobra
  // orcamento de 4 pra statuses (corta os outros 4).
  const messages = new Array(6).fill(0)
  const statuses = new Array(8).fill(0)
  const result = capItemsPerChange(messages, statuses, 10)

  assertEquals(result.messages.length, 6)
  assertEquals(result.statuses.length, 4)
  assertEquals(result.droppedCount, 4) // 14 total - 10 processados
})

Deno.test('capItemsPerChange - ambos undefined retorna listas vazias sem lancar', () => {
  const result = capItemsPerChange(undefined, undefined, 10)

  assertEquals(result.messages, [])
  assertEquals(result.statuses, [])
  assertEquals(result.droppedCount, 0)
})

Deno.test('capItemsPerChange - usa MAX_ITEMS_PER_CHANGE como teto padrao quando maxItems e omitido', () => {
  const messages = new Array(MAX_ITEMS_PER_CHANGE + 10).fill(0)
  const result = capItemsPerChange(messages, undefined)

  assertEquals(result.messages.length, MAX_ITEMS_PER_CHANGE)
  assertEquals(result.droppedCount, 10)
})
