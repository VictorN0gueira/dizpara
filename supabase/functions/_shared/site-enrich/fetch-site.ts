// Busca de UMA página de um site de TERCEIRO (o site do lead) — o ponto de SSRF do worker de enriquecimento.
//
// Defesas, todas com teste em fetch-site.test.ts:
//  - cada URL (e CADA salto de redirect) passa por classifyHost (no projeto: classifyWebhookHost, que resolve DNS e recusa IP
//    privado, loopback, link-local/metadata da nuvem, nomes internos) ANTES de abrir a conexão;
//  - só http/https, só portas 80/443 (serviços internos escutam em outras portas), sem credenciais embutidas na URL;
//  - redirect só DENTRO do mesmo site (www/http→https/caminho); outro domínio não é seguido; no máximo 3 saltos;
//  - corpo limitado a 400 KB (truncado, não falha) e 10 s no total; só HTML/texto.
// Limite conhecido: classifyHost e o fetch resolvem o DNS em momentos diferentes (DNS rebinding). O impacto é pequeno porque a
// resposta nunca volta ao cliente — só e-mails/links extraídos são gravados — e as portas ficam restritas a 80/443.

export const BOT_UA = 'DizParaBot/1.0 (+https://dizpara.com/bot)'
export const MAX_BODY_BYTES = 400_000
export const FETCH_TIMEOUT_MS = 10_000
const MAX_REDIRECTS = 3

export type HostClass = 'public' | 'blocked' | 'unresolved'

export interface FetchDeps {
  fetchImpl: typeof fetch
  classifyHost: (url: string) => Promise<HostClass>
}

export interface FetchOptions {
  /** prazo TOTAL do lead (todos os saltos e a leitura do corpo): esgotado, a busca termina com 'timeout' retentável. */
  signal?: AbortSignal
  /** aceita qualquer content-type (robots.txt costuma sair como octet-stream; tratá-lo como "não é HTML" seria fail-open). */
  anyContentType?: boolean
}

export type FetchFailure =
  | 'bad_url' | 'bad_port' | 'blocked_host' | 'unresolved'
  | 'redirect_external' | 'too_many_redirects'
  | 'timeout' | 'network' | 'tls'
  | 'cdn_challenge' | 'http_403' | 'http_429' | 'http_5xx' | 'http_4xx'
  | 'not_html'

export type FetchResult =
  | { ok: true; status: number; url: string; body: string; truncated: boolean }
  | { ok: false; reason: FetchFailure; status?: number; retryable: boolean }

function fail(reason: FetchFailure, retryable = false, status?: number): FetchResult {
  return status === undefined ? { ok: false, reason, retryable } : { ok: false, reason, status, retryable }
}

function stripWww(host: string): string {
  const h = host.toLowerCase()
  return h.startsWith('www.') ? h.slice(4) : h
}

async function discard(res: Response): Promise<void> {
  try { await res.body?.cancel() } catch { /* nada a liberar */ }
}

function charsetOf(contentType: string): string {
  const m = /charset\s*=\s*"?([A-Za-z0-9_\-:.]+)/i.exec(contentType)
  return m ? m[1] : 'utf-8'
}

