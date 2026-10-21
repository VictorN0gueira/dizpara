import { assert } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { isValidCodeChallengeMethod, verifyPkce } from './pkce.ts'

// Vetor de teste da RFC 7636 Apêndice B -- o MESMO par já usado nos testes SQL da Task 2
// (mcp_oauth_test.sql): verifier -> BASE64URL(SHA256(verifier)) == challenge.
const RFC7636_VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
const RFC7636_CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'

Deno.test('verifyPkce: verifier correto bate com o challenge S256 (vetor de teste RFC 7636 Apêndice B)', async () => {
  assert(await verifyPkce(RFC7636_VERIFIER, RFC7636_CHALLENGE))
})

Deno.test('verifyPkce: verifier errado nao bate', async () => {
  const verifierErrado = 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
  assert(!(await verifyPkce(verifierErrado, RFC7636_CHALLENGE)))
})

Deno.test('verifyPkce: challenge errado (mesmo verifier) nao bate', async () => {
  assert(!(await verifyPkce(RFC7636_VERIFIER, 'challenge-completamente-diferente-aqui-123456789')))
})

Deno.test('isValidCodeChallengeMethod: so aceita literalmente "S256", rejeita "plain" e qualquer outro valor', () => {
  assert(isValidCodeChallengeMethod('S256'))
  assert(!isValidCodeChallengeMethod('plain'))
  assert(!isValidCodeChallengeMethod('s256'))
  assert(!isValidCodeChallengeMethod('S256 '))
  assert(!isValidCodeChallengeMethod(''))
  assert(!isValidCodeChallengeMethod('SHA256'))
})
