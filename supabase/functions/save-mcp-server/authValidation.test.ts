import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { validateAuthFields, buildVaultSecretValue } from './authValidation.ts'

Deno.test('validateAuthFields - none é sempre válido', () => {
  assertEquals(validateAuthFields({ auth_type: 'none' }), { valid: true })
})

Deno.test('validateAuthFields - bearer exige token', () => {
  assertEquals(validateAuthFields({ auth_type: 'bearer' }).valid, false)
  assertEquals(validateAuthFields({ auth_type: 'bearer', bearer_token: 'abc' }).valid, true)
})

Deno.test('validateAuthFields - basic exige usuário e senha', () => {
  assertEquals(validateAuthFields({ auth_type: 'basic', basic_username: 'joao' }).valid, false)
  assertEquals(validateAuthFields({ auth_type: 'basic', basic_username: 'joao', basic_password: '123' }).valid, true)
})

Deno.test('validateAuthFields - custom_headers exige ao menos 1 par válido', () => {
  assertEquals(validateAuthFields({ auth_type: 'custom_headers', custom_headers: [] }).valid, false)
  assertEquals(validateAuthFields({ auth_type: 'custom_headers', custom_headers: [{ name: '', value: 'x' }] }).valid, false)
  assertEquals(validateAuthFields({ auth_type: 'custom_headers', custom_headers: [{ name: 'X-Key', value: 'x' }] }).valid, true)
})

Deno.test('validateAuthFields - oauth_client_credentials exige token_url, client_id e client_secret', () => {
  assertEquals(validateAuthFields({ auth_type: 'oauth_client_credentials', oauth_client_id: 'id' }).valid, false)
  assertEquals(validateAuthFields({
    auth_type: 'oauth_client_credentials',
    oauth_token_url: 'https://auth.example.com/token',
    oauth_client_id: 'id',
    oauth_client_secret: 'secret',
  }).valid, true)
})

Deno.test('buildVaultSecretValue - none não gera segredo', () => {
  assertEquals(buildVaultSecretValue({ auth_type: 'none' }), null)
})

Deno.test('buildVaultSecretValue - basic concatena usuário:senha', () => {
  assertEquals(buildVaultSecretValue({ auth_type: 'basic', basic_username: 'joao', basic_password: '123' }), 'joao:123')
})

Deno.test('buildVaultSecretValue - custom_headers serializa a lista em JSON', () => {
  const value = buildVaultSecretValue({ auth_type: 'custom_headers', custom_headers: [{ name: 'X-Key', value: 'abc' }] })
  assertEquals(value, JSON.stringify([{ name: 'X-Key', value: 'abc' }]))
})

Deno.test('buildVaultSecretValue - oauth_client_credentials serializa só o client_secret', () => {
  const value = buildVaultSecretValue({ auth_type: 'oauth_client_credentials', oauth_client_secret: 'shh' })
  assertEquals(value, JSON.stringify({ client_secret: 'shh' }))
})
