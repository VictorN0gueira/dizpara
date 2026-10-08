// Extração de contato do HTML da home de um lead: e-mail, Instagram, Facebook, LinkedIn (só página de EMPRESA) e WhatsApp.
//
// Regras de projeto (cada uma tem teste em extract.test.ts):
//  - o HTML vem de um site de TERCEIRO (hostil por definição): nada aqui pode ser quadrático. Os blocos <style>/<!-- --> saem por
//    indexOf (linear) e o e-mail usa lookbehind + quantificadores limitados — um blob de 400 KB sem '@' não pode travar o worker;
//  - só se guarda o que é plausivelmente DO negócio: domínio próprio ou webmail. E-mail de agência/plataforma ("other") é devolvido
//    mas pickBestEmail nunca o escolhe;
//  - as URLs sociais saem CANÔNICAS (host fixo + handle saneado), então a tela pode renderizá-las como link sem risco de injeção;
//  - LinkedIn só /company/ (perfil pessoal de pessoa física não entra: minimização, LGPD).

export type EmailKind = 'own' | 'webmail' | 'other'
export interface ExtractedEmail { address: string; kind: EmailKind; fromMailto: boolean }
export interface SiteContacts {
  emails: ExtractedEmail[]
  instagram: string | null
  facebook: string | null
  linkedin: string | null
  whatsapp: string | null
}

const MAX_HTML_CHARS = 600_000

// ── pré-processamento (tudo linear) ────────────────────────────────────────────────────────────────────────────────────────────
/** minúsculas só em ASCII: preserva o comprimento (toLowerCase muda o tamanho em alguns alfabetos e desalinharia os índices). */
function asciiLower(s: string): string {
  return s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32))
}

/** remove blocos [open ... close]; sem fechamento, o resto vira conteúdo do bloco (como no navegador). */
function stripBlocks(src: string, open: string, close: string): string {
  const lower = asciiLower(src)
  let out = ''
  let pos = 0
  for (;;) {
    const i = lower.indexOf(open, pos)
    if (i === -1) { out += src.slice(pos); break }
    out += src.slice(pos, i) + ' '
    const j = lower.indexOf(close, i + open.length)
    if (j === -1) break
    pos = j + close.length
  }
  return out
}

const NAMED_ENTITIES: Record<string, string> = {
  '&commat;': '@', '&period;': '.', '&amp;': '&', '&nbsp;': ' ', '&quot;': '"', '&lt;': '<', '&gt;': '>', '&apos;': "'",
}

function decodeEntities(s: string): string {
  return s.replace(/&#(\d{1,7});|&#[xX]([0-9a-fA-F]{1,6});|&[a-zA-Z]{2,8};/g, (m, dec, hex) => {
    const cp = dec ? Number(dec) : hex ? parseInt(hex, 16) : null
    if (cp !== null) return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : ' '
    return NAMED_ENTITIES[m.toLowerCase()] ?? m
  })
}

