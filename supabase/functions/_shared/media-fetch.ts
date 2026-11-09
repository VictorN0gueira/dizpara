// Entrega de mídia à Evolution SEM deixá-la buscar a URL do tenant.
//
// Provado ao vivo em 2026-11-08 (canário de duas etapas, instância de teste, destinatário inexistente): a Evolution baixa a
// mídia (`sendMedia` e a `imageUrl` do carrossel) SEGUINDO redirecionamento, a partir de uma rede FORA do filtro de egress,
// e o guard que só valida a primeira URL (`allowedMediaUrl`) não enxerga o salto seguinte. Aqui o arquivo é baixado pelo
// NOSSO processo, com cada salto passando pelo guard, e a Evolution recebe o CONTEÚDO em base64 (ela aceita base64 puro, sem
// prefixo `data:`, tanto no `media` do sendMedia quanto no `imageUrl` do carrossel; `data:` é recusado pelo carrossel).
//
// O QUE ISTO FECHA: o redirecionamento e a leitura da mídia pela Evolution.
// O QUE NÃO FECHA: a troca de DNS (rebinding). O guard resolve com Deno.resolveDns e o `fetch` resolve de novo, sem fixar o
// IP. Três barreiras reduzem o estrago, nenhuma o elimina: o guard recusa porta explícita (os serviços internos da stack ouvem
// em portas não padrão), este módulo recusa corpo JSON/HTML/XML (o que um serviço interno devolve; mídia legítima, não) e o
// filtro de egress do container de funções (docs/runbooks/filtro-egress-vps.md) é a camada de rede que fecha de verdade.
//
// Exceção deliberada: URL do NOSSO próprio Storage (mesma origem de SUPABASE_PUBLIC_URL, caminho de objeto assinado ou
// público). A origem é nossa, o Storage não redireciona e a tela deixa subir até 50 MB; embutir isso em base64 estouraria o
// limite de memória do worker (150 MB), então essa URL segue direto como sempre foi.
//
// Limites: o que este módulo baixa fica em memória (bytes + base64 + corpo JSON coexistem), por isso o teto de 10 MB. Passou
// disso, é recusado com `too_large` e a mensagem segue só com o texto.

import { allowedMediaUrl, type MediaDropReason } from './media-url-guard.ts'
import type { DnsResolver } from './api/url-guard.ts'

export type MediaLoadReason =
  | MediaDropReason
  | 'redirect' // um salto do redirecionamento aponta para destino não público
  | 'too_many_redirects'
  | 'too_large'
  | 'http_error'
  | 'timeout'
  | 'network'
  | 'content_type' // o servidor devolveu JSON/HTML/XML (ou um tipo incoerente com a mídia pedida)
  | 'media_kind' // o `mediatype` pedido não é image/video/audio/document

export interface LoadedMedia {
  /** URL normalizada que o guard avaliou; serve SÓ para derivar nome e extensão do arquivo. Vazia se recusada ou sem mídia. */
  url: string
  /** O que vai no campo de mídia da Evolution: base64 do arquivo baixado por nós, ou a URL do nosso Storage. Vazio = sem mídia. */
  payload: string
  /** MIME sanitizado do Content-Type da resposta (`image/png`). Vazio se ausente/inválido ou se `trusted` (a Evolution baixa e decide). */
  mimetype: string
  /** true = `payload` é a URL do nosso próprio Storage, não conteúdo em memória. */
  trusted: boolean
  /** true quando HAVIA uma URL e ela não pôde ser entregue com segurança. */
  blocked: boolean
  reason?: MediaLoadReason
}

export const MAX_MEDIA_BYTES = 10 * 1024 * 1024
const MAX_REDIRECTS = 3
// Prazo total (a checagem de DNS dos saltos não é abortável, então ele também é conferido entre os saltos). O worker morre aos 60 s.
const FETCH_TIMEOUT_MS = 12_000
const TIPOS_DE_MIDIA = new Set(['image', 'video', 'audio', 'document'])

/** URL (e tipo pedido) -> conteúdo já baixado. Só o CONTEÚDO é lembrado: a decisão de rede (guard, DNS) se refaz a cada chamada. */
export type MediaCache = Map<string, { expira: number; media: LoadedMedia }>
const CACHE_TTL_MS = 60_000
const CACHE_MAX_ENTRADAS = 3
const CACHE_MAX_PAYLOAD_CHARS = 4 * 1024 * 1024 // ~3 MB de arquivo: só mídia pequena vale a memória retida
const processMediaCache: MediaCache = new Map()

