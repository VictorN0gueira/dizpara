import { assert, assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import {
  maskEmail, needsNotice, NOTICE_MIN_DAYS, parseNoticeRequest, runNotice, runTestSend,
  type NoticeDeps, type NoticeRequest, type NoticeUser,
} from './terms-notice-run.ts'

// Aviso de mudança dos Termos/Política (seção 10 da Política). As regras que importam: nunca avisar quem já está na versão nova,
// 1 e-mail por pessoa e versão, falha de um não derruba os outros, orçamento de 50 s (o runtime mata aos 60 s), dry_run sem efeito.

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-10-10T12:00:00Z')
const EFFECTIVE_OK = new Date(NOW + 31 * DAY).toISOString()
const VERSION = '2026-11-accept'

// ── parseNoticeRequest ──────────────────────────────────────────────────────────────────────────────────────────────────────────
function ok(over: Record<string, unknown> = {}) {
  return parseNoticeRequest({ version: VERSION, effective_at: EFFECTIVE_OK, changes: ['Item A'], ...over }, NOW)
}

Deno.test('parse: pedido válido', () => {
  const r = ok()
  assert(r.ok)
  if (r.ok) assertEquals(r.value, { version: VERSION, effectiveAt: EFFECTIVE_OK, changes: ['Item A'], dryRun: false, testRecipient: null })
})

Deno.test('parse: a vigência precisa ser >= agora + 30 dias, com limite INCLUSIVO (relógio do servidor)', () => {
  assert(ok({ effective_at: new Date(NOW + NOTICE_MIN_DAYS * DAY).toISOString() }).ok)
  const r = ok({ effective_at: new Date(NOW + NOTICE_MIN_DAYS * DAY - 1).toISOString() })
  assert(!r.ok)
  if (!r.ok) { assertEquals(r.status, 422); assert(r.error.includes('30 dias')) }
})

Deno.test('parse: versão fora do formato AAAA-MM[letra]-accept é recusada (sufixo de dia, maiúscula, vazia)', () => {
  for (const version of ['2026-10-05-accept', '2026-10D-accept', '2026-10', '', 42, null]) {
    const r = ok({ version })
    assert(!r.ok, String(version))
    if (!r.ok) assertEquals(r.status, 422)
  }
})

Deno.test('parse: vigência inválida e lista de mudanças vazia/enorme/mal formada são recusadas', () => {
  assert(!ok({ effective_at: 'amanhã' }).ok)
  assert(!ok({ changes: [] }).ok)
  assert(!ok({ changes: 'texto' }).ok)
  assert(!ok({ changes: ['  '] }).ok)
  assert(!ok({ changes: ['x'.repeat(501)] }).ok)
  assert(!ok({ changes: Array.from({ length: 21 }, () => 'x') }).ok)
})

Deno.test('parse: dry_run + test_recipient juntos é ambíguo; e-mail de teste inválido é recusado', () => {
  assert(!ok({ dry_run: true, test_recipient: 'a@b.com' }).ok)
  assert(!ok({ test_recipient: 'sem-arroba' }).ok)
  const r = ok({ test_recipient: 'a@b.com' })
  assert(r.ok)
  if (r.ok) assertEquals(r.value.testRecipient, 'a@b.com')
})

Deno.test('parse: effective_at precisa de FUSO explicito (Z ou +hh:mm) — data/hora sem fuso muda o dia do e-mail', () => {
  const iso = new Date(NOW + 31 * DAY).toISOString() // 2026-11-10T12:00:00.000Z
  for (const effective_at of [iso.slice(0, 10), iso.slice(0, 19), iso.slice(0, 19).replace('T', ' ')]) {
    const r = ok({ effective_at })
    assert(!r.ok, effective_at)
    if (!r.ok) { assertEquals(r.status, 422); assert(r.error.includes('fuso'), r.error) }
  }
  assert(ok({ effective_at: iso }).ok)                                  // Z com milissegundos
  assert(ok({ effective_at: iso.slice(0, 19) + 'Z' }).ok)               // Z sem milissegundos
  assert(ok({ effective_at: iso.slice(0, 19) + '-03:00' }).ok)          // offset de Brasilia
})

Deno.test('parse: mes da versao precisa ser 01-12 (a migration 601 recusa o resto no aceite)', () => {
  for (const version of ['2026-13-accept', '2026-00-accept', '2026-99b-accept']) {
    const r = ok({ version })
    assert(!r.ok, version)
    if (!r.ok) assertEquals(r.status, 422)
  }
  assert(ok({ version: '2026-12-accept' }).ok)
  assert(ok({ version: '2026-10d-accept' }).ok)
})

Deno.test('parse: dry_run presente e NAO booleano e recusado (um "teste" nunca vira envio real por engano)', () => {
  for (const dry_run of ['true', 'false', 'yes', 1, 0, null, {}, []]) {
    const r = ok({ dry_run })
    assert(!r.ok, String(dry_run))
    if (!r.ok) assertEquals(r.status, 422)
  }
  assert(ok({ dry_run: true }).ok)
  assert(ok({ dry_run: false }).ok)
  assert(ok().ok) // ausente continua valendo (envio real)
})

// ── helpers puros ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
Deno.test('needsNotice: só quem aceitou uma versão ANTERIOR (null = nunca aceitou, não é avisado por e-mail)', () => {
  assertEquals(needsNotice('2026-10c-accept', VERSION), true)
  assertEquals(needsNotice('2026-05', VERSION), true)            // backfill: usuário antigo, será bloqueado
  assertEquals(needsNotice(VERSION, VERSION), false)
  assertEquals(needsNotice('2026-12-accept', VERSION), false)    // já na versão mais nova
  assertEquals(needsNotice(null, VERSION), false)
})

Deno.test('maskEmail: nunca devolve o endereço inteiro', () => {
  assertEquals(maskEmail('joao@dominio.com'), 'j***@dominio.com')
  assertEquals(maskEmail('a@b.co'), 'a***@b.co')
  assertEquals(maskEmail('sem-arroba'), '***')
})

// ── runNotice ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
interface Harness {
  deps: NoticeDeps
  sent: { to: string; name: string; isTest: boolean }[]
  claims: string[]
  finished: { userId: string; status: string; error?: string }[]
  /** userIds para os quais a checagem "o e-mail saiu?" foi consultada. */
  deliveryChecks: string[]
}

function req(over: Partial<NoticeRequest> = {}): NoticeRequest {
  return { version: VERSION, effectiveAt: EFFECTIVE_OK, changes: ['Item A'], dryRun: false, testRecipient: null, ...over }
}

function harness(opts: {
  users: NoticeUser[]
  emails: Record<string, string | null>
  notified?: string[]
  failFor?: string[]
  truncated?: boolean
  clockStepMs?: number
  /** Reservas 'sending' vencidas (a chamada que reservou caiu antes de gravar o resultado). */
  stale?: { userId: string; reservedAt: string }[]
  /** userIds cujo e-mail consta como enviado no transactional_send_log. */
  delivered?: string[]
  /** userIds para os quais a checagem do log lanca erro (nao da pra saber se saiu). */
  deliveryCheckFails?: string[]
  /** userIds cuja leitura do e-mail (auth) lanca erro: falha passageira, diferente de "sem e-mail". */
  emailErrors?: string[]
  /** e-mails cujo envio falha de forma AMBIGUA (timeout/conexao caida: o SMTP pode ter aceitado). */
  ambiguousFor?: string[]
}): Harness {
  const h: Harness = { deps: null as unknown as NoticeDeps, sent: [], claims: [], finished: [], deliveryChecks: [] }
  // 'sending' ou 'sent' = o indice unico parcial da 604; 'failed' libera a vaga.
  const active = new Set(opts.notified ?? [])
  let clock = 0
  h.deps = {
    listUsers: () => Promise.resolve({ users: opts.users, truncated: opts.truncated ?? false }),
    notifiedUserIds: () => Promise.resolve(new Set(active)),
    getEmail: id => opts.emailErrors?.includes(id)
      ? Promise.reject(new Error('auth indisponivel'))
      : Promise.resolve(opts.emails[id] ?? null),
    listStaleReservations: () => Promise.resolve(opts.stale ?? []),
    wasDelivered: id => {
      h.deliveryChecks.push(id)
      return opts.deliveryCheckFails?.includes(id)
        ? Promise.reject(new Error('log indisponivel'))
        : Promise.resolve(opts.delivered?.includes(id) ?? false)
    },
    claim: id => {
      h.claims.push(id)
      if (active.has(id)) return Promise.resolve('already')
      active.add(id)
      return Promise.resolve('claimed')
    },
    send: a => {
      clock += opts.clockStepMs ?? 0
      if (opts.ambiguousFor?.includes(a.to)) return Promise.resolve({ ok: false, error: 'timeout', ambiguous: true })
      if (opts.failFor?.includes(a.to)) return Promise.resolve({ ok: false, error: 'SMTP recusou' })
      h.sent.push({ to: a.to, name: a.name, isTest: a.isTest })
      return Promise.resolve({ ok: true, messageId: `m-${h.sent.length}` })
    },
    finish: (userId, r) => {
      h.finished.push({ userId, status: r.status, error: r.status === 'failed' ? r.error : undefined })
      if (r.status === 'failed') active.delete(userId)
      return Promise.resolve()
    },
    nowMs: () => clock,
  }
  return h
}

const U = (id: string, terms_version: string | null, name = id): NoticeUser => ({ id, name, terms_version })

Deno.test('runNotice: avisa só quem precisa, 1 e-mail cada, e registra o resultado', async () => {
  const h = harness({
    users: [U('a', '2026-10c-accept'), U('b', VERSION), U('c', null), U('d', '2026-09-accept')],
    emails: { a: 'a@x.com', b: 'b@x.com', c: 'c@x.com', d: 'd@x.com' },
  })
  const r = await runNotice(req(), h.deps)
  assertEquals(h.sent.map(s => s.to), ['a@x.com', 'd@x.com'])
  assertEquals(r.eligible, 2)
  assertEquals(r.sent, 2)
  assertEquals(r.failed, 0)
  assertEquals(r.pending, 0)
  assertEquals(h.finished.map(f => f.status), ['sent', 'sent'])
})

Deno.test('runNotice: segunda execução não reenvia a quem já foi avisado', async () => {
  const h = harness({ users: [U('a', '2026-10c-accept')], emails: { a: 'a@x.com' }, notified: ['a'] })
  const r = await runNotice(req(), h.deps)
  assertEquals(h.sent.length, 0)
  assertEquals(r.sent, 0)
  assertEquals(r.eligible, 0)
})

Deno.test('runNotice: reserva perdida para outra chamada simultânea => não envia e não conta como falha', async () => {
  const h = harness({ users: [U('a', '2026-10c-accept')], emails: { a: 'a@x.com' } })
  h.deps.notifiedUserIds = () => Promise.resolve(new Set()) // a listagem ainda não viu a outra chamada…
  h.deps.claim = () => Promise.resolve('already')           // …mas a reserva atômica viu
  const r = await runNotice(req(), h.deps)
  assertEquals(h.sent.length, 0)
  assertEquals(r.alreadyClaimed, 1)
  assertEquals(r.failed, 0)
})

Deno.test('runNotice: usuário sem e-mail vira failed e NÃO impede os demais', async () => {
  const h = harness({
    users: [U('a', '2026-10c-accept'), U('b', '2026-10c-accept')],
    emails: { a: null, b: 'b@x.com' },
  })
  const r = await runNotice(req(), h.deps)
  assertEquals(h.sent.map(s => s.to), ['b@x.com'])
  assertEquals(r.failed, 1)
  assertEquals(r.sent, 1)
  assertEquals(h.finished[0].status, 'failed')
})

Deno.test('runNotice: falha de SMTP de um destinatário registra failed e segue', async () => {
  const h = harness({
    users: [U('a', '2026-10c-accept'), U('b', '2026-10c-accept')],
    emails: { a: 'a@x.com', b: 'b@x.com' },
    failFor: ['a@x.com'],
  })
  const r = await runNotice(req(), h.deps)
  assertEquals(r.failed, 1)
  assertEquals(r.sent, 1)
  assertEquals(h.finished.find(f => f.userId === 'a')?.error, 'SMTP recusou')
})

Deno.test('runNotice: orçamento de tempo — para antes de estourar e devolve pending (nova chamada continua)', async () => {
  const users = ['a', 'b', 'c', 'd'].map(id => U(id, '2026-10c-accept'))
  const emails = Object.fromEntries(users.map(u => [u.id, `${u.id}@x.com`]))
  // cada envio "gasta" 25 s: depois do 1º (25 s), 25 + 20 s de pior caso <= 50 s ainda cabe; depois do 2º (50 s) não cabe mais
  const h = harness({ users, emails, clockStepMs: 25_000 })
  const r = await runNotice(req(), h.deps)
  assertEquals(r.sent, 2)
  assertEquals(r.pending, 2)
})

Deno.test('runNotice: dry_run não reserva, não envia, não grava — só conta e mascara', async () => {
  const h = harness({
    users: [U('a', '2026-10c-accept'), U('b', '2026-09-accept'), U('c', '2026-10c-accept')],
    emails: { a: 'ana@x.com', b: null, c: 'cris@y.com' },
    notified: ['c'],
  })
  const r = await runNotice(req({ dryRun: true }), h.deps)
  assertEquals(h.claims.length, 0)
  assertEquals(h.sent.length, 0)
  assertEquals(h.finished.length, 0)
  assertEquals(r.eligible, 2)
  assertEquals(r.pending, 2)
  assertEquals(r.masked, ['a***@x.com', '(sem e-mail)'])
  assert(!JSON.stringify(r).includes('ana@x.com'))
})

const STALE = [{ userId: 'a', reservedAt: '2026-10-10T11:00:00Z' }]

Deno.test('runNotice: reserva VENCIDA sem envio confirmado volta para a fila e o usuario e avisado na MESMA chamada', async () => {
  const h = harness({ users: [U('a', '2026-10c-accept')], emails: { a: 'a@x.com' }, notified: ['a'], stale: STALE })
  const r = await runNotice(req(), h.deps)
  assertEquals(h.finished[0], { userId: 'a', status: 'failed', error: 'reserva expirada' })
  assertEquals(h.sent.map(s => s.to), ['a@x.com'])
  assertEquals(r.sent, 1)
  assertEquals(r.staleReleased, 1)
})

Deno.test('runNotice: reserva vencida CUJO e-mail o log mostra como enviado vira sent e NAO e reenviada (sem e-mail em dobro)', async () => {
  const h = harness({ users: [U('a', '2026-10c-accept')], emails: { a: 'a@x.com' }, notified: ['a'], stale: STALE, delivered: ['a'] })
  const r = await runNotice(req(), h.deps)
  assertEquals(h.finished.map(f => f.status), ['sent'])
  assertEquals(h.sent.length, 0)
  assertEquals(r.staleRecovered, 1)
  assertEquals(r.eligible, 0)
})

Deno.test('runNotice: se NAO da pra saber se o e-mail saiu (log indisponivel), a reserva fica como esta — nunca reenvia no escuro — e os demais seguem', async () => {
  const h = harness({
    users: [U('a', '2026-10c-accept'), U('b', '2026-10c-accept')],
    emails: { a: 'a@x.com', b: 'b@x.com' },
    notified: ['a'], stale: STALE, deliveryCheckFails: ['a'],
  })
  const r = await runNotice(req(), h.deps)
  assertEquals(h.sent.map(s => s.to), ['b@x.com'])
  assertEquals(h.finished.filter(f => f.userId === 'a').length, 0)
  assertEquals(r.staleUnresolved, 1)
})

Deno.test('runNotice: dry_run NAO mexe em reserva vencida (nada de escrita)', async () => {
  const h = harness({ users: [U('a', '2026-10c-accept')], emails: { a: 'a@x.com' }, notified: ['a'], stale: STALE })
  const r = await runNotice(req({ dryRun: true }), h.deps)
  assertEquals(h.finished.length, 0)
  assertEquals(r.staleReleased + r.staleRecovered + r.staleUnresolved, 0)
})

Deno.test('runNotice: falha PASSAGEIRA ao ler o e-mail (auth) vira failed com motivo proprio, NAO "sem e-mail", e os demais seguem', async () => {
  const h = harness({
    users: [U('a', '2026-10c-accept'), U('b', '2026-10c-accept')],
    emails: { a: 'a@x.com', b: 'b@x.com' },
    emailErrors: ['a'],
  })
  const r = await runNotice(req(), h.deps)
  assertEquals(h.sent.map(s => s.to), ['b@x.com'])
  assertEquals(r.failed, 1)
  const fa = h.finished.find(f => f.userId === 'a')
  assertEquals(fa?.status, 'failed')
  assert(fa?.error?.includes('ler o e-mail'), String(fa?.error))
  assert(!fa?.error?.includes('sem e-mail'))
})

Deno.test('runNotice: dry_run com erro passageiro de auth nao quebra e nao finge "sem e-mail"', async () => {
  const h = harness({
    users: [U('a', '2026-10c-accept'), U('b', '2026-10c-accept')],
    emails: { a: 'a@x.com', b: 'bia@x.com' },
    emailErrors: ['a'],
  })
  const r = await runNotice(req({ dryRun: true }), h.deps)
  assertEquals(r.masked, ['(erro ao consultar e-mail)', 'b***@x.com'])
})

Deno.test('runNotice: envio AMBIGUO (timeout) cujo e-mail o log mostra como enviado vira sent — sem e-mail em dobro', async () => {
  const h = harness({ users: [U('a', '2026-10c-accept')], emails: { a: 'a@x.com' }, ambiguousFor: ['a@x.com'], delivered: ['a'] })
  const r = await runNotice(req(), h.deps)
  assertEquals(h.finished.map(f => f.status), ['sent'])
  assertEquals(r.sent, 1)
  assertEquals(r.failed, 0)
})

Deno.test('runNotice: envio AMBIGUO sem envio confirmado no log vira failed (volta a fila na proxima chamada)', async () => {
  const h = harness({ users: [U('a', '2026-10c-accept')], emails: { a: 'a@x.com' }, ambiguousFor: ['a@x.com'] })
  const r = await runNotice(req(), h.deps)
  assertEquals(h.finished.map(f => f.status), ['failed'])
  assertEquals(r.failed, 1)
})

Deno.test('runNotice: envio AMBIGUO e log indisponivel => NAO decide: a reserva fica sending (a rotina de vencidas resolve depois)', async () => {
  const h = harness({ users: [U('a', '2026-10c-accept')], emails: { a: 'a@x.com' }, ambiguousFor: ['a@x.com'], deliveryCheckFails: ['a'] })
  const r = await runNotice(req(), h.deps)
  assertEquals(h.finished.length, 0)
  assertEquals(r.sendUnresolved, 1)
  assertEquals(r.failed, 0)
})

Deno.test('runNotice: recusa DEFINITIVA do SMTP (nao ambigua) vira failed direto, sem consultar o log', async () => {
  const h = harness({ users: [U('a', '2026-10c-accept')], emails: { a: 'a@x.com' }, failFor: ['a@x.com'], delivered: ['a'] })
  const r = await runNotice(req(), h.deps)
  assertEquals(h.deliveryChecks.length, 0)
  assertEquals(r.failed, 1)
})

Deno.test('runNotice: lista truncada é sinalizada', async () => {
  const h = harness({ users: [U('a', '2026-10c-accept')], emails: { a: 'a@x.com' }, truncated: true })
  assertEquals((await runNotice(req(), h.deps)).truncated, true)
})

// ── runTestSend ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
Deno.test('runTestSend: manda UMA mensagem rotulada de teste ao endereço informado, sem reservar nem gravar nada', async () => {
  const h = harness({ users: [U('a', '2026-10c-accept')], emails: { a: 'a@x.com' } })
  const r = await runTestSend(req({ testRecipient: 'dono@x.com' }), h.deps)
  assertEquals(r.ok, true)
  assertEquals(h.sent, [{ to: 'dono@x.com', name: 'Teste', isTest: true }])
  assertEquals(h.claims.length, 0)
  assertEquals(h.finished.length, 0)
})

Deno.test('runTestSend: falha do SMTP é devolvida', async () => {
  const h = harness({ users: [], emails: {}, failFor: ['dono@x.com'] })
  const r = await runTestSend(req({ testRecipient: 'dono@x.com' }), h.deps)
  assertEquals(r.ok, false)
})