/** JSON-LD e scripts escapam '@' como @ e '>' como > (que, colado, vira "u003econtato@..."). */
function unescapeJson(s: string): string {
  return s.replace(/\\u([0-9a-fA-F]{4})/g, (_m, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\\//g, '/')
}

// ── Cloudflare "email protection": o endereço vem em hexadecimal, XOR com a 1ª chave ───────────────────────────────────────────
export function decodeCfEmail(hex: string): string | null {
  if (!/^[0-9a-fA-F]{4,400}$/.test(hex) || hex.length % 2 !== 0) return null
  const key = parseInt(hex.slice(0, 2), 16)
  let out = ''
  for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key)
  return out.includes('@') ? out : null
}

// ── e-mail ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// lookbehind: o local-part só começa num limite; {1,64}: nunca varre uma corrida longa a cada posição (evita O(n²)).
// '%' fica no lookbehind e FORA do local-part: "%20joao@x.com" (href malformado) não vira "20joao@x.com" nem "%20joao@x.com".
const EMAIL_RE = /(?<![A-Za-z0-9._%+\-])[A-Za-z0-9._+\-]{1,64}@((?:[A-Za-z0-9\-]{1,63}\.){1,8}[A-Za-z]{2,24})(?![A-Za-z0-9\-])/g
// Validação ancorada de TODO endereço aceito, venha de onde vier (texto, mailto, JSON-LD ou data-cfemail decodificado — este último
// é uma sequência de bytes arbitrária e nunca passou pelo EMAIL_RE). Local-part começa por letra/dígito. O banco repete a regra.
const STRICT_EMAIL_RE = /^[A-Za-z0-9][A-Za-z0-9._+\-]{0,63}@(?:[A-Za-z0-9\-]{1,63}\.){1,8}[A-Za-z]{2,24}$/
const MAILTO_RE = /href\s*=\s*["']\s*mailto:([^"'>\s]{1,300})/gi
const CF_ATTR_RE = /data-cfemail\s*=\s*["']([0-9a-fA-F]{4,400})["']/g
const CF_HREF_RE = /email-protection#([0-9a-fA-F]{4,400})/g

const IMG_EXT = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.css', '.js', '.ico', '.woff', '.woff2', '.ttf', '.map']
const BAD_DOMAINS = new Set([
  'example.com', 'example.org', 'example.net', 'email.com', 'domain.com', 'seudominio.com', 'seudominio.com.br', 'seusite.com', 'seusite.com.br',
  'meusite.com', 'meusite.com.br', 'yourdomain.com', 'mysite.com', 'site.com', 'test.com', 'teste.com', 'teste.com.br',
  'sentry.io', 'wixpress.com', 'godaddy.com', 'domainsbyproxy.com',
])
const BAD_SUFFIXES = ['.sentry.io', '.wixpress.com', '.sentry-next.wixpress.com']
const WEBMAIL = new Set([
  'gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.com.br', 'outlook.com', 'outlook.com.br', 'live.com', 'msn.com', 'yahoo.com',
  'yahoo.com.br', 'icloud.com', 'me.com', 'uol.com.br', 'bol.com.br', 'terra.com.br', 'ig.com.br', 'globo.com', 'globomail.com',
  'zipmail.com.br', 'oi.com.br', 'r7.com', 'protonmail.com', 'proton.me',
])
// sufixo público de 2 rótulos (com.br, org.br, co.uk...): não é um domínio de ninguém
const SECOND_LEVEL = new Set(['com', 'net', 'org', 'gov', 'edu', 'co', 'ac', 'or', 'ne'])

function isPublicSuffix(domain: string): boolean {
  const labels = domain.split('.')
  return labels.length === 2 && SECOND_LEVEL.has(labels[0]) && labels[1].length === 2
}

function stripWww(host: string): string {
  const h = host.toLowerCase().replace(/^\.+/, '')
  return h.startsWith('www.') ? h.slice(4) : h
}

function acceptableAddress(address: string): boolean {
  if (address.length > 254 || !STRICT_EMAIL_RE.test(address)) return false
  const at = address.lastIndexOf('@')
  const local = address.slice(0, at)
  const domain = address.slice(at + 1)
  if (!local || local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false
  if (/^[0-9a-f]{32,}$/.test(local)) return false // hash/ID de rastreamento
  if (IMG_EXT.some((ext) => domain.endsWith(ext) || address.endsWith(ext))) return false
  if (BAD_DOMAINS.has(domain) || BAD_SUFFIXES.some((s) => domain.endsWith(s))) return false
  if (isPublicSuffix(domain)) return false
  return true
}

function classify(address: string, siteHost: string): EmailKind {
  const domain = address.slice(address.lastIndexOf('@') + 1)
  const base = stripWww(siteHost)
  if (domain === base || domain.endsWith('.' + base) || base.endsWith('.' + domain)) return 'own'
  return WEBMAIL.has(domain) ? 'webmail' : 'other'
}

function collectEmails(raw: string, text: string, siteHost: string): ExtractedEmail[] {
  const found = new Map<string, boolean>() // endereço -> veio de mailto/cf-href
  const add = (candidate: string, fromMailto: boolean) => {
    const address = candidate.trim().toLowerCase()
    if (!address.includes('@') || !acceptableAddress(address)) return
    found.set(address, (found.get(address) ?? false) || fromMailto)
  }
  for (const m of raw.matchAll(CF_HREF_RE)) { const d = decodeCfEmail(m[1]); if (d) add(d, true) }
  for (const m of raw.matchAll(CF_ATTR_RE)) { const d = decodeCfEmail(m[1]); if (d) add(d, false) }
  for (const m of text.matchAll(MAILTO_RE)) {
    let value = m[1]
    try { value = decodeURIComponent(value) } catch { /* % solto: usa como veio */ }
    for (const part of value.split('?')[0].split(/[,;]/)) {
      for (const e of part.matchAll(EMAIL_RE)) add(e[0], true)
    }
  }
  for (const e of text.matchAll(EMAIL_RE)) add(e[0], false)
  return [...found].map(([address, fromMailto]) => ({ address, kind: classify(address, siteHost), fromMailto }))
}

// ── redes sociais ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
const SKIP_HANDLE = new Set([
  '', 'home', 'home.php', 'pages', 'people', 'help', 'about', 'policies', 'policy', 'legal', 'tos', 'privacy', 'settings', 'sharer',
  'sharer.php', 'share', 'share.php', 'tr', 'profile.php', 'plugins', 'dialog', 'intent', 'login', 'login.php', 'permalink.php',
  'story.php', 'p', 'reel', 'reels', 'explore', 'stories', 'tv', 'watch', 'events', 'groups', 'marketplace', 'gaming', 'photo',
  'photo.php', 'hashtag', 'search', 'accounts', 'direct', 'public', 'l.php', 'business', 'ads', 'developers', 'badges',
])
const IG_RE = /(?:https?:)?\/\/(?:www\.)?(?:instagram\.com|instagr\.am)\/([A-Za-z0-9_.]{1,30})(?![A-Za-z0-9_.])/gi
const FB_RE = /(?:https?:)?\/\/(?:www\.|m\.|web\.|pt-br\.|business\.)?(?:facebook\.com|fb\.com)\/([A-Za-z0-9_.\-]{3,80})(?![A-Za-z0-9_.\-])/gi
const LI_RE = /(?:https?:)?\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/company\/([A-Za-z0-9_.\-]{1,100})(?![A-Za-z0-9_.\-%])/gi
const WA_ME_RE = /wa\.me\/\+?(\d{10,15})(?!\d)/gi
const WA_SEND_RE = /(?:api\.|web\.)?whatsapp\.com\/send\/?\?[^"'\s<>]{0,300}/gi
const WA_PHONE_RE = /phone=(?:%2B|\+)?(\d{10,15})(?!\d)/i

/**
 * Escolhe o perfil da empresa entre os links da página: o mais CITADO vence (o crédito "feito por <agência>" costuma aparecer uma vez,
 * no rodapé; o perfil do negócio aparece no topo, no rodapé e nos ícones) e o empate fica com o primeiro do documento. O handle precisa
 * ter ao menos uma letra/dígito ("...", "___" passariam na regex, mas o banco os recusaria e o perfil bom seguinte se perderia).
 */
function bestHandle(text: string, re: RegExp, accept: (handle: string) => boolean): string | null {
  const seen = new Map<string, { handle: string; count: number }>() // Map preserva a ordem de inserção: o empate fica com o primeiro
  for (const m of text.matchAll(re)) {
    const lower = m[1].toLowerCase()
    if (SKIP_HANDLE.has(lower) || lower.endsWith('.php') || !/[a-z0-9]/.test(lower) || !accept(lower)) continue
    const known = seen.get(lower)
    if (known) known.count++
    else seen.set(lower, { handle: m[1], count: 1 })
  }
  let best: { handle: string; count: number } | null = null
  for (const candidate of seen.values()) if (!best || candidate.count > best.count) best = candidate
  return best ? best.handle : null
}

function firstWhatsapp(text: string): string | null {
  let best: { index: number; digits: string } | null = null
  for (const m of text.matchAll(WA_ME_RE)) { best = { index: m.index ?? 0, digits: m[1] }; break }
  for (const m of text.matchAll(WA_SEND_RE)) {
    const p = WA_PHONE_RE.exec(m[0])
    if (p && (!best || (m.index ?? 0) < best.index)) { best = { index: m.index ?? 0, digits: p[1] }; break }
  }
  return best ? `https://wa.me/${best.digits}` : null
}

export function extractSiteContacts(html: string, siteHost: string): SiteContacts {
  const raw = stripBlocks(stripBlocks(html.slice(0, MAX_HTML_CHARS), '<!--', '-->'), '<style', '</style>')
  const text = unescapeJson(decodeEntities(raw))

  const ig = bestHandle(text, IG_RE, () => true)
  const fb = bestHandle(text, FB_RE, (h) => !/^\d+$/.test(h))
  const li = bestHandle(text, LI_RE, () => true)

  return {
    emails: collectEmails(raw, text, siteHost),
    instagram: ig ? `https://www.instagram.com/${ig}/` : null,
    facebook: fb ? `https://www.facebook.com/${fb}` : null,
    linkedin: li ? `https://www.linkedin.com/company/${li}/` : null,
    whatsapp: firstWhatsapp(text),
  }
}

// ── escolha do e-mail a gravar ─────────────────────────────────────────────────────────────────────────────────────────────────
// Caixas que NUNCA são alvo de prospecção: automáticas (noreply...) e as de função interna/regulatória. Mandar oferta comercial para o
// encarregado de dados (dpo/lgpd), o RH (vagas), o jurídico ou a ouvidoria é o pior alvo possível — LGPD e reputação do remetente —,
// então elas não entram nem "por falta de coisa melhor": sem outro candidato o lead fica sem e-mail.
const JUNK_RE = new RegExp('^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer-daemon|postmaster|abuse|webmaster|hostmaster|bounces?|'
  + 'privacidade|privacy|lgpd|dpo|encarregado|titular|protecaodedados|juridico|legal|compliance|ouvidoria|'
  + 'rh|recrutamento|vagas|trabalheconosco|curriculo|curriculos)(?:[._+-].*)?$')
const ROLE_ORDER = ['contato', 'comercial', 'vendas', 'atendimento', 'contact', 'sales', 'info', 'ola', 'hello', 'faleconosco', 'sac',
  'orcamento', 'orcamentos', 'relacionamento', 'administrativo', 'adm']

function roleRank(local: string): number {
  const i = ROLE_ORDER.findIndex((r) => local === r || /^[._+-]/.test(local.slice(r.length)) && local.startsWith(r))
  return i === -1 ? ROLE_ORDER.length : i
}

/**
 * Escolhe UM e-mail para gravar no lead (ou null). "other" (agência, plataforma, terceiro) nunca é escolhido; caixas automáticas e de
 * função interna (noreply, privacidade/DPO, RH, jurídico...) são descartadas; webmail só quando veio de um link mailto: (e-mail de
 * depoimento ou do desenvolvedor, em texto corrido, não é do negócio). Domínio próprio vale mesmo em texto corrido.
 * Ordem: domínio próprio > webmail; caixa de função (contato, vendas...) > nome pessoal; mailto > texto; ordem de descoberta.
 */
export function pickBestEmail(emails: ExtractedEmail[]): string | null {
  const ranked = emails
    .map((e, index) => ({ e, index, local: e.address.slice(0, e.address.lastIndexOf('@')) }))
    .filter(({ e, local }) => e.kind !== 'other' && !(e.kind === 'webmail' && !e.fromMailto) && !JUNK_RE.test(local))
    .map((c) => ({
      ...c,
      key: [c.e.kind === 'own' ? 0 : 1, roleRank(c.local), c.e.fromMailto ? 0 : 1, c.index],
    }))
  ranked.sort((a, b) => {
    for (let i = 0; i < a.key.length; i++) if (a.key[i] !== b.key[i]) return a.key[i] - b.key[i]
    return 0
  })
  return ranked.length ? ranked[0].e.address : null
}
