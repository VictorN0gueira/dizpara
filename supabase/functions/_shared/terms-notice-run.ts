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

import { maskEmail } from './mask-email.ts'
import { isRealIsoTimestamp } from './api/timestamps.ts'

export const NOTICE_MIN_DAYS = 30
const MAX_CHANGES = 20
const MAX_CHANGE_CHARS = 500
// Mes 01-12 como a migration 601 (record_terms_acceptance): versao com mes invalido nunca poderia ser aceita pelo usuario.
const VERSION_RE = /^\d{4}-(0[1-9]|1[0-2])[a-z]?-accept$/
// ISO com FUSO explicito: "2026-11-06" ou "2026-11-06T00:00:00" o Date.parse le como UTC e o e-mail diria um dia diferente do gate.
const ISO_WITH_TZ_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const BUDGET_MS = 50_000
const PER_SEND_WORST_CASE_MS = 20_000 // SMTP: connectionTimeout 15 s + folga
const CLOCK_SLACK_MS = 5_000
const DAY_MS = 24 * 60 * 60 * 1000

export interface NoticeRequest {
  version: string
  effectiveAt: string
  changes: string[]
  dryRun: boolean
  testRecipient: string | null
  /** Só avisa quem está com "Novidades e promoções" marcado (`profiles.email_marketing_opt_in = true`). Padrão: desligado (todos que precisam). */
  onlyMarketingOptIn: boolean
}

export type ParseResult =
  | { ok: true; value: NoticeRequest }
  | { ok: false; status: number; error: string }

const bad = (error: string): ParseResult => ({ ok: false, status: 422, error })

export function parseNoticeRequest(body: unknown, nowMs: number): ParseResult {
  if (typeof body !== 'object' || body === null) return { ok: false, status: 400, error: 'Corpo inválido' }
  const b = body as Record<string, unknown>

  if (typeof b.version !== 'string' || !VERSION_RE.test(b.version)) return bad('version fora do formato AAAA-MM[letra]-accept')
  // isRealIsoTimestamp: "2026-11-31" passa no regex e o Date.parse rola para 01/12 (o e-mail diria 1º de dezembro e o claim falharia no banco).
  if (typeof b.effective_at !== 'string' || !ISO_WITH_TZ_RE.test(b.effective_at) || !isRealIsoTimestamp(b.effective_at)) {
    return bad('effective_at precisa ser ISO com fuso explícito e uma data real (ex.: 2026-11-10T00:00:00-03:00)')
  }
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
  // Define PARA QUEM o e-mail vai: texto ("true"), número ou null nunca podem mudar o escopo do envio em silêncio.
  if ('only_marketing_opt_in' in b && typeof b.only_marketing_opt_in !== 'boolean') return bad('only_marketing_opt_in precisa ser true ou false (booleano)')
  const onlyMarketingOptIn = b.only_marketing_opt_in === true

  return { ok: true, value: { version: b.version, effectiveAt: b.effective_at, changes, dryRun, testRecipient, onlyMarketingOptIn } }
}

/** Precisa do aviso quem aceitou uma versão ANTERIOR (ordenação bit a bit, igual ao servidor). `null` = nunca aceitou: não é avisado. */
export function needsNotice(userVersion: string | null, version: string): boolean {
  if (!userVersion) return false
  return !(userVersion.endsWith('-accept') && userVersion >= version)
}

// maskEmail vive em mask-email.ts (tambem usado pelo log do send-transactional-email); reexportado aqui por compatibilidade.
export { maskEmail }

export interface NoticeUser { id: string; name: string | null; terms_version: string | null; email_marketing_opt_in?: boolean | null }

// `ambiguous`: timeout/conexao caida — o SMTP PODE ter aceitado o e-mail (recusa definitiva nao e ambigua).
export type SendResult = { ok: true; messageId: string | null } | { ok: false; error: string; ambiguous?: boolean }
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
  /** Quantas reservas `sending` (de qualquer idade) existem AGORA para a versão. Chamada em andamento ou envio ambíguo ainda não resolvido. */
  countSending(): Promise<number>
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
  /** Envios ambiguos (timeout) que nao deu pra confirmar no log: a reserva fica `sending` e a rotina de vencidas resolve depois. */
  sendUnresolved: number
  /** Reservas `sending` existentes no fim da chamada (inclui as de outras chamadas ainda nao vencidas). So "terminou" quando for 0. */
  inFlight: number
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
  // Com o filtro ligado só `=== true` passa: nulo/ausente (coluna não lida) fica de FORA, nunca "provavelmente quer receber".
  const todo = users.filter(u => needsNotice(u.terms_version, req.version) && !notified.has(u.id) && (!req.onlyMarketingOptIn || u.email_marketing_opt_in === true))
  const result: NoticeResult = { eligible: todo.length, sent: 0, failed: 0, alreadyClaimed: 0, pending: todo.length, truncated, sendUnresolved: 0, inFlight: 0, ...stale }

  if (req.dryRun) {
    result.masked = []
    for (const u of todo) {
      try {
        const email = await deps.getEmail(u.id)
        result.masked.push(email ? maskEmail(email) : '(sem e-mail)')
      } catch {
        // falha passageira do auth: diferente de "sem e-mail" (o envio real tentaria de novo).
        result.masked.push('(erro ao consultar e-mail)')
      }
    }
    result.inFlight = await deps.countSending()
    return result
  }

  let processed = 0
  for (const u of todo) {
    if (deps.nowMs() - start + PER_SEND_WORST_CASE_MS > BUDGET_MS) break
    processed++
    // Limite inferior do envio para conferir o log depois (created_at e do banco, o relogio aqui e o da funcao: folga de segurança).
    const reservedAt = new Date(deps.nowMs() - CLOCK_SLACK_MS).toISOString()
    if ((await deps.claim(u.id)) === 'already') { result.alreadyClaimed++; continue }
    await deliverToUser(u, reservedAt, deps, result)
  }
  result.pending = todo.length - processed
  result.inFlight = await deps.countSending()
  return result
}

