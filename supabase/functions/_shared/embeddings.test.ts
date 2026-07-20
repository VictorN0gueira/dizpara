import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { getEmbeddingDimension, checkProviderLock } from './embeddings.ts'

Deno.test('getEmbeddingDimension - cada provider retorna a dimensão correta', () => {
  assertEquals(getEmbeddingDimension('openai'), 1536)
  assertEquals(getEmbeddingDimension('gemini'), 768)
  assertEquals(getEmbeddingDimension('groq'), 768)
  assertEquals(getEmbeddingDimension('openrouter'), 1536)
  assertEquals(getEmbeddingDimension('deepseek'), 768)
})

Deno.test('checkProviderLock - organização sem documentos permite qualquer provider', () => {
  assertEquals(checkProviderLock(null, 'openai'), { allowed: true })
  assertEquals(checkProviderLock(null, 'gemini'), { allowed: true })
})

Deno.test('checkProviderLock - mesmo provider já em uso é permitido', () => {
  assertEquals(checkProviderLock('openai', 'openai'), { allowed: true })
})

Deno.test('checkProviderLock - provider diferente do já em uso é bloqueado com mensagem', () => {
  const result = checkProviderLock('openai', 'gemini')
  assertEquals(result.allowed, false)
  assertEquals(typeof result.message, 'string')
  assertEquals(result.message!.includes('openai'), true)
  assertEquals(result.message!.includes('gemini'), true)
})
