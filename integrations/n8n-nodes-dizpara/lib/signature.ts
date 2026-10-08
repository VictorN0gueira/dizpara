import { createHmac, timingSafeEqual } from 'node:crypto'

// Verificação da assinatura dos webhooks de saída do DizPara (docs/api/webhooks.md).
//
//   X-DizPara-Signature: t=<unix segundos>,v1=<hex>      com      v1 = HMAC-SHA256(segredo, "<t>.<corpo bruto>")
//
// A chave é a string INTEIRA `whsec_…`, em UTF-8, incluindo o prefixo — NÃO é Svix/Standard Webhooks (que decodificam base64), por isso o
// nó HMAC genérico do N8N não serve e este módulo existe. O corpo tem de ser o BRUTO recebido, não o JSON reserializado.

export type SignatureFailure = 'missing_header' | 'bad_format' | 'stale' | 'mismatch' | 'missing_secret'
export type SignatureCheck = { ok: true } | { ok: false; reason: SignatureFailure }

export const DEFAULT_TOLERANCE_SEC = 300 // 5 minutos, como no guia: barra o replay de uma captura antiga
const HEX_SHA256 = /^[0-9a-fA-F]{64}$/

function parseHeader(header: string): { t: number; v1: string } | null {
  let t: number | null = null
  let v1: string | null = null
  for (const part of header.split(',')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    const key = part.slice(0, eq).trim()
    const value = part.slice(eq + 1).trim()
    if (key === 't' && /^\d{1,12}$/.test(value)) t = Number(value)
    else if (key === 'v1' && HEX_SHA256.test(value)) v1 = value.toLowerCase()
  }
  return t !== null && v1 !== null ? { t, v1 } : null
}

export function verifyDizParaSignature(
  rawBody: string | Uint8Array,
  header: string | null | undefined,
  secret: string | null | undefined,
  opts: { nowSec?: number; toleranceSec?: number } = {},
): SignatureCheck {
  // Sem segredo NUNCA aceita: um nó que perdeu o segredo tem de falhar fechado, não deixar qualquer um postar na URL do webhook.
  if (!secret) return { ok: false, reason: 'missing_secret' }
  if (!header || !header.trim()) return { ok: false, reason: 'missing_header' }
  const parsed = parseHeader(header)
  if (!parsed) return { ok: false, reason: 'bad_format' }

  const now = opts.nowSec ?? Math.floor(Date.now() / 1000)
  const tolerance = opts.toleranceSec ?? DEFAULT_TOLERANCE_SEC
  if (Math.abs(now - parsed.t) > tolerance) return { ok: false, reason: 'stale' }

  const expected = createHmac('sha256', secret).update(`${parsed.t}.`).update(rawBody).digest()
  const received = Buffer.from(parsed.v1, 'hex')
  // mesmo tamanho garantido pelo regex (32 bytes); a comparação é em tempo constante
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return { ok: false, reason: 'mismatch' }
  return { ok: true }
}
