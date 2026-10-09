// Orquestração do enriquecimento de UM lead pelo site dele: robots.txt → home → (só se faltar e-mail) até 2 páginas de contato →
// escolhe UM e-mail e as redes sociais. É função pura sobre uma dependência de rede injetada (fetchPage), então tudo é testável
// sem internet. A decisão "gravar ou tentar de novo" (fila, tentativas, cota) é do worker; aqui só se devolve o desfecho.
//
// Princípio do menor tráfego para o site de terceiro: 1 pedido de robots.txt + 1 da home; páginas de contato só se a home não deu
// e-mail utilizável; para de pedir assim que o e-mail aparece; no máximo 2 páginas extras; nunca páginas que o robots.txt proíbe.

import { extractSiteContacts, pickBestEmail, type ExtractedEmail, type SiteContacts } from './extract.ts'
import type { FetchFailure, FetchResult } from './fetch-site.ts'
import { parseRobots } from './robots.ts'

/** token que o robots.txt do site enxerga no nosso User-Agent ("DizParaBot/1.0"). */
export const ROBOTS_TOKEN = 'dizparabot'
const MAX_EXTRA_PAGES = 2

export interface EnrichDeps {
  /** `opts.robots` marca o pedido do robots.txt (content-type livre: um robots servido como octet-stream não pode virar "tudo permitido"). */
  fetchPage: (url: string, opts?: { robots?: boolean }) => Promise<FetchResult>

  /** orçamento de tempo do worker: devolve false quando não vale começar outra página. */
  canContinue?: () => boolean
}

export interface FoundContacts {
  email: string | null
  instagram: string | null
  facebook: string | null
  linkedin: string | null
  whatsapp: string | null
}

export type SkipReason =
  | 'invalid_url' | 'social_site' | 'platform_site' | 'robots_disallow'
  | 'bad_url' | 'bad_port' | 'blocked_host' | 'unresolved' | 'redirect_external' | 'too_many_redirects' | 'tls'
  | 'cdn_challenge' | 'http_403' | 'http_4xx' | 'not_html'
  // erros do SITE que antes eram repetidos 3 vezes (6 min): agora encerram a leitura na hora (regra de 09/10/2026, ver failureOutcome)
  | 'timeout' | 'network' | 'http_429' | 'http_5xx'

export type EnrichOutcome =
  | { kind: 'done'; contacts: FoundContacts; pages: number; ignoredEmails: number }
  | { kind: 'skipped'; reason: SkipReason }

// ── o que o lead tem em "website" ──────────────────────────────────────────────────────────────────────────────────────────────
// perfis/encurtadores/mapas não são o site do negócio: não se raspa rede social nem link de mapa
const NOT_A_SITE = ['instagram.com', 'facebook.com', 'fb.com', 'fb.me', 'wa.me', 'whatsapp.com', 'linktr.ee', 'tiktok.com', 'youtube.com', 'youtu.be',
  'linkedin.com', 'twitter.com', 'x.com', 't.me', 'telegram.me', 'google.com', 'goo.gl', 'g.page', 'bit.ly']

// Marketplaces, delivery, avaliação e diretórios: o Google Maps costuma devolver a página DO negócio DENTRO da plataforma
// (ifood.com.br/delivery/.../loja-x). Como só a origem é lida, a "home" seria a da PLATAFORMA — e o SAC, o DPO e o Instagram dela
// seriam gravados em centenas de leads. Construtor de sites (wixsite.com, etc.) NÃO entra: ali o subdomínio é do próprio negócio.
const PLATFORM_SITES = ['ifood.com.br', 'ifood.com', 'rappi.com.br', 'mercadolivre.com.br', 'mercadolibre.com', 'olx.com.br', 'shopee.com.br',
  'americanas.com.br', 'amazon.com.br', 'amazon.com', 'magazineluiza.com.br', 'casasbahia.com.br', 'tripadvisor.com.br', 'tripadvisor.com',
  'booking.com', 'airbnb.com.br', 'airbnb.com', 'doctoralia.com.br', 'doctoralia.com', 'guiamais.com.br', 'apontador.com.br',
  'telelistas.net', 'yelp.com', 'foursquare.com', 'uber.com', 'ubereats.com', '99app.com', 'sympla.com.br', 'getninjas.com.br',
  'workana.com', 'cylex.com.br', 'solutudo.com.br', 'achei.com.br', 'maplink.com.br', 'waze.com', 'maps.apple.com']

export type NormalizedWebsite = { ok: true; origin: string } | { ok: false; reason: 'invalid_url' | 'social_site' | 'platform_site' }

export function normalizeWebsite(raw: string): NormalizedWebsite {
  const text = (raw ?? '').trim()
  if (!text) return { ok: false, reason: 'invalid_url' }
  let u: URL
  try { u = new URL(text.includes('://') ? text : `https://${text}`) } catch { return { ok: false, reason: 'invalid_url' } }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return { ok: false, reason: 'invalid_url' }
  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  if (!host.includes('.') || !/^[a-z0-9.-]+$/.test(host)) return { ok: false, reason: 'invalid_url' }
  if (NOT_A_SITE.some((d) => host === d || host.endsWith(`.${d}`))) return { ok: false, reason: 'social_site' }
  if (PLATFORM_SITES.some((d) => host === d || host.endsWith(`.${d}`))) return { ok: false, reason: 'platform_site' }
  return { ok: true, origin: `https://${host}` }
}

// ── falhas ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** robots.txt "indisponível" no sentido do RFC 9309 (4xx): vale "tudo permitido"; a home dirá a verdade sobre o bloqueio. */
const ROBOTS_ABSENT_OK = new Set<FetchFailure>(['http_4xx', 'http_403', 'cdn_challenge', 'not_html'])

