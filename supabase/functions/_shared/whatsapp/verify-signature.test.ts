import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { computeMetaSignature, verifyMetaSignature } from './verify-signature.ts'

Deno.test('computeMetaSignature - calcula HMAC-SHA256 correto (vetor conhecido)', async () => {
  // Vetor de teste conhecido publicamente pra HMAC-SHA256:
  // key = "key", data = "The quick brown fox jumps over the lazy dog"
  // resultado esperado (hex) é publicamente conhecido e estável -- confirmado
  // aqui via crypto.subtle antes de fixar no teste (o hex tem que ter sempre
  // comprimento par, 64 chars pra SHA-256/32 bytes).
  const sig = await computeMetaSignature('The quick brown fox jumps over the lazy dog', 'key')
  assertEquals(sig, 'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8')
})

Deno.test('verifyMetaSignature - aceita assinatura correta no formato sha256=<hex>', async () => {
  const body = '{"test":"payload"}'
  const secret = 'meu-app-secret'
  const hex = await computeMetaSignature(body, secret)
  const ok = await verifyMetaSignature(body, `sha256=${hex}`, secret)
  assertEquals(ok, true)
})

Deno.test('verifyMetaSignature - rejeita assinatura errada', async () => {
  const ok = await verifyMetaSignature('{"test":"payload"}', 'sha256=0000000000000000000000000000000000000000000000000000000000000000', 'meu-app-secret')
  assertEquals(ok, false)
})

Deno.test('verifyMetaSignature - rejeita header sem o prefixo "sha256="', async () => {
  const body = '{"test":"payload"}'
  const secret = 'meu-app-secret'
  const hex = await computeMetaSignature(body, secret)
  const ok = await verifyMetaSignature(body, hex, secret) // faltando "sha256="
  assertEquals(ok, false)
})

Deno.test('verifyMetaSignature - rejeita header nulo/vazio', async () => {
  const ok1 = await verifyMetaSignature('{"a":1}', null, 'secret')
  const ok2 = await verifyMetaSignature('{"a":1}', '', 'secret')
  assertEquals(ok1, false)
  assertEquals(ok2, false)
})

Deno.test('verifyMetaSignature - corpo alterado em 1 byte invalida a assinatura', async () => {
  const secret = 'meu-app-secret'
  const hex = await computeMetaSignature('{"amount":100}', secret)
  const ok = await verifyMetaSignature('{"amount":900}', `sha256=${hex}`, secret)
  assertEquals(ok, false)
})

Deno.test('verifyMetaSignature - falha fechado quando secret está vazio (ex.: env var não configurada), sem nem tentar calcular o HMAC', async () => {
  // Achado real ao escrever este teste: crypto.subtle.importKey lança
  // "DataError: Key length is zero" pra chave vazia (Deno rejeita HMAC de
  // comprimento zero) -- ou seja, sem o guard `if (!secret) return false`
  // ANTES de chamar computeMetaSignature, um secret vazio faria
  // verifyMetaSignature LANÇAR uma exceção não tratada (potencial 500 no
  // endpoint público) em vez de simplesmente recusar a requisição. O guard
  // intercepta antes de chegar em crypto.subtle -- por isso este teste passa
  // um header qualquer sem precisar computar um HMAC de chave vazia de verdade.
  const ok = await verifyMetaSignature('{"test":"payload"}', 'sha256=' + '0'.repeat(64), '')
  assertEquals(ok, false)
})