export interface LoadMediaOptions {
  resolve?: DnsResolver
  /** Injetável pra teste. */
  fetchImpl?: typeof fetch
  maxBytes?: number
  maxRedirects?: number
  timeoutMs?: number
  /** Origem do nosso Storage. `undefined` = SUPABASE_PUBLIC_URL do ambiente; `null` = nenhuma origem confiável. */
  trustedOrigin?: string | null
  /** `mediatype` pedido (image/video/audio/document): valida o enum e a coerência do Content-Type. */
  kind?: string
  /** `undefined` = memória do processo, só com o fetch padrão (produção); `null` = sem cache. */
  cache?: MediaCache | null
}

const VAZIO: LoadedMedia = { url: '', payload: '', mimetype: '', trusted: false, blocked: false }
const falha = (reason: MediaLoadReason): LoadedMedia => ({ url: '', payload: '', mimetype: '', trusted: false, blocked: true, reason })

let avisouSemOrigemConfiavel = false

function defaultTrustedOrigin(): string | null {
  let origem: string | null = null
  try {
    origem = Deno.env.get('SUPABASE_PUBLIC_URL') ?? null
  } catch {
    origem = null
  }
  // Sem a variável nenhuma URL é "nossa": tudo vira download com teto de 10 MB, e o upload de 10 a 50 MB da tela cairia
  // em silêncio como `too_large`. Seguro, mas confuso: deixa um rastro único por processo (a variável existe em produção).
  if (!origem && !avisouSemOrigemConfiavel) {
    avisouSemOrigemConfiavel = true
    console.warn('[media-fetch] SUPABASE_PUBLIC_URL ausente: mídia do Storage da plataforma acima de 10 MB será recusada (too_large)')
  }
  return origem
}

// `%2f`, `%5c` e `%2e` no caminho (barra, barra invertida e ponto codificados) passam pelo prefixo e podem ser lidos como
// `..` por quem decodifica depois; `%25` (a própria codificação, dupla decodificação) e `%00` (NUL) idem: nesses casos a
// URL não é tratada como nossa e cai no download, que a valida.
const CODIFICACAO_PERIGOSA = /%2f|%5c|%2e|%25|%00/i

/** Objeto assinado ou público do nosso Storage. `new URL` já normaliza `..`, então `/storage/v1/object/sign/../../x` não passa. */
function isTrustedStorageUrl(url: string, trustedOrigin: string | null): boolean {
  if (!trustedOrigin) return false
  try {
    const alvo = new URL(url)
    const origem = new URL(trustedOrigin)
    return alvo.origin === origem.origin &&
      (alvo.pathname.startsWith('/storage/v1/object/sign/') || alvo.pathname.startsWith('/storage/v1/object/public/')) &&
      !CODIFICACAO_PERIGOSA.test(alvo.pathname)
  } catch {
    return false
  }
}

function isTimeout(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: string }).name === 'TimeoutError'
}

async function descartar(res: Response): Promise<void> {
  try {
    await res.body?.cancel()
  } catch { /* corpo já fechado */ }
}

/** `type/subtype` do Content-Type, em minúsculas e sem parâmetros; vazio se ausente ou fora do formato. */
function mimeDoCabecalho(valor: string | null): string {
  const bruto = (valor ?? '').split(';')[0].trim().toLowerCase()
  return /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(bruto) ? bruto : ''
}

// O que um serviço interno responde (API, painel, metadados) e que mídia legítima nunca é.
const TIPOS_RECUSADOS = /^(application\/(json|xml|xhtml\+xml|javascript|ld\+json)|text\/(html|xml|javascript)|.+\+(json|xml))$/

// Tipo genérico (o padrão do S3 e de muito CDN sem configuração): aceito, mas NÃO vira `mimetype` do envio, porque a
// Evolution o tomaria como o tipo do arquivo em vez de assumir o do `mediatype`.
const TIPOS_GENERICOS = new Set(['application/octet-stream', 'binary/octet-stream'])
// Contêineres que alguns servidores anunciam como `application/*` embora sejam áudio/vídeo legítimos.
const CONTEINERES_AV = new Set(['application/ogg', 'application/mp4'])

function tipoAceito(kind: string | undefined, mime: string): boolean {
  if (!mime) return true // sem Content-Type não dá para julgar; o teto de tamanho e o farejo do 1º byte continuam valendo
  if (TIPOS_RECUSADOS.test(mime)) return false
  if (kind === 'image' || kind === 'video' || kind === 'audio') {
    return mime.startsWith(`${kind}/`) || TIPOS_GENERICOS.has(mime) || (kind !== 'image' && CONTEINERES_AV.has(mime))
  }
  return true
}

/**
 * Sem Content-Type (ou com um tipo genérico) o servidor não disse o que é: um serviço interno que devolve JSON/HTML/XML
 * sem cabeçalho passaria por `tipoAceito`. Fareja o 1º byte útil: `{`, `[` ou `<` não abrem imagem, vídeo, áudio nem
 * documento binário. Só vale quando o tipo é desconhecido: um `text/plain` declarado é aceito como documento.
 */