function decode(bytes: Uint8Array, contentType: string): string {
  try {
    return new TextDecoder(charsetOf(contentType)).decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

/** sinal que aborta quando QUALQUER um dos dados abortar (AbortSignal.any não existe em todas as versões do runtime). */
function anySignal(signals: AbortSignal[]): AbortSignal {
  const controller = new AbortController()
  for (const s of signals) {
    if (s.aborted) { controller.abort(); break }
    s.addEventListener('abort', () => controller.abort(), { once: true })
  }
  return controller.signal
}

async function readLimited(res: Response, max: number, signal: AbortSignal): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const reader = res.body?.getReader()
  if (!reader) return { bytes: new Uint8Array(0), truncated: false }
  // A leitura compete com o sinal: um servidor que manda 1 byte por vez para sempre (slow loris) não segura o worker, e isso não
  // depende de o fetch real abortar o stream sozinho (o teste usa um stream que nunca fecha).
  const aborted = new Promise<never>((_resolve, reject) => {
    const abort = () => reject(new DOMException('aborted', 'AbortError'))
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
  aborted.catch(() => {}) // a rejeição é tratada pelo Promise.race abaixo; isto só evita "unhandled" quando a leitura termina antes
  const chunks: Uint8Array[] = []
  let total = 0
  let truncated = false
  for (;;) {
    let step: ReadableStreamReadResult<Uint8Array>
    try {
      step = await Promise.race([reader.read(), aborted])
    } catch (e) {
      reader.cancel().catch(() => {})
      throw e
    }
    const { done, value } = step
    if (done) break
    if (total + value.length > max) {
      chunks.push(value.slice(0, max - total))
      total = max
      truncated = true
      try { await reader.cancel() } catch { /* já encerrado */ }
      break
    }
    chunks.push(value)
    total += value.length
  }
  const bytes = new Uint8Array(total)
  let off = 0
  for (const c of chunks) { bytes.set(c, off); off += c.length }
  return { bytes, truncated }
}

function classifyThrow(e: unknown): FetchResult {
  const name = (e as { name?: string } | null)?.name ?? ''
  const message = e instanceof Error ? e.message.toLowerCase() : String(e).toLowerCase()
  if (name === 'TimeoutError' || name === 'AbortError') return fail('timeout', true)
  if (message.includes('certificate') || message.includes('tls') || message.includes('ssl') || message.includes('handshake')) return fail('tls')
  return fail('network', true)
}

export async function safeFetch(rawUrl: string, deps: FetchDeps, opts: FetchOptions = {}): Promise<FetchResult> {
  let url = rawUrl
  let originHost = ''

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    // prazo do lead esgotado: não abre conexão nova (cada salto reiniciava os 10 s do pedido e o total não tinha teto)
    if (opts.signal?.aborted) return fail('timeout', true)
    let u: URL
    try { u = new URL(url) } catch { return fail('bad_url') }
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return fail('bad_url')
    if (u.port !== '' && u.port !== '80' && u.port !== '443') return fail('bad_port')
    if (hop === 0) originHost = u.hostname

    const cls = await deps.classifyHost(u.href)
    if (cls === 'blocked') return fail('blocked_host')
    if (cls === 'unresolved') return fail('unresolved')

    const hopSignal = opts.signal ? anySignal([AbortSignal.timeout(FETCH_TIMEOUT_MS), opts.signal]) : AbortSignal.timeout(FETCH_TIMEOUT_MS)
    let res: Response
    try {
      res = await deps.fetchImpl(u.href, {
        method: 'GET',
        redirect: 'manual',
        signal: hopSignal,
        headers: { 'User-Agent': BOT_UA, 'Accept': 'text/html,application/xhtml+xml,text/plain;q=0.8', 'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.5' },
      })
    } catch (e) {
      return classifyThrow(e)
    }

    const status = res.status
    if ([301, 302, 303, 307, 308].includes(status)) {
      const location = res.headers.get('location')
      await discard(res)
      if (!location) return fail('http_4xx', false, status)
      if (hop === MAX_REDIRECTS) return fail('too_many_redirects')
      let next: URL
      try { next = new URL(location, u.href) } catch { return fail('http_4xx', false, status) }
      if (stripWww(next.hostname) !== stripWww(originHost)) return fail('redirect_external')
      url = next.href
      continue
    }

    if (status >= 400) {
      const challenge = (res.headers.get('cf-mitigated') ?? '').toLowerCase() === 'challenge'
      await discard(res)
      if (challenge) return fail('cdn_challenge', false, status)
      if (status === 403) return fail('http_403', false, status)
      if (status === 429) return fail('http_429', true, status)
      if (status >= 500) return fail('http_5xx', true, status)
      return fail('http_4xx', false, status)
    }
    if (status < 200 || status >= 300) {
      await discard(res)
      return fail('http_4xx', false, status)
    }

    const contentType = (res.headers.get('content-type') ?? '').toLowerCase()
    if (!opts.anyContentType && contentType && !(contentType.includes('html') || contentType.includes('xml') || contentType.startsWith('text/'))) {
      await discard(res)
      return fail('not_html')
    }

    try {
      const { bytes, truncated } = await readLimited(res, MAX_BODY_BYTES, hopSignal)
      return { ok: true, status, url: u.href, body: decode(bytes, contentType), truncated }
    } catch (e) {
      return classifyThrow(e)
    }
  }
  return fail('too_many_redirects')
}
