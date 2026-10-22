import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { classifyMetaError } from './meta-errors.ts'
import { isTransientError } from '../retry-policy.ts'

Deno.test('classifyMetaError - mapeia cada código de erro real da Meta pro kind certo', () => {
  const errorJson = (code: number) => JSON.stringify({ error: { code } })
  assertEquals(classifyMetaError(errorJson(131047)), 'outside_24h_window')
  assertEquals(classifyMetaError(errorJson(131026)), 'invalid_number')
  assertEquals(classifyMetaError(errorJson(133010)), 'instance_disconnected')
  assertEquals(classifyMetaError(errorJson(130429)), 'rate_limited')
  assertEquals(classifyMetaError(errorJson(131048)), 'rate_limited')
  assertEquals(classifyMetaError(errorJson(190)), 'instance_unauthorized')
  assertEquals(classifyMetaError(errorJson(132000)), 'template_invalid')
  assertEquals(classifyMetaError(errorJson(132001)), 'template_invalid')
  assertEquals(classifyMetaError(errorJson(132005)), 'template_invalid')
  assertEquals(classifyMetaError(errorJson(132012)), 'template_invalid')
  assertEquals(classifyMetaError(errorJson(131042)), 'billing_not_configured')
  // Fase 3 (Bloco 1): códigos novos de templates ricos/mídia/marketing.
  assertEquals(classifyMetaError(errorJson(132007)), 'template_invalid')
  assertEquals(classifyMetaError(errorJson(132015)), 'template_invalid')
  assertEquals(classifyMetaError(errorJson(132016)), 'template_invalid')
  assertEquals(classifyMetaError(errorJson(131008)), 'media_unavailable')
  assertEquals(classifyMetaError(errorJson(131009)), 'media_unavailable')
  assertEquals(classifyMetaError(errorJson(131049)), 'meta_marketing_limited')
  assertEquals(classifyMetaError(errorJson(131050)), 'marketing_opted_out')
  // BSUID (abril/2026): "recipients por BSUID não são suportados para esta mensagem"
  // (ex.: template de autenticação) -- permanente, nunca adianta retentar.
  assertEquals(classifyMetaError(errorJson(131062)), 'bsuid_unsupported')
  assertEquals(isTransientError('bsuid_unsupported'), false)
})

Deno.test('classifyMetaError - código desconhecido cai em unknown', () => {
  assertEquals(classifyMetaError(JSON.stringify({ error: { code: 999999 } })), 'unknown')
  assertEquals(classifyMetaError(JSON.stringify({ error: { message: 'x' } })), 'unknown')
})

Deno.test('classifyMetaError - JSON inválido cai em unknown sem lançar', () => {
  assertEquals(classifyMetaError('não é json'), 'unknown')
})

// Achado real: metaGraphPost (meta.ts) prefixa com "NETWORK_ERROR:" quando o
// catch captura falha de rede/timeout do NOSSO lado (fetch nunca completou) --
// isso NÃO é JSON, então sem a checagem dedicada abaixo cairia no mesmo
// fallback 'unknown' de um JSON inválido qualquer, e 'unknown' é retentado
// automaticamente (risco de duplicar a mensagem se a Meta já tiver processado
// o envio antes do timeout). Mesmo raciocínio de send_timeout no lado
// Evolution (_shared/send-errors.ts).
Deno.test('classifyMetaError - falha de rede/timeout do nosso lado (NETWORK_ERROR:) retorna send_timeout, não unknown', () => {
  assertEquals(classifyMetaError('NETWORK_ERROR:TimeoutError: The operation was aborted due to timeout'), 'send_timeout')
  assertEquals(classifyMetaError('NETWORK_ERROR:error sending request for url'), 'send_timeout')
})

Deno.test('classifyMetaError - send_timeout fica fora de TRANSIENT_ERRORS (retry-policy.ts) e não é retentado automaticamente', () => {
  const kind = classifyMetaError('NETWORK_ERROR:qualquer falha de fetch')
  assertEquals(kind, 'send_timeout')
  assertEquals(isTransientError(kind), false)
})

Deno.test('classifyMetaError - erro HTTP real da Meta (JSON válido) continua classificado normalmente, nunca como send_timeout', () => {
  // Confirma que o novo branch NETWORK_ERROR: não interfere na classificação
  // de erros reais -- só dispara quando o rawBody começa literalmente com o
  // prefixo, nunca por coincidência num JSON de erro real da Graph API.
  assertEquals(classifyMetaError(JSON.stringify({ error: { code: 131047 } })), 'outside_24h_window')
})

// Achado real (2026-10-21, campanha de teste "QA MCP Meta Oficial"): enviar
// template pro mesmo número conectado à instância devolveu só "(#100) Invalid
// parameter" (OAuthException), sem subcódigo -- indistinguível de 'unknown'.
// meta-dispatch.ts detecta a condição ANTES de chamar a Meta e sintetiza este
// prefixo (mesmo padrão de NETWORK_ERROR:/SELF_SEND_BLOCKED: acima).
Deno.test('classifyMetaError - auto-envio (SELF_SEND_BLOCKED:) retorna self_send_blocked, não unknown', () => {
  assertEquals(classifyMetaError('SELF_SEND_BLOCKED: destinatário é o mesmo número conectado à instância remetente'), 'self_send_blocked')
})

Deno.test('classifyMetaError - self_send_blocked fica fora de TRANSIENT_ERRORS e não é retentado automaticamente', () => {
  const kind = classifyMetaError('SELF_SEND_BLOCKED: qualquer mensagem')
  assertEquals(kind, 'self_send_blocked')
  assertEquals(isTransientError(kind), false)
})