function pareceTextoEstruturado(bytes: Uint8Array, mime: string): boolean {
  if (mime !== '' && !TIPOS_GENERICOS.has(mime)) return false
  let i = 0
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) i = 3 // BOM UTF-8
  while (i < bytes.length && i < 64 && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)) i++
  const primeiro = bytes[i]
  return primeiro === 0x7b || primeiro === 0x5b || primeiro === 0x3c // { [ <
}

/**
 * Nome do arquivo para a Evolution, derivado do último segmento do caminho da URL. Sem `/`, `\`, `..` nem caracteres de
 * controle (a Evolution pode montar caminho ou chave de armazenamento com isso), no máximo 100 caracteres, sem lançar.
 */
export function safeMediaFileName(url: string): string {
  let nome = ''
  try {
    nome = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '')
  } catch {
    nome = ''
  }
  // deno-lint-ignore no-control-regex
  // Também sai o controle bidirecional (U+200E/200F, 202A-202E, 2066-2069): `foto\u202egpj.exe` aparece como `fotoexe.jpg`.
  const limpo = nome.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069\/\\]/g, '').replace(/\.{2,}/g, '.').trim().slice(0, 100)
  return limpo || 'arquivo'
}

type Leitura = { bytes: Uint8Array } | { erro: 'too_large' | 'http_error' | 'network' | 'timeout' }

/** Lê o corpo contando bytes: o Content-Length pode estar ausente ou mentir. */
async function lerLimitado(res: Response, max: number, sinal: AbortSignal): Promise<Leitura> {
  if (!res.body) return { erro: 'http_error' }
  const leitor = res.body.getReader()
  const partes: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await leitor.read()
      if (done) break
      total += value.byteLength
      if (total > max) {
        await leitor.cancel().catch(() => {})
        return { erro: 'too_large' }
      }
      partes.push(value)
    }
  } catch (err) {
    return { erro: isTimeout(err) || sinal.aborted ? 'timeout' : 'network' }
  }
  if (total === 0) return { erro: 'http_error' }
  const saida = new Uint8Array(total)
  let deslocamento = 0
  for (const parte of partes) {
    saida.set(parte, deslocamento)
    deslocamento += parte.byteLength
  }
  return { bytes: saida }
}

/** Base64 em blocos de múltiplo de 3 bytes: cada bloco sai sem preenchimento, e a concatenação é o base64 do todo. */
function paraBase64(bytes: Uint8Array): string {
  const BLOCO = 3 * 8192
  const partes: string[] = []
  for (let i = 0; i < bytes.length; i += BLOCO) partes.push(btoa(String.fromCharCode(...bytes.subarray(i, i + BLOCO))))
  return partes.join('')
}

type Busca = { res: Response } | { reason: MediaLoadReason }

/** Uma requisição, com UMA nova tentativa para falha de rede imediata ou 5xx (falha passageira do host da mídia). */
async function buscar(doFetch: typeof fetch, url: string, sinal: AbortSignal): Promise<Busca> {
  for (let tentativa = 0; tentativa < 2; tentativa++) {
    try {
      const res = await doFetch(url, { redirect: 'manual', signal: sinal, headers: { 'user-agent': 'DizPara-Media/1.0', accept: '*/*' } })
      if (res.status >= 500 && tentativa === 0 && !sinal.aborted) {
        await descartar(res)
        continue
      }
      return { res }
    } catch (err) {
      if (isTimeout(err) || sinal.aborted) return { reason: 'timeout' }
    }
  }
  return { reason: 'network' }
}

type Alcance = { res: Response } | { reason: MediaLoadReason }

/** Segue os redirecionamentos À MÃO: cada salto passa pelo MESMO guard da primeira URL, e é aqui que o redirecionamento para rede interna morre. */
async function seguirRedirecionamentos(inicial: string, doFetch: typeof fetch, sinal: AbortSignal, maxRedirects: number, resolve?: DnsResolver): Promise<Alcance> {
  let atual = inicial
  for (let salto = 0; salto <= maxRedirects; salto++) {
    if (sinal.aborted) return { reason: 'timeout' }
    const busca = await buscar(doFetch, atual, sinal)
    if ('reason' in busca) return busca
    const { res } = busca
    if (res.status < 300 || res.status >= 400) return { res }

    await descartar(res)
    const destino = res.headers.get('location')
    if (!destino) return { reason: 'http_error' }
    if (salto === maxRedirects) return { reason: 'too_many_redirects' }
    let proximo: string
    try {
      proximo = new URL(destino, atual).href
    } catch {
      return { reason: 'redirect' }
    }
    const conferido = await allowedMediaUrl(proximo, resolve)
    if (conferido.blocked || !conferido.url) return { reason: 'redirect' }
    atual = conferido.url
  }
  return { reason: 'too_many_redirects' }
}