const errMessage = (e: unknown) => (e instanceof Error ? e.message : String(e))

// Um usuario com a reserva JA feita: le o e-mail, envia e grava o desfecho. Nunca lanca por causa de UM destinatario.
async function deliverToUser(u: NoticeUser, reservedAt: string, deps: NoticeDeps, result: NoticeResult): Promise<void> {
  let email: string | null
  try {
    email = await deps.getEmail(u.id)
  } catch (e) {
    // Falha passageira do auth NAO e "sem e-mail": vira failed com o motivo real e volta a fila na proxima chamada.
    await deps.finish(u.id, { status: 'failed', error: `falha ao ler o e-mail: ${errMessage(e)}` })
    result.failed++
    return
  }
  if (!email) {
    await deps.finish(u.id, { status: 'failed', error: 'usuário sem e-mail' })
    result.failed++
    return
  }
  const sent = await deps.send({ to: email, name: firstName(u), isTest: false })
  if (sent.ok) {
    await deps.finish(u.id, { status: 'sent', messageId: sent.messageId })
    result.sent++
    return
  }
  if (!sent.ambiguous) {
    await deps.finish(u.id, { status: 'failed', error: sent.error })
    result.failed++
    return
  }
  // Timeout/queda: o SMTP pode ter aceitado. Se o log JA mostra o envio, e `sent`. Se NAO mostra, isso ainda nao quer dizer "nao saiu":
  // o chamador desiste aos 20 s e a funcao de e-mail segue viva ate ~60 s, entao o log pode so ter demorado. Marcar `failed` aqui e o
  // operador repetir mandaria o 2o e-mail. Fica `sending`; a rotina de reservas vencidas (10 min, bem acima da vida do worker) decide.
  try {
    if (await deps.wasDelivered(u.id, reservedAt)) {
      await deps.finish(u.id, { status: 'sent', messageId: null })
      result.sent++
      return
    }
    console.warn(`[terms-notice] envio ambiguo sem registro no log (user ${u.id}): reserva fica sending ate vencer`)
  } catch (e) {
    console.warn(`[terms-notice] envio ambiguo sem confirmacao (user ${u.id}): ${errMessage(e)}`)
  }
  result.sendUnresolved++
}

/** Vigência/versão que o dono aprovou no AMBIENTE (junto com TERMS_NOTICE_TEXT_APPROVED). `undefined`/vazio = nada aprovado. */
export interface ApprovedRelease { version: string | undefined; effectiveAt: string | undefined }

/**
 * O envio REAL só vale para a versão e a vigência aprovadas no ambiente. A deduplicação é por (usuário, versão): um erro de digitação
 * na versão e a correção depois mandariam uma SEGUNDA onda a todos, e uma vigência errada faria o e-mail prometer um dia e o gate
 * bloquear em outro. Fail-closed: ambiente sem os dois valores válidos recusa. A vigência compara o INSTANTE, não o texto.
 */
export function checkApprovedRelease(req: NoticeRequest, approved: ApprovedRelease): { ok: true } | { ok: false; error: string } {
  const approvedMs = approved.effectiveAt ? Date.parse(approved.effectiveAt) : NaN
  if (!approved.version || Number.isNaN(approvedMs)) {
    return { ok: false, error: 'Versão e vigência aprovadas não configuradas no ambiente (TERMS_NOTICE_VERSION e TERMS_NOTICE_EFFECTIVE_AT)' }
  }
  if (req.version !== approved.version) return { ok: false, error: 'version diferente da aprovada no ambiente (TERMS_NOTICE_VERSION)' }
  if (Date.parse(req.effectiveAt) !== approvedMs) return { ok: false, error: 'effective_at diferente do aprovado no ambiente (TERMS_NOTICE_EFFECTIVE_AT)' }
  return { ok: true }
}

/** Teste de envio: UMA mensagem rotulada [TESTE] ao endereço informado. Não reserva, não grava e não toca em usuário real. */
export async function runTestSend(req: NoticeRequest, deps: NoticeDeps): Promise<{ ok: boolean; error?: string }> {
  if (!req.testRecipient) return { ok: false, error: 'test_recipient ausente' }
  const r = await deps.send({ to: req.testRecipient, name: 'Teste', isTest: true })
  return r.ok ? { ok: true } : { ok: false, error: r.error }
}
