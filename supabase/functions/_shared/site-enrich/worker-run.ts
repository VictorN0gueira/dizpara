// Núcleo do worker `enrich-lead-website`: processa UMA linha reivindicada da fila (claim_lead_enrichment_requests) — lê o site do lead
// (enrichFromWebsite) e devolve ao banco o desfecho (settle_lead_enrichment). Rede e banco entram por dependência injetada, então tudo
// aqui é testável sem internet. Regras de ouro:
//  * NUNCA lançar exceção: uma exceção deixaria a linha em 'processing' até o reaproveitamento de 2 min e derrubaria o resto do lote;
//  * NUNCA mandar texto livre ao banco: o motivo é sempre um código curto (^[a-z0-9_]{1,60}$) — o site de terceiro não escolhe o que
//    chega à fila nem ao log, e nada aqui registra o endereço do site (dado do lead);
//  * a linha tem PRAZO TOTAL (rowBudgetMs): o sinal vai a todo pedido, então saltos de redirect lentos e corpo que pinga para sempre
//    não seguram o lote além disso;
//  * recurso da plataforma só para organização com pagamento em dia (o worker roda como service_role e ignora o portão do banco).

import { enrichFromWebsite, normalizeWebsite, type FoundContacts } from './enrich-run.ts'
import type { FetchOptions, FetchResult } from './fetch-site.ts'

export interface ClaimedRow {
  queue_id: string
  org_id: string
  /** NULL quando o lead foi excluído depois do enfileiramento (a linha sobrevive para o estorno da cota sair pelo caminho normal). */
  lead_id: string | null
  website: string | null
  attempts: number
  max_attempts: number
}

export interface SettleArgs {
  queueId: string
  /** tentativa reivindicada: o banco só fecha a linha se ainda for esta (um worker lento não atropela quem reivindicou de novo). */
  attempt: number
  outcome: 'done' | 'skipped' | 'retry' | 'failed'
  reason: string | null
  contacts: FoundContacts | null
  pages: number | null
  bytes: number | null
  durationMs: number
}

export type PageOptions = FetchOptions & { robots?: boolean }

export interface RowDeps {
  fetchPage: (url: string, opts?: PageOptions) => Promise<FetchResult>
  settle: (args: SettleArgs) => Promise<void>
  now: () => number
  /** orçamento de tempo do worker: devolve false quando não vale pedir mais uma página. */
  canContinue?: () => boolean
  /**
   * O recurso está liberado para esta organização (interruptor do banco, `site_enrich_enabled_for`, migration 607)? Vem antes do
   * pagamento. Rejeitar = falha fechada (retry), nunca ler o site sem saber se a organização está liberada. Ausente = não checa.
   */
  orgEnabled?: (orgId: string) => boolean | Promise<boolean>
  /** a organização está com pagamento em dia? Rejeitar = falha fechada (retry), nunca ler o site no escuro. Ausente = não checa. */
  orgActive?: (orgId: string) => Promise<boolean>
  /**
   * O domínio está na lista de bloqueio (pedido do dono do site, migration 606)? Recebe o ORIGIN que seria buscado, já normalizado pelo
   * `new URL` (minúsculas, punycode, sem caminho nem credenciais) — nunca o texto cru de leads.website, para entradas esquisitas não
   * escaparem do bloqueio. Rejeitar = falha fechada (retry), nunca ler o site sem saber. Ausente = não checa.
   */
  isDomainBlocked?: (origin: string) => Promise<boolean>
  /** prazo total da linha (todas as páginas, redirects e corpos). */
  rowBudgetMs?: number
}

export interface RowResult {
  args: SettleArgs
  /** false quando o banco recusou/ficou fora: a linha continua 'processing' e volta pelo reaproveitamento de 2 min. */
  settled: boolean
}

const DEFAULT_ROW_BUDGET_MS = 25_000
const encoder = new TextEncoder()

type Partial_ = Omit<SettleArgs, 'queueId' | 'attempt' | 'durationMs'>

