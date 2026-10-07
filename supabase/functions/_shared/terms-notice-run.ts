// Aviso de mudança dos Termos/Política (seção 10 da Política: e-mail 30 dias antes da vigência). Este módulo é o FLUXO, com as
// dependências injetadas para ser testável sem rede; a Edge Function `send-terms-notice` só liga Supabase/SMTP e chama daqui.
//
// Regras que o fluxo garante (cada uma tem teste):
//  - a vigência tem de ficar a >= 30 dias do envio, pelo relógio do SERVIDOR (limite inclusivo);
//  - só recebe quem aceitou uma versão ANTERIOR (quem já está na nova ou nunca aceitou nada não é avisado por e-mail);
//  - 1 e-mail por pessoa e versão: a RESERVA (claim) acontece ANTES do envio — duas chamadas simultâneas não mandam 2 e-mails;
//  - falha de um destinatário (sem e-mail, SMTP) é registrada e NÃO derruba os demais;
//  - orçamento de 50 s (o runtime mata a função aos 60 s sem log): para antes de estourar e devolve `pending`; uma nova chamada continua;
//  - `dry_run` não reserva, não envia, não grava e só devolve e-mails MASCARADOS.

export const NOTICE_MIN_DAYS = 30
const MAX_CHANGES = 20
const MAX_CHANGE_CHARS = 500
const VERSION_RE = /^\d{4}-\d{2}[a-z]?-accept$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const BUDGET_MS = 50_000
const PER_SEND_WORST_CASE_MS = 20_000 // SMTP: connectionTimeout 15 s + folga
const DAY_MS = 24 * 60 * 60 * 1000

export interface NoticeRequest {
  version: string
  effectiveAt: string
  changes: string[]
  dryRun: boolean
  testRecipient: string | null
}

export type ParseResult =
  | { ok: true; value: NoticeRequest }
  | { ok: false; status: number; error: string }

const bad = (error: string): ParseResult => ({ ok: false, status: 422, error })

export function parseNoticeRequest(body: unknown, nowMs: number): ParseResult {
  if (typeof body !== 'object' || body === null) return { ok: false, status: 400, error: 'Corpo inválido' }
  const b = body as Record<string, unknown>

  if (typeof b.version !== 'string' || !VERSION_RE.test(b.version)) return bad('version fora do formato AAAA-MM[letra]-accept')
  if (typeof b.effective_at !== 'string' || Number.isNaN(Date.parse(b.effective_at))) return bad('effective_at inválido')
  if (Date.parse(b.effective_at) < nowMs + NOTICE_MIN_DAYS * DAY_MS) {
    return bad(`A vigência precisa ser no mínimo ${NOTICE_MIN_DAYS} dias depois de agora (relógio do servidor)`)
  }
  if (!Array.isArray(b.changes) || b.changes.length < 1 || b.changes.length > MAX_CHANGES) return bad(`changes precisa ter de 1 a ${MAX_CHANGES} itens`)
  const changes: string[] = []
  for (const c of b.changes) {
    if (typeof c !== 'string' || c.trim() === '' || c.length > MAX_CHANGE_CHARS) return bad(`cada item de changes precisa ter de 1 a ${MAX_CHANGE_CHARS} caracteres`)
    changes.push(c.trim())
  }
  // `dry_run` e a trava de seguranca de uma acao IRREVERSIVEL (e-mail a clientes): presente e nao booleano ("true" como texto) nao pode
  // virar envio real em silencio quando a aprovacao do texto ja estiver ligada.
  if ('dry_run' in b && typeof b.dry_run !== 'boolean') return bad('dry_run precisa ser true ou false (booleano)')
  const dryRun = b.dry_run === true
  const testRecipient = typeof b.test_recipient === 'string' && b.test_recipient !== '' ? b.test_recipient : null
  if (b.test_recipient != null && b.test_recipient !== '' && (testRecipient === null || !EMAIL_RE.test(testRecipient))) return bad('test_recipient inválido')
  if (dryRun && testRecipient) return bad('dry_run e test_recipient não podem ser usados juntos')

  return { ok: true, value: { version: b.version, effectiveAt: b.effective_at, changes, dryRun, testRecipient } }
}

/** Precisa do aviso quem aceitou uma versão ANTERIOR (ordenação bit a bit, igual ao servidor). `null` = nunca aceitou: não é avisado. */
export function needsNotice(userVersion: string | null, version: string): boolean {
  if (!userVersion) return false
  return !(userVersion.endsWith('-accept') && userVersion >= version)
}

export function maskEmail(email: string): string {
  const at = email.indexOf('@')
  if (at < 1) return '***'
  return `${email[0]}***${email.slice(at)}`
}

export interface NoticeUser { id: string; name: string | null; terms_version: string | null }

export type SendResult = { ok: true; messageId: string | null } | { ok: false; error: string }
export type FinishResult = { status: 'sent'; messageId: string | null } | { status: 'failed'; error: string }

