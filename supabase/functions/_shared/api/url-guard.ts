// Guard de host dos webhooks de saída (SSRF). Bloqueia por CIDR COMPLETO tudo que
// não é endereço público roteável: o guard anterior (_shared/evolution.ts) só
// conhecia loopback/RFC1918/metadata e deixava passar `[::]`, `100.64.0.0/10`
// (CGNAT), `169.254.170.2`, `198.18.0.0/15`, multicast, `fec0::/10`, 6to4 etc.
//
// Opera sobre o hostname JÁ NORMALIZADO pelo WHATWG URL (grafias decimal/octal/
// hex de IPv4 viram `a.b.c.d`; IPv6 vira hex minúsculo comprimido). As funções
// `isBlocked*` não resolvem DNS; a checagem com DNS é `classifyWebhookHost`
// (no fim deste arquivo), a MESMA no cadastro e na entrega (webhook-delivery.ts).
//
// Fail-closed: qualquer coisa que não dê pra interpretar é considerada bloqueada.

type Ipv4 = readonly [number, number, number, number]

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/

function parseIpv4(text: string): Ipv4 | null {
  const match = IPV4_RE.exec(text)
  if (!match) return null
  const parts = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])]
  if (parts.some((n) => n > 255)) return null
  return [parts[0], parts[1], parts[2], parts[3]]
}

/** IPv4 que NÃO é um endereço público de unicast. */
function isReservedIpv4([a, b, c]: Ipv4): boolean {
  if (a === 0) return true // 0.0.0.0/8 ("esta rede")
  if (a === 10) return true // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 CGNAT
  if (a === 127) return true // loopback
  if (a === 169 && b === 254) return true // link-local (inclui metadata 169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true // RFC1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true // 192.0.0.0/24 e 192.0.2.0/24
  if (a === 192 && b === 168) return true // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true // TEST-NET-3
  if (a >= 224) return true // multicast + reservado + broadcast
  return false
}

