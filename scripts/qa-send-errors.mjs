// QA dos classifiers de erro de envio (WhatsApp + Email).
// Roda: node scripts/qa-send-errors.mjs
//
// Logica copiada de supabase/functions/_shared/send-errors.ts (mantida em
// sync manualmente pra permitir testes sem dependencia de tsx/ts-node).

function classifyWhatsAppError(rawError) {
  const e = (rawError || '').toLowerCase()
  if (e.includes('"exists":false') || e.includes("'exists':false") || e.includes('exists:false') || e.includes('exists" : false')) {
    return { kind: 'invalid_number', message: 'Número não possui conta no WhatsApp.' }
  }
  if (e.includes('invalid number') || e.includes('invalid phone') || e.includes('number format') || e.includes('jid invalid')) {
    return { kind: 'invalid_format', message: 'Formato de telefone inválido.' }
  }
  // Connection Closed = instancia caiu / possivel ban Meta 24h
  if (e.includes('connection closed')) {
    return { kind: 'instance_disconnected', message: 'Conexão encerrada — possível ban 24h.' }
  }
  if (e.includes('not logged') || e.includes('instance not found') ||
      e.includes('disconnect') || e.includes('not connected') || e.startsWith('401') ||
      (e.includes('unauthorized') && e.includes('instance'))) {
    return { kind: 'instance_disconnected', message: 'Instância do WhatsApp desconectada.' }
  }
  if (e.startsWith('403') || (e.includes('forbidden') && !e.includes('blocked'))) {
    return { kind: 'instance_unauthorized', message: 'API do WhatsApp recusou a credencial.' }
  }
  if (e.startsWith('429') || e.includes('too many requests') || e.includes('rate limit')) {
    return { kind: 'rate_limited', message: 'WhatsApp está limitando o ritmo.' }
  }
  if (e.startsWith('500') || e.startsWith('502') || e.startsWith('503') || e.startsWith('504') ||
      e.includes('internal server error') || e.includes('bad gateway') || e.includes('gateway timeout')) {
    return { kind: 'server_error', message: 'Servidor do WhatsApp respondeu com erro.' }
  }
  if (e.includes('econnrefused') || e.includes('etimedout') || e.includes('enotfound') ||
      e.includes('timeout') || e.includes('fetch failed') || e.includes('network')) {
    return { kind: 'network', message: 'Falha de conexão com WhatsApp.' }
  }
  return { kind: 'unknown', message: 'Erro inesperado no WhatsApp.' }
}

function classifyEmailError(rawError) {
  const e = (rawError || '').toLowerCase()
  // Auth ANTES de blocked (535 5.7.8 confunde os dois)
  if (/\b53[05]\b/.test(e) || e.includes('authentication') || e.includes('invalid login') ||
      e.includes('username and password') || e.includes('auth failed') || e.includes('credentials')) {
    return { kind: 'auth_failure', message: 'Auth SMTP.' }
  }
  if (/\b5\.1\.[01]\b/.test(e) || /\b5\.4\.1\b/.test(e) ||
      e.includes('user unknown') || e.includes('no such user') ||
      e.includes('recipient address rejected') || e.includes('mailbox unavailable') || e.includes('does not exist')) {
    return { kind: 'recipient_inexistent', message: 'Mailbox não existe.' }
  }
  if (/\b5\.7\.[0-9]\b/.test(e) || e.includes('blocked') || e.includes('blacklist') || e.includes('spam') ||
      e.includes('reputation') || e.includes('policy violation')) {
    if (e.includes('relay') || e.includes('not allowed to send')) {
      return { kind: 'relay_denied', message: 'Relay não permitido.' }
    }
    return { kind: 'recipient_blocked', message: 'E-mail rejeitado por anti-spam.' }
  }
  if (/\b[45]\.4\.5\b/.test(e) || e.includes('quota') || e.includes('mailbox full') || e.includes('storage full') || e.includes('over limit')) {
    return { kind: 'quota_exceeded', message: 'Caixa cheia.' }
  }
  if (/\b421\b/.test(e) || /\b4\.7\.[0-9]\b/.test(e) ||
      e.includes('too many') || e.includes('rate limit') || e.includes('throttle') || e.includes('try later')) {
    return { kind: 'rate_limited', message: 'SMTP rate limit.' }
  }
  if (e.includes('tls') || e.includes('ssl') || e.includes('certificate') || e.includes('handshake')) {
    return { kind: 'tls_error', message: 'TLS/SSL.' }
  }
  if (e.includes('econnrefused') || e.includes('etimedout') || e.includes('enotfound') ||
      e.includes('timeout') || e.includes('connect') || e.includes('host')) {
    return { kind: 'connection', message: 'Conexão SMTP.' }
  }
  if (/\b550\b/.test(e) || /\b553\b/.test(e) || e.includes('invalid address') ||
      e.includes('malformed') || e.includes('invalid recipient')) {
    return { kind: 'recipient_invalid', message: 'E-mail inválido.' }
  }
  return { kind: 'unknown', message: 'Erro desconhecido.' }
}

// ─── TESTS ──────────────────────────────────────────────────────────────

let pass = 0, fail = 0
function test(name, expected, actual) {
  const ok = expected === actual
  if (ok) { console.log(`✅ ${name}`); pass++ }
  else { console.log(`❌ ${name} — esperado=${expected} recebido=${actual}`); fail++ }
}

