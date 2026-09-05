// Guard de SSRF pra host SMTP configurado pelo usuário — extraído de
// test-smtp/index.ts (achado 15.6 do Ultimate Code Review) na Fase 5 da
// mega-auditoria (2026-09-05): o guard só existia dentro de test-smtp,
// nunca nos 3 pontos que fazem o envio REAL (send-email, flow-processor,
// trigger-processor) — clicar em "Testar" é opcional, então salvar um
// smtp_host apontando pra rede interna e criar uma campanha bypassava o
// guard por completo. Mesmo padrão "correção não propagada pros
// call-sites irmãos" já documentado no CLAUDE.md.

// Converte host puramente numérico (ex.: "2130706433") pra dotted-decimal.
function ipv4FromDecimal(host: string): string | null {
  if (!/^\d+$/.test(host)) return null
  const n = Number(host)
  if (!Number.isInteger(n) || n < 0 || n > 0xFFFFFFFF) return null
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')
}

// Converte host com octetos em octal/hex (ex.: "0177.0.0.1", "0x7f.0.0.1")
// pra dotted-decimal — mesma técnica de bypass usada contra parsers ingênuos.
function ipv4FromOctalOrHexParts(host: string): string | null {
  const parts = host.split('.')
  if (parts.length !== 4) return null
  const decParts: number[] = []
  for (const p of parts) {
    let v: number
    if (/^0x[0-9a-f]+$/i.test(p)) v = parseInt(p, 16)
    else if (/^0[0-7]+$/.test(p)) v = parseInt(p, 8)
    else if (/^\d+$/.test(p)) v = parseInt(p, 10)
    else return null
    if (!Number.isFinite(v) || v < 0 || v > 255) return null
    decParts.push(v)
  }
  return decParts.join('.')
}

// Bloqueia IPs privados/localhost para prevenir SSRF (checagem síncrona,
// sem DNS — usada tanto no host literal quanto nos IPs resolvidos).
export function isPrivateHost(hostRaw: string): boolean {
  const h = hostRaw.trim().toLowerCase().replace(/^\[|\]$/g, '')
  const normalized = ipv4FromDecimal(h) ?? ipv4FromOctalOrHexParts(h) ?? h

  // Fase 5 da mega-auditoria (ALTO): IPv4-mapped IPv6 (::ffff:x.x.x.x) só
  // tinha o caso 127.x hardcoded — ::ffff:169.254.169.254, ::ffff:10.x etc
  // passavam direto. Extrai a parte IPv4 e reaplica as mesmas regras.
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(normalized)
  if (mapped) return isPrivateHost(mapped[1])

  return (
    normalized === 'localhost' ||
    normalized === '0.0.0.0' ||
    normalized === '::1' ||
    normalized === '0:0:0:0:0:0:0:1' ||
    /^127\./.test(normalized) ||
    /^10\./.test(normalized) ||
    /^192\.168\./.test(normalized) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(normalized) ||
    /^169\.254\./.test(normalized) ||
    /^fc00:/i.test(normalized) ||
    /^fd[0-9a-f]{2}:/i.test(normalized) ||
    /^fe80:/i.test(normalized) ||
    /^metadata\.google\.internal/i.test(normalized)
  )
}

// Resolve o hostname via DNS e checa se algum IP retornado é privado —
// fecha o gap de um domínio próprio apontando pra 169.254.169.254
// (metadata da nuvem) ou qualquer outra rede interna via rebinding.
export async function resolvesToPrivateIp(host: string): Promise<boolean> {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, '')
  // Já é um literal de IP (v4 puro ou contém ':') — sem DNS a fazer.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':')) return false
  try {
    const records = await Deno.resolveDns(h, 'A')
    if (records.some(ip => isPrivateHost(ip))) return true
  } catch {
    // Falha de resolução não é SSRF — deixa a tentativa de conexão real
    // falhar depois com um erro de rede legível, em vez de bloquear aqui.
  }
  try {
    const records6 = await Deno.resolveDns(h, 'AAAA')
    return records6.some(ip => isPrivateHost(ip))
  } catch {
    return false
  }
}

// Checagem completa (literal + DNS) pronta pra usar antes de qualquer
// nodemailer.createTransport({ host, ... }) com host vindo do usuário.
export async function isUnsafeSmtpHost(host: string): Promise<boolean> {
  return isPrivateHost(host) || await resolvesToPrivateIp(host)
}
