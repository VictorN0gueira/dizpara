//
// Cliente compartilhado da fila de chamadas ao Google (Places Text Search +
// Geocoding) — collect-leads usa isso em vez de chamar o Google direto. O
// trabalhador de verdade (process-google-api-queue) processa a fila e ritma
// as chamadas reais; aqui só insere o pedido e espera o resultado aparecer.
//
// Achado real em produção (2026-09-02): a Places API (New) devolve, de forma
// intermitente, um 403 genérico que não é bloqueio real. Centralizar toda
// chamada numa fila com um único trabalhador ritmado resolve isso pra
// qualquer quantidade de orgs buscando ao mesmo tempo. Ver
// docs/superpowers/specs/2026-09-02-google-api-queue-design.md.

export type GoogleApiRequestType = 'search_text' | 'geocode'

const POLL_INTERVAL_MS = 200
const MAX_WAIT_MS = 45_000

export interface EnqueueResult<T> {
  ok: boolean
  result: T | null
  error: string | null
}

interface QueueRowState {
  status: string
  result: unknown
  error: string | null
}

type Settlement =
  | { settled: false }
  | { settled: true; ok: boolean; result: unknown; error: string | null }

// Lógica pura: dado o estado atual (ou ausência) de uma linha da fila, decide
// se já assentou (concluída ou falhada) e o que retornar. Extraída pra ser
// testável sem precisar de um banco real.
export function interpretQueueRow(row: QueueRowState | null): Settlement {
  if (!row) return { settled: false }
  if (row.status === 'done') return { settled: true, ok: true, result: row.result ?? null, error: null }
  if (row.status === 'failed') {
    return { settled: true, ok: false, result: null, error: row.error ?? 'Pedido falhou na fila' }
  }
  return { settled: false }
}

// Backoff exponencial pro trabalhador retentar uma linha que falhou mas ainda
// tem tentativas sobrando: 500ms, 1000ms, 2000ms, 4000ms, teto em 5000ms.
export function backoffMs(attempts: number): number {
  return Math.min(500 * 2 ** (attempts - 1), 5_000)
}

// Achado real na verificação ao vivo do deploy (2026-09-02): sem isso, uma
// busca nova ficava esperando o heartbeat de pg_cron (até 60s) notar a linha
// recém-enfileirada — uma busca de UMA região demorou 46s de ponta a ponta
// mesmo com o Google respondendo instantaneamente. O heartbeat continua
// existindo como rede de segurança (cobre o caso desta chamada falhar), mas
// o caminho normal agora acorda o trabalhador na hora, sem esperar passivamente.
async function wakeWorker(): Promise<void> {
  const url = Deno.env.get('SUPABASE_URL')?.replace(/\/$/, '')
  const token = Deno.env.get('INTERNAL_FUNCTION_TOKEN')
  if (!url || !token) return
  try {
    const res = await fetch(`${url}/functions/v1/process-google-api-queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Token': token },
      body: '{}',
      signal: AbortSignal.timeout(3_000),
    })
    res.body?.cancel().catch(() => {})
  } catch {
    // Sem problema — o heartbeat de 1 min ainda cobre este pedido.
  }
}

// deno-lint-ignore no-explicit-any
export async function enqueueAndWait<T>(
  requestType: GoogleApiRequestType,
  payload: Record<string, unknown>,
  orgId: string | null,
  // deno-lint-ignore no-explicit-any
  svcClient: any,
): Promise<EnqueueResult<T>> {
  const { data: inserted, error: insertErr } = await svcClient
    .from('google_api_request_queue')
    .insert({ request_type: requestType, payload, org_id: orgId })
    .select('id')
    .single()

  if (insertErr || !inserted?.id) {
    return { ok: false, result: null, error: insertErr?.message ?? 'Falha ao enfileirar pedido' }
  }

  // Não aguardado de propósito — o loop de poll abaixo mantém o isolate vivo
  // por até MAX_WAIT_MS de qualquer forma, tempo de sobra pra essa chamada
  // terminar em paralelo sem atrasar o início do polling.
  wakeWorker()

  const deadline = Date.now() + MAX_WAIT_MS
  while (Date.now() < deadline) {
    const { data: row } = await svcClient
      .from('google_api_request_queue')
      .select('status, result, error')
      .eq('id', inserted.id)
      .maybeSingle()

    const settlement = interpretQueueRow(row as QueueRowState | null)
    if (settlement.settled) {
      return { ok: settlement.ok, result: (settlement.result ?? null) as T | null, error: settlement.error }
    }

    await new Promise(r => setTimeout(r, POLL_INTERVAL_MS))
  }

  return { ok: false, result: null, error: 'Tempo de espera na fila esgotado' }
}