export async function processRow(row: ClaimedRow, deps: RowDeps): Promise<RowResult> {
  const started = deps.now()
  const finish = (partial: Partial_): SettleArgs =>
    ({ queueId: row.queue_id, attempt: row.attempts, durationMs: deps.now() - started, ...partial })
  const none = { contacts: null, pages: null, bytes: null }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), deps.rowBudgetMs ?? DEFAULT_ROW_BUDGET_MS)
  let args: SettleArgs
  try {
    if (row.attempts > row.max_attempts) {
      // cada claim (inclusive o reaproveitamento de linha presa) soma 1: passou do teto, o worker não está conseguindo fechar esta linha
      args = finish({ outcome: 'failed', reason: 'worker_timeout', ...none })
    } else {
      args = await decide(row, deps, controller.signal, finish)
    }
  } finally {
    clearTimeout(timer)
  }

  try {
    await deps.settle(args)
    return { args, settled: true }
  } catch (e) {
    // só o nome do erro: a mensagem do cliente HTTP/Postgrest pode carregar trechos da requisição
    console.error(`[enrich-lead-website] settle falhou para a linha ${row.queue_id}:`, e instanceof Error ? e.name : 'erro')
    return { args, settled: false }
  }
}

async function decide(row: ClaimedRow, deps: RowDeps, signal: AbortSignal, finish: (p: Partial_) => SettleArgs): Promise<SettleArgs> {
  const none = { contacts: null, pages: null, bytes: null }
  if (deps.orgEnabled) {
    let enabled: boolean
    try {
      enabled = await deps.orgEnabled(row.org_id)
    } catch (e) {
      console.error('[enrich-lead-website] consulta do interruptor falhou:', e instanceof Error ? e.name : 'erro')
      return finish({ outcome: 'retry', reason: 'worker_error', ...none })
    }
    if (!enabled) return finish({ outcome: 'skipped', reason: 'org_not_enabled', ...none })
  }
  if (deps.orgActive) {
    let active: boolean
    try {
      active = await deps.orgActive(row.org_id)
    } catch (e) {
      console.error('[enrich-lead-website] checagem de pagamento falhou:', e instanceof Error ? e.name : 'erro')
      return finish({ outcome: 'retry', reason: 'worker_error', ...none })
    }
    if (!active) return finish({ outcome: 'skipped', reason: 'payment_required', ...none })
  }
  if (!row.website || !row.website.trim()) return finish({ outcome: 'skipped', reason: 'no_website', ...none })
  if (deps.isDomainBlocked) {
    // só consulta o que de fato seria lido: URL inválida, rede social e plataforma já são recusadas por enrichFromWebsite, sem rede
    const norm = normalizeWebsite(row.website)
    if (norm.ok) {
      let blocked: boolean
      try {
        blocked = await deps.isDomainBlocked(norm.origin)
      } catch (e) {
        console.error('[enrich-lead-website] consulta da lista de domínios bloqueados falhou:', e instanceof Error ? e.name : 'erro')
        return finish({ outcome: 'retry', reason: 'worker_error', ...none })
      }
      if (blocked) return finish({ outcome: 'skipped', reason: 'domain_blocked', ...none })
    }
  }
  return await readSite(row.website, deps, signal, finish)
}

async function readSite(website: string, deps: RowDeps, signal: AbortSignal, finish: (p: Partial_) => SettleArgs): Promise<SettleArgs> {
  let bytes = 0
  const fetchPage = async (url: string, opts?: { robots?: boolean }): Promise<FetchResult> => {
    const res = await deps.fetchPage(url, { robots: opts?.robots, signal })
    if (res.ok) bytes += encoder.encode(res.body).length
    return res
  }

  try {
    const outcome = await enrichFromWebsite(website, { fetchPage, canContinue: deps.canContinue })
    if (outcome.kind === 'done') {
      return finish({ outcome: 'done', reason: null, contacts: outcome.contacts, pages: outcome.pages, bytes })
    }
    return finish({ outcome: outcome.kind === 'retry' ? 'retry' : 'skipped', reason: outcome.reason, contacts: null, pages: null, bytes })
  } catch (e) {
    console.error('[enrich-lead-website] leitura do site lançou exceção:', e instanceof Error ? e.name : 'erro')
    return finish({ outcome: 'retry', reason: 'worker_error', contacts: null, pages: null, bytes })
  }
}