console.log('\n══════════════════════════════════════════════════════════')
console.log('  QA: classifyWhatsAppError')
console.log('══════════════════════════════════════════════════════════')

// Caso real do user (Evolution API)
test('exists:false (caso real do screenshot)',
  'invalid_number',
  classifyWhatsAppError('{"status":400,"error":"Bad Request","response":{"message":[{"jid":"558235216041@s.whatsapp.net","exists":false,"number":"558235216041"}]}}').kind)

test('exists com espaço', 'invalid_number',
  classifyWhatsAppError('"exists" : false').kind)

test('invalid number text', 'invalid_format',
  classifyWhatsAppError('Invalid phone number format').kind)

test('jid invalid', 'invalid_format',
  classifyWhatsAppError('jid invalid').kind)

test('connection closed', 'instance_disconnected',
  classifyWhatsAppError('Connection closed by remote peer').kind)

test('not connected', 'instance_disconnected',
  classifyWhatsAppError('Instance not connected').kind)

test('not logged in', 'instance_disconnected',
  classifyWhatsAppError('Not logged in').kind)

test('401 status', 'instance_disconnected',
  classifyWhatsAppError('401 Unauthorized').kind)

test('instance not found', 'instance_disconnected',
  classifyWhatsAppError('Instance not found').kind)

test('403 forbidden', 'instance_unauthorized',
  classifyWhatsAppError('403 Forbidden').kind)

test('429 too many', 'rate_limited',
  classifyWhatsAppError('429 Too Many Requests').kind)

test('rate limit', 'rate_limited',
  classifyWhatsAppError('Rate limit exceeded').kind)

test('500 internal (genuino, sem connection closed)', 'server_error',
  classifyWhatsAppError('500 Internal Server Error').kind)

// CASO REAL DO USER: Evolution retorna 500 mas a message é "Connection Closed"
// — DEVE ser instance_disconnected, NAO server_error (senao continua disparando)
test('500 + Connection Closed (caso real do screenshot)', 'instance_disconnected',
  classifyWhatsAppError('{"status":500,"error":"Internal Server Error","response":{"message":"Connection Closed"}}').kind)

test('502 bad gateway', 'server_error',
  classifyWhatsAppError('502 Bad Gateway').kind)

test('ECONNREFUSED', 'network',
  classifyWhatsAppError('ECONNREFUSED').kind)

test('ETIMEDOUT', 'network',
  classifyWhatsAppError('ETIMEDOUT').kind)

test('fetch failed', 'network',
  classifyWhatsAppError('fetch failed').kind)

test('mensagem aleatória → unknown', 'unknown',
  classifyWhatsAppError('algum erro completamente novo').kind)

console.log('\n══════════════════════════════════════════════════════════')
console.log('  QA: classifyEmailError')
console.log('══════════════════════════════════════════════════════════')

test('5.1.1 user unknown', 'recipient_inexistent',
  classifyEmailError('554 5.1.1 User unknown').kind)

test('mailbox unavailable', 'recipient_inexistent',
  classifyEmailError('Mailbox unavailable').kind)

test('no such user', 'recipient_inexistent',
  classifyEmailError('550 No such user here').kind)

test('5.7.1 blocked', 'recipient_blocked',
  classifyEmailError('5.7.1 Message blocked due to spam policy').kind)

test('blacklist', 'recipient_blocked',
  classifyEmailError('Sender IP in blacklist').kind)

test('5.7.1 relay denied', 'relay_denied',
  classifyEmailError('5.7.1 Relay not allowed to send').kind)

test('mailbox full', 'quota_exceeded',
  classifyEmailError('Mailbox full').kind)

test('quota exceeded', 'quota_exceeded',
  classifyEmailError('5.4.5 quota exceeded').kind)

test('421 try later', 'rate_limited',
  classifyEmailError('421 4.7.0 Try again later').kind)

test('too many', 'rate_limited',
  classifyEmailError('Too many connections').kind)

test('535 auth', 'auth_failure',
  classifyEmailError('535 5.7.8 Authentication failed: invalid login').kind)

test('username and password not accepted', 'auth_failure',
  classifyEmailError('Username and password not accepted').kind)

test('TLS handshake', 'tls_error',
  classifyEmailError('TLS handshake failed').kind)

test('SSL cert', 'tls_error',
  classifyEmailError('SSL certificate verify failed').kind)

test('ECONNREFUSED smtp', 'connection',
  classifyEmailError('ECONNREFUSED 192.168.1.1:587').kind)

test('connect timeout', 'connection',
  classifyEmailError('connect ETIMEDOUT smtp.example.com').kind)

test('550 invalid', 'recipient_invalid',
  classifyEmailError('550 Invalid address').kind)

test('553 malformed', 'recipient_invalid',
  classifyEmailError('553 Malformed sender').kind)

test('mensagem nova → unknown', 'unknown',
  classifyEmailError('algum erro novo do servidor').kind)

console.log('\n══════════════════════════════════════════════════════════')
console.log(`  Total: ${pass} passou / ${fail} falhou`)
console.log('══════════════════════════════════════════════════════════\n')

process.exit(fail > 0 ? 1 : 0)
