import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { calcRetryAfter, isRetryEligible, MAX_RETRIES } from './retry-policy.ts'

// Fase 1.5: send-email nunca usava isRetryEligible/calcRetryAfter antes desta
// correção — todo erro de envio virava 'falhou' permanente, mesmo um timeout
// de SMTP pontual. Este teste trava a classificação certa por tipo de erro
// (mesmos kinds retornados por classifyEmailError, ver _shared/send-errors.ts)
// pros dois canais (email e whatsapp) que compartilham este módulo.

Deno.test('isRetryEligible - erros transientes de e-mail são elegíveis a retry', () => {
  assertEquals(isRetryEligible('rate_limited', 0), true)
  assertEquals(isRetryEligible('connection', 0), true)
  assertEquals(isRetryEligible('server_error', 0), true)
  assertEquals(isRetryEligible('tls_error', 0), true)
  assertEquals(isRetryEligible('quota_exceeded', 0), true)
  assertEquals(isRetryEligible('relay_denied', 0), true)
  assertEquals(isRetryEligible('unknown', 0), true)
})

Deno.test('isRetryEligible - erros permanentes de e-mail NUNCA são elegíveis a retry', () => {
  assertEquals(isRetryEligible('recipient_inexistent', 0), false)
  assertEquals(isRetryEligible('recipient_blocked', 0), false)
  assertEquals(isRetryEligible('recipient_invalid', 0), false)
  assertEquals(isRetryEligible('auth_failure', 0), false)
  assertEquals(isRetryEligible('missing_email', 0), false)
})

Deno.test('isRetryEligible - esgota após MAX_RETRIES tentativas mesmo sendo transiente', () => {
  assertEquals(isRetryEligible('connection', MAX_RETRIES - 1), true)
  assertEquals(isRetryEligible('connection', MAX_RETRIES), false)
  assertEquals(isRetryEligible('connection', MAX_RETRIES + 1), false)
})

Deno.test('calcRetryAfter - backoff exponencial em segundos (60s, 120s, 240s)', () => {
  const now = Date.now()
  const first = new Date(calcRetryAfter(0)).getTime() - now
  const second = new Date(calcRetryAfter(1)).getTime() - now
  const third = new Date(calcRetryAfter(2)).getTime() - now
  // Tolerância de alguns ms pela execução do teste em si
  const near = (ms: number, expectedSeconds: number) => Math.abs(ms - expectedSeconds * 1000) < 2000
  assertEquals(near(first, 60), true)
  assertEquals(near(second, 120), true)
  assertEquals(near(third, 240), true)
})

Deno.test('isRetryEligible - erros permanentes da API oficial do WhatsApp NUNCA são elegíveis a retry', () => {
  assertEquals(isRetryEligible('outside_24h_window', 0), false)
  assertEquals(isRetryEligible('template_invalid', 0), false)
  assertEquals(isRetryEligible('billing_not_configured', 0), false)
})

Deno.test('isRetryEligible - unsupported_by_provider NUNCA é elegível a retry (ex.: grupo via API oficial)', () => {
  assertEquals(isRetryEligible('unsupported_by_provider', 0), false)
})