/** Parse de IPv6 (sem colchetes) em 8 grupos de 16 bits; aceita `::` e cauda IPv4. */
function parseIpv6(input: string): number[] | null {
  let text = input.toLowerCase()
  if (text.includes('.')) {
    const cut = text.lastIndexOf(':')
    const v4 = parseIpv4(text.slice(cut + 1))
    if (!v4) return null
    text = `${text.slice(0, cut + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const toGroups = (part: string): number[] | null => {
    if (part === '') return []
    const groups = part.split(':').map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN))
    return groups.some(Number.isNaN) ? null : groups
  }
  const left = toGroups(halves[0])
  const right = halves.length === 2 ? toGroups(halves[1]) : []
  if (!left || !right) return null
  const total = left.length + right.length
  if (halves.length === 1) return total === 8 ? left : null
  if (total > 7) return null
  return [...left, ...new Array<number>(8 - total).fill(0), ...right]
}

function embeddedIpv4(hi: number, lo: number): Ipv4 {
  return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]
}

function isReservedIpv6(g: number[]): boolean {
  const upperZero = g.slice(0, 5).every((x) => x === 0)
  if (upperZero && g[5] === 0xffff) return isReservedIpv4(embeddedIpv4(g[6], g[7])) // ::ffff:0:0/96 (IPv4-mapped)
  if (g.slice(0, 6).every((x) => x === 0)) return true // ::/96: "::", "::1" e IPv4-compatible
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) {
    return isReservedIpv4(embeddedIpv4(g[6], g[7])) // 64:ff9b::/96 (NAT64)
  }
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true // 64:ff9b:1::/48 (NAT64 de uso local, RFC 8215)
  if (g.slice(0, 4).every((x) => x === 0) && g[4] === 0xffff && g[5] === 0) return true // ::ffff:0:0:0/96 (SIIT, RFC 2765)
  if (g[0] === 0x2002) return true // 2002::/16 (6to4): IPv4 embutido, ninguém legítimo usa pra webhook
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0x0db8)) return true // Teredo e documentação
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true // 100::/64 discard
  if ((g[0] & 0xfe00) === 0xfc00) return true // fc00::/7 ULA
  if ((g[0] & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true // fec0::/10 site-local (obsoleto)
  if ((g[0] & 0xff00) === 0xff00) return true // ff00::/8 multicast
  return false
}

const INTERNAL_SUFFIXES = ['.localhost', '.local', '.localdomain', '.internal', '.intranet', '.lan', '.home', '.corp']

/** true = o host NÃO pode receber webhook (privado, reservado, interno ou ilegível). */
export function isBlockedWebhookHost(rawHost: string): boolean {
  // `\.+`: um ponto final só é a forma absoluta do nome, mas `kong..` não pode escapar da regra de rótulo único.
  const host = rawHost.trim().toLowerCase().replace(/\.+$/, '')
  if (!host) return true

  if (host.startsWith('[') && host.endsWith(']')) {
    const groups = parseIpv6(host.slice(1, -1))
    return groups === null ? true : isReservedIpv6(groups)
  }

  const v4 = parseIpv4(host)
  if (v4) return isReservedIpv4(v4)
  // Só dígitos/pontos que não são um IPv4 válido ("999.1.1.1", "1.2.3"): ilegível.
  if (/^[\d.]+$/.test(host)) return true

  if (host === 'localhost') return true
  if (INTERNAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true
  // Rótulo único ("kong", "db", "servidor"): só resolve em rede interna.
  if (!host.includes('.')) return true
  return false
}

/** Atalho para URL completa. URL que não parseia = bloqueada. */
export function isBlockedWebhookUrl(url: string): boolean {
  try {
    return isBlockedWebhookHost(new URL(url).hostname)
  } catch {
    return true
  }
}

// ─── classificador com DNS: a MESMA regra no cadastro e no despacho ────────────────────────────────────────────
//
// QA ao vivo (2026-10-03): o cadastro aceitava `127.0.0.1.nip.io` (resolve a 127.0.0.1) e o despacho o recusava
// por um regex de PREFIXO (^10\., ^127\., ...) aplicado ao hostname INTEIRO -- que também barrava domínios
// legítimos como `10.empresa.com.br`. Agora: literal/nome interno => blocked (sem DNS); domínio => resolve A e AAAA
// e TODO IP resolvido tem de ser público; sem registro => unresolved (o DNS pode ser configurado depois).

export type DnsResolver = (hostname: string, type: 'A' | 'AAAA') => Promise<string[]>
export type HostClass = 'public' | 'blocked' | 'unresolved'

const DNS_TIMEOUT_MS = 2000

// `async` para um throw síncrono do runtime (ex.: tipo de registro não suportado) virar rejeição, tratada em `settle`.
const denoResolver: DnsResolver = async (hostname, type) =>
  await Deno.resolveDns(hostname, type, { signal: AbortSignal.timeout(DNS_TIMEOUT_MS) })

function isLiteralIp(host: string): boolean {
  return host.startsWith('[') || /^[\d.]+$/.test(host)
}

export async function classifyWebhookHost(url: string, resolve: DnsResolver = denoResolver): Promise<HostClass> {
  let host: string
  try {
    host = new URL(url).hostname.toLowerCase().replace(/\.+$/, '')
  } catch {
    return 'blocked'
  }
  if (isBlockedWebhookHost(host)) return 'blocked'
  if (isLiteralIp(host)) return 'public'

  const settle = (type: 'A' | 'AAAA') => resolve(host, type).catch(() => [] as string[])
  const [v4, v6] = await Promise.all([settle('A'), settle('AAAA')])
  const ips = [...v4, ...v6]
  if (ips.length === 0) return 'unresolved'
  const anyBlocked = ips.some((ip) => isBlockedWebhookHost(ip.includes(':') ? `[${ip}]` : ip))
  return anyBlocked ? 'blocked' : 'public'
}