export interface NoticeDeps {
  /** Perfis com `terms_version` não nula. `truncated` quando houve mais do que o limite da consulta. */
  listUsers(): Promise<{ users: NoticeUser[]; truncated: boolean }>
  /** Quem já tem aviso 'sending' ou 'sent' para a versão (para pular e para o dry_run). */
  notifiedUserIds(): Promise<Set<string>>
  getEmail(userId: string): Promise<string | null>
  /** Reserva atômica (índice único parcial). 'already' = outra chamada já reservou/enviou. */
  claim(userId: string): Promise<'claimed' | 'already'>
  send(args: { to: string; name: string; isTest: boolean }): Promise<SendResult>
  finish(userId: string, result: FinishResult): Promise<void>
  nowMs(): number
  /** Reservas 'sending' vencidas: a chamada que reservou caiu (60 s, OOM, deploy) antes de gravar o resultado. */
  listStaleReservations(): Promise<StaleReservation[]>
  /** O e-mail desta reserva chegou a sair? (transactional_send_log, gravado pelo send-transactional-email.) Lanca se nao der pra saber. */
  wasDelivered(userId: string, reservedAt: string): Promise<boolean>
}

export interface StaleReservation { userId: string; reservedAt: string }

export interface NoticeResult {
  eligible: number
  sent: number
  failed: number
  alreadyClaimed: number
  pending: number
  truncated: boolean
  /** Reservas vencidas devolvidas a fila (sem envio confirmado). */
  staleReleased: number
  /** Reservas vencidas cujo e-mail o log confirma como enviado (viraram `sent`, nao reenviam). */
  staleRecovered: number
  /** Reservas vencidas que nao deu pra resolver (log indisponivel): ficam como estao, a proxima chamada tenta de novo. */
  staleUnresolved: number
  masked?: string[]
}

const firstName = (u: NoticeUser) => (u.name ?? '').trim().split(/\s+/)[0] || 'cliente'

// Reserva 'sending' vencida = a chamada que a fez caiu antes de gravar o resultado. Sem tratar, o indice unico parcial a manteria "avisada"
// para sempre e a pessoa seria bloqueada na vigencia sem ter recebido o e-mail. Antes de liberar, confere se o e-mail chegou a SAIR: se saiu,
// vira `sent` (nunca reenvia); se nao saiu, vira `failed` e volta a fila; se nao da pra saber, nao mexe (nunca reenvia no escuro).
async function resolveStaleReservations(deps: NoticeDeps, tally: Pick<NoticeResult, 'staleReleased' | 'staleRecovered' | 'staleUnresolved'>): Promise<void> {
  for (const stale of await deps.listStaleReservations()) {
    try {
      if (await deps.wasDelivered(stale.userId, stale.reservedAt)) {
        await deps.finish(stale.userId, { status: 'sent', messageId: null })
        tally.staleRecovered++
      } else {
        await deps.finish(stale.userId, { status: 'failed', error: 'reserva expirada' })
        tally.staleReleased++
      }
    } catch (e) {
      tally.staleUnresolved++
      console.warn(`[terms-notice] reserva vencida sem resolucao (user ${stale.userId}): ${e instanceof Error ? e.message : String(e)}`)
    }
  }
}

export async function runNotice(req: NoticeRequest, deps: NoticeDeps): Promise<NoticeResult> {
  const start = deps.nowMs()
  const stale = { staleReleased: 0, staleRecovered: 0, staleUnresolved: 0 }
  // dry_run nao escreve nada: so a chamada real resolve reservas vencidas (antes de ler quem ja foi avisado).
  if (!req.dryRun) await resolveStaleReservations(deps, stale)
  const { users, truncated } = await deps.listUsers()
  const notified = await deps.notifiedUserIds()
  const todo = users.filter(u => needsNotice(u.terms_version, req.version) && !notified.has(u.id))
  const result: NoticeResult = { eligible: todo.length, sent: 0, failed: 0, alreadyClaimed: 0, pending: todo.length, truncated, ...stale }

  if (req.dryRun) {
    result.masked = []
    for (const u of todo) {
      const email = await deps.getEmail(u.id)
      result.masked.push(email ? maskEmail(email) : '(sem e-mail)')
    }
    return result
  }

  let processed = 0
  for (const u of todo) {
    if (deps.nowMs() - start + PER_SEND_WORST_CASE_MS > BUDGET_MS) break
    processed++
    if ((await deps.claim(u.id)) === 'already') { result.alreadyClaimed++; continue }
    const email = await deps.getEmail(u.id)
    if (!email) {
      await deps.finish(u.id, { status: 'failed', error: 'usuário sem e-mail' })
      result.failed++
      continue
    }
    const sent = await deps.send({ to: email, name: firstName(u), isTest: false })
    if (sent.ok) {
      await deps.finish(u.id, { status: 'sent', messageId: sent.messageId })
      result.sent++
    } else {
      await deps.finish(u.id, { status: 'failed', error: sent.error })
      result.failed++
    }
  }
  result.pending = todo.length - processed
  return result
}

/** Teste de envio: UMA mensagem rotulada [TESTE] ao endereço informado. Não reserva, não grava e não toca em usuário real. */
export async function runTestSend(req: NoticeRequest, deps: NoticeDeps): Promise<{ ok: boolean; error?: string }> {
  if (!req.testRecipient) return { ok: false, error: 'test_recipient ausente' }
  const r = await deps.send({ to: req.testRecipient, name: 'Teste', isTest: true })
  return r.ok ? { ok: true } : { ok: false, error: r.error }
}
