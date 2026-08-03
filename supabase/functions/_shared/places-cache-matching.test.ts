import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { isEmbeddingMatchAcceptable, EMBEDDING_SIMILARITY_THRESHOLD } from './places-cache-matching.ts'

Deno.test('isEmbeddingMatchAcceptable - aceita score acima do limiar', () => {
  assertEquals(isEmbeddingMatchAcceptable(0.95), true)
})

Deno.test('isEmbeddingMatchAcceptable - rejeita score abaixo do limiar', () => {
  assertEquals(isEmbeddingMatchAcceptable(0.50), false)
})

Deno.test('isEmbeddingMatchAcceptable - rejeita score logo abaixo do limiar exato', () => {
  assertEquals(isEmbeddingMatchAcceptable(EMBEDDING_SIMILARITY_THRESHOLD - 0.001), false)
})

Deno.test('isEmbeddingMatchAcceptable - aceita score igual ao limiar', () => {
  assertEquals(isEmbeddingMatchAcceptable(EMBEDDING_SIMILARITY_THRESHOLD), true)
})