/** Descarta o vencido. Roda também na LEITURA: sem isso até 12 MB ficariam retidos no worker até a próxima gravação. */
function purgarVencidos(cache: MediaCache, agora: number): void {
  for (const [k, v] of cache) if (v.expira <= agora) cache.delete(k)
}

function guardarNoCache(cache: MediaCache | null, chave: string, media: LoadedMedia, agora: number): void {
  if (!cache || media.payload.length > CACHE_MAX_PAYLOAD_CHARS) return
  purgarVencidos(cache, agora)
  while (cache.size >= CACHE_MAX_ENTRADAS) cache.delete(cache.keys().next().value as string)
  cache.set(chave, { expira: agora + CACHE_TTL_MS, media })
}

export async function loadMediaForEvolution(rawUrl: string, opts: LoadMediaOptions = {}): Promise<LoadedMedia> {
  // O prazo nasce ANTES do primeiro guard: ele cobre a soma de tudo, não só o download.
  const sinal = AbortSignal.timeout(opts.timeoutMs ?? FETCH_TIMEOUT_MS)
  const primeira = await allowedMediaUrl(rawUrl, opts.resolve)
  if (primeira.blocked) return falha(primeira.reason ?? 'blocked')
  if (!primeira.url) return VAZIO
  if (opts.kind !== undefined && !TIPOS_DE_MIDIA.has(opts.kind)) return falha('media_kind')

  const confiavel = opts.trustedOrigin === undefined ? defaultTrustedOrigin() : opts.trustedOrigin
  if (isTrustedStorageUrl(primeira.url, confiavel)) {
    return { url: primeira.url, payload: primeira.url, mimetype: '', trusted: true, blocked: false }
  }

  const cache = opts.cache === undefined ? (opts.fetchImpl === undefined ? processMediaCache : null) : opts.cache
  const chave = `${opts.kind ?? ''}|${primeira.url}`
  const agora = Date.now()
  if (cache) purgarVencidos(cache, agora)
  const lembrada = cache?.get(chave)
  if (lembrada) return lembrada.media

  const alcance = await seguirRedirecionamentos(primeira.url, opts.fetchImpl ?? fetch, sinal, opts.maxRedirects ?? MAX_REDIRECTS, opts.resolve)
  if ('reason' in alcance) return falha(alcance.reason)
  const { res } = alcance

  if (!res.ok) {
    await descartar(res)
    return falha('http_error')
  }
  const mimetype = mimeDoCabecalho(res.headers.get('content-type'))
  if (!tipoAceito(opts.kind, mimetype)) {
    await descartar(res)
    return falha('content_type')
  }
  const maxBytes = opts.maxBytes ?? MAX_MEDIA_BYTES
  const declarado = Number(res.headers.get('content-length') ?? '')
  if (Number.isFinite(declarado) && declarado > maxBytes) {
    await descartar(res)
    return falha('too_large')
  }
  const leitura = await lerLimitado(res, maxBytes, sinal)
  if ('erro' in leitura) return falha(leitura.erro)
  if (pareceTextoEstruturado(leitura.bytes, mimetype)) return falha('content_type')

  const media: LoadedMedia = { url: primeira.url, payload: paraBase64(leitura.bytes), mimetype: TIPOS_GENERICOS.has(mimetype) ? '' : mimetype, trusted: false, blocked: false }
  guardarNoCache(cache, chave, media, agora)
  return media
}

const TEXTO_FALHA: Record<MediaLoadReason, string> = {
  blocked: 'o endereço do arquivo não é uma URL pública válida (ou usa uma porta diferente de 80 e 443, ou traz usuário e senha na URL)',
  media_kind: 'o tipo de mídia da ação não é image, video, audio nem document',
  protocol: 'o endereço do arquivo não é uma URL http(s) válida',
  unresolved: 'não foi possível verificar o endereço do arquivo (DNS sem resposta)',
  redirect: 'o endereço do arquivo redireciona para um destino que não é público',
  too_many_redirects: 'o endereço do arquivo redireciona vezes demais',
  too_large: 'o arquivo passa do limite de 10 MB para endereços externos (arquivos enviados pela plataforma não têm esse limite)',
  http_error: 'o servidor do arquivo não devolveu o conteúdo',
  timeout: 'o arquivo demorou demais para baixar',
  network: 'falha de rede ao baixar o arquivo',
  content_type: 'o servidor devolveu um tipo de conteúdo que não é o arquivo esperado (JSON, HTML ou XML)',
}

/** Frase em português para o rastro que o dono lê (evento `media_dropped` da campanha). */
export function describeMediaFailure(reason: MediaLoadReason): string {
  return `Mídia não enviada: ${TEXTO_FALHA[reason]}. A mensagem seguiu só com o texto.`
}
