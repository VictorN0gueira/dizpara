import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { verifyDizParaSignature } from './signature'

// Assinatura dos webhooks de saída do DizPara (docs/api/webhooks.md): header `X-DizPara-Signature: t=<unix>,v1=<hex>`, com
// v1 = HMAC-SHA256(segredo, "<t>.<corpo bruto>"). A chave é a string INTEIRA `whsec_…` em UTF-8 (NÃO é Svix: não decodifica base64).
// O segredo e o corpo abaixo são sintéticos.

const SECRET = 'whsec_segredo_sintetico_para_teste'
const BODY = '{"id":"evt_1","api_version":"v1","event":"lead.created","data":{"lead":{"id":"l1"}}}'
const NOW = 1_790_000_000

function sign(body: string | Buffer, t: number, secret = SECRET): string {
  const mac = createHmac('sha256', secret).update(`${t}.`).update(body).digest('hex')
  return `t=${t},v1=${mac}`
}

describe('verifyDizParaSignature', () => {
  it('aceita a assinatura correta (corpo como texto ou como bytes)', () => {
    expect(verifyDizParaSignature(BODY, sign(BODY, NOW), SECRET, { nowSec: NOW })).toEqual({ ok: true })
    expect(verifyDizParaSignature(Buffer.from(BODY), sign(BODY, NOW), SECRET, { nowSec: NOW })).toEqual({ ok: true })
  })

  it('a chave é a string inteira com o prefixo whsec_ (tirar o prefixo, ou decodificar base64 à la Svix, NÃO valida)', () => {
    const withoutPrefix = sign(BODY, NOW, SECRET.replace(/^whsec_/, ''))
    expect(verifyDizParaSignature(BODY, withoutPrefix, SECRET, { nowSec: NOW })).toEqual({ ok: false, reason: 'mismatch' })
    const svixStyle = sign(BODY, NOW, Buffer.from(SECRET.replace(/^whsec_/, ''), 'base64').toString('binary'))
    expect(verifyDizParaSignature(BODY, svixStyle, SECRET, { nowSec: NOW }).ok).toBe(false)
  })

  it('recusa segredo errado e corpo adulterado (um byte basta)', () => {
    expect(verifyDizParaSignature(BODY, sign(BODY, NOW, 'whsec_outro'), SECRET, { nowSec: NOW })).toEqual({ ok: false, reason: 'mismatch' })
    expect(verifyDizParaSignature(BODY + ' ', sign(BODY, NOW), SECRET, { nowSec: NOW })).toEqual({ ok: false, reason: 'mismatch' })
    expect(verifyDizParaSignature(BODY.replace('l1', 'l2'), sign(BODY, NOW), SECRET, { nowSec: NOW })).toEqual({ ok: false, reason: 'mismatch' })
  })

  it('a assinatura amarra o timestamp: trocar o t do header por outro (mesmo v1) não valida', () => {
    const header = sign(BODY, NOW)
    const forged = header.replace(`t=${NOW}`, `t=${NOW + 1}`)
    expect(verifyDizParaSignature(BODY, forged, SECRET, { nowSec: NOW + 1 })).toEqual({ ok: false, reason: 'mismatch' })
  })

  it('recusa timestamp antigo (replay) além da tolerância de 5 minutos, mas aceita dentro dela', () => {
    expect(verifyDizParaSignature(BODY, sign(BODY, NOW - 299), SECRET, { nowSec: NOW })).toEqual({ ok: true })
    expect(verifyDizParaSignature(BODY, sign(BODY, NOW - 301), SECRET, { nowSec: NOW })).toEqual({ ok: false, reason: 'stale' })
  })

  it('recusa timestamp no futuro além da tolerância (relógio adulterado)', () => {
    expect(verifyDizParaSignature(BODY, sign(BODY, NOW + 301), SECRET, { nowSec: NOW })).toEqual({ ok: false, reason: 'stale' })
  })

  it('a tolerância é configurável', () => {
    expect(verifyDizParaSignature(BODY, sign(BODY, NOW - 600), SECRET, { nowSec: NOW, toleranceSec: 900 })).toEqual({ ok: true })
  })

  it('header ausente, vazio ou fora do formato', () => {
    expect(verifyDizParaSignature(BODY, undefined, SECRET, { nowSec: NOW })).toEqual({ ok: false, reason: 'missing_header' })
    expect(verifyDizParaSignature(BODY, null, SECRET, { nowSec: NOW })).toEqual({ ok: false, reason: 'missing_header' })
    expect(verifyDizParaSignature(BODY, '', SECRET, { nowSec: NOW })).toEqual({ ok: false, reason: 'missing_header' })
    for (const bad of ['lixo', 't=abc,v1=00', `t=${NOW}`, `v1=${'0'.repeat(64)}`, `t=${NOW},v1=nao-e-hex`, `t=${NOW},v1=${'0'.repeat(63)}`, `t=,v1=${'0'.repeat(64)}`]) {
      expect(verifyDizParaSignature(BODY, bad, SECRET, { nowSec: NOW }), bad).toEqual({ ok: false, reason: 'bad_format' })
    }
  })

  it('segredo ausente falha fechado (nunca aceita sem segredo)', () => {
    expect(verifyDizParaSignature(BODY, sign(BODY, NOW), '', { nowSec: NOW })).toEqual({ ok: false, reason: 'missing_secret' })
    expect(verifyDizParaSignature(BODY, sign(BODY, NOW), undefined, { nowSec: NOW })).toEqual({ ok: false, reason: 'missing_secret' })
  })

  it('aceita v1 em maiúsculas (hex não diferencia caixa) e ignora campos extras no header', () => {
    const upper = sign(BODY, NOW).replace(/v1=([0-9a-f]+)/, (_m, h: string) => `v1=${h.toUpperCase()}`)
    expect(verifyDizParaSignature(BODY, upper, SECRET, { nowSec: NOW })).toEqual({ ok: true })
    expect(verifyDizParaSignature(BODY, `${sign(BODY, NOW)},v0=ignorado`, SECRET, { nowSec: NOW })).toEqual({ ok: true })
  })

  it('usa o relógio real quando nowSec não é informado', () => {
    const t = Math.floor(Date.now() / 1000)
    expect(verifyDizParaSignature(BODY, sign(BODY, t), SECRET)).toEqual({ ok: true })
  })
})