// Regra de 09/10/2026 (dono): QUALQUER erro ao ler o site (HTTP 4xx/5xx/429, sem resposta, DNS, TLS) encerra a leitura na hora e o usuário é
// avisado; o servidor não repete. Antes 5xx/429/timeout/rede viravam 'retry' (3 tentativas, ~6 min), e um site com a hospedagem pausada
// (503 DEPLOYMENT_PAUSED) deixava o botão "Lendo o site…" parecendo travado. O campo `retryable` do fetch-site.ts só DESCREVE o erro; a
// política é esta. A repetição que sobra (retry/worker_error, em worker-run.ts) é de falha NOSSA (banco/interruptor), nunca do site.
function failureOutcome(reason: FetchFailure): EnrichOutcome {
  return { kind: 'skipped', reason: reason as SkipReason }
}

// ── páginas de contato ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const CONTACT_SLUGS = new Set(['contato', 'contatos', 'contact', 'contacts', 'contact-us', 'fale-conosco', 'faleconosco', 'fale-com-a-gente'])
const ABOUT_SLUGS = new Set(['sobre', 'sobre-nos', 'quem-somos', 'about', 'about-us', 'a-empresa', 'institucional'])
const HREF_RE = /href\s*=\s*["']([^"'#>\s]{1,300})["']/gi

function stripWww(host: string): string {
  const h = host.toLowerCase()
  return h.startsWith('www.') ? h.slice(4) : h
}

/** links do MESMO site que parecem "contato" (primeiro) ou "sobre" (depois); sem query, sem a própria home, sem duplicata. */
function findContactLinks(html: string, baseUrl: string): string[] {
  let base: URL
  try { base = new URL(baseUrl) } catch { return [] }
  const found = new Map<string, number>() // url -> grupo (0 contato, 1 sobre)
  for (const m of html.slice(0, 600_000).matchAll(HREF_RE)) {
    let u: URL
    try { u = new URL(m[1], base) } catch { continue }
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || stripWww(u.hostname) !== stripWww(base.hostname)) continue
    const segments = u.pathname.split('/').filter(Boolean)
    if (segments.length === 0 || segments.length > 2) continue
    const last = segments[segments.length - 1].toLowerCase().replace(/\.(html?|php|aspx?)$/, '')
    const group = CONTACT_SLUGS.has(last) ? 0 : ABOUT_SLUGS.has(last) ? 1 : -1
    if (group === -1) continue
    const url = u.origin + u.pathname
    if (url === base.origin + base.pathname || found.has(url)) continue
    found.set(url, group)
  }
  return [...found].sort((a, b) => a[1] - b[1]).map(([url]) => url).slice(0, MAX_EXTRA_PAGES)
}

// ── fusão de páginas ───────────────────────────────────────────────────────────────────────────────────────────────────────────
function merge(into: SiteContacts, from: SiteContacts): void {
  const byAddress = new Map(into.emails.map((e) => [e.address, e]))
  for (const e of from.emails) {
    const known = byAddress.get(e.address)
    if (known) known.fromMailto = known.fromMailto || e.fromMailto
    else { const copy: ExtractedEmail = { ...e }; into.emails.push(copy); byAddress.set(copy.address, copy) }
  }
  into.instagram ??= from.instagram
  into.facebook ??= from.facebook
  into.linkedin ??= from.linkedin
  into.whatsapp ??= from.whatsapp
}

function hostOf(url: string): string {
  try { return new URL(url).hostname } catch { return '' }
}

export async function enrichFromWebsite(website: string, deps: EnrichDeps): Promise<EnrichOutcome> {
  const norm = normalizeWebsite(website)
  if (!norm.ok) return { kind: 'skipped', reason: norm.reason }
  let origin = norm.origin

  // 1) robots.txt — também decide https × http (site sem TLS válido cai para http: só lemos conteúdo público, nada sensível é enviado)
  let robotsRes = await deps.fetchPage(`${origin}/robots.txt`, { robots: true })
  if (!robotsRes.ok && (robotsRes.reason === 'network' || robotsRes.reason === 'tls') && origin.startsWith('https://')) {
    origin = `http://${origin.slice('https://'.length)}`
    robotsRes = await deps.fetchPage(`${origin}/robots.txt`, { robots: true })
  }
  let rules = parseRobots('', ROBOTS_TOKEN)
  if (robotsRes.ok) rules = parseRobots(robotsRes.body, ROBOTS_TOKEN)
  else if (!ROBOTS_ABSENT_OK.has(robotsRes.reason)) return failureOutcome(robotsRes.reason)

  // 2) home
  if (!rules.allows('/')) return { kind: 'skipped', reason: 'robots_disallow' }
  const home = await deps.fetchPage(`${origin}/`)
  if (!home.ok) return failureOutcome(home.reason)

  const all = extractSiteContacts(home.body, hostOf(home.url))
  let pages = 1

  // 3) páginas de contato — só enquanto não houver e-mail utilizável
  if (!pickBestEmail(all.emails)) {
    for (const link of findContactLinks(home.body, home.url)) {
      if (deps.canContinue && !deps.canContinue()) break
      if (!rules.allows(new URL(link).pathname)) continue
      const page = await deps.fetchPage(link)
      if (!page.ok) continue // melhor esforço: falha numa página extra não derruba o que a home já deu
      pages++
      merge(all, extractSiteContacts(page.body, hostOf(page.url)))
      if (pickBestEmail(all.emails)) break
    }
  }

  return {
    kind: 'done',
    contacts: { email: pickBestEmail(all.emails), instagram: all.instagram, facebook: all.facebook, linkedin: all.linkedin, whatsapp: all.whatsapp },
    pages,
    ignoredEmails: all.emails.filter((e) => e.kind === 'other').length,
  }
}
