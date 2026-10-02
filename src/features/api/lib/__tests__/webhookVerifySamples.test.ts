import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { VERIFY_LANGUAGES, VERIFY_SAMPLES } from '../webhookVerifySamples'

const SECRET = 'whsec_teste_unitario'

/** Executa de verdade o snippet Node.js publicado na tela (sem a linha de import). */
function loadNodeVerifier(secret: string): (rawBody: string, header: string | undefined) => boolean {
  const body = VERIFY_SAMPLES.node.replace("import crypto from 'node:crypto'\n", '').replace('export function', 'function')
  const factory = new Function('crypto', 'process', 'Buffer', 'Date', `${body}\nreturn assinaturaValida`)
  const nodeCrypto = { createHmac, timingSafeEqual: (a: Buffer, b: Buffer) => a.equals(b) }
  return factory(nodeCrypto, { env: { DIZPARA_WEBHOOK_SECRET: secret } }, Buffer, Date)
}

function sign(timestamp: number, rawBody: string): string {
  // Mesmo cálculo do servidor (webhook-delivery.ts): HMAC-SHA256 hex de `${t}.${corpo}`.
  return `t=${timestamp},v1=${createHmac('sha256', SECRET).update(`${timestamp}.${rawBody}`).digest('hex')}`
}

const NOW = () => Math.floor(Date.now() / 1000)

describe('snippets de verificação de assinatura', () => {
  it('existem em Node, Python e PHP', () => {
    expect(VERIFY_LANGUAGES.map((l) => l.id)).toEqual(['node', 'python', 'php'])
  })

  it('leem o segredo de variável de ambiente, nunca de um valor colado', () => {
    expect(VERIFY_SAMPLES.node).toContain('process.env.DIZPARA_WEBHOOK_SECRET')
    expect(VERIFY_SAMPLES.python).toContain('os.environ["DIZPARA_WEBHOOK_SECRET"]')
    expect(VERIFY_SAMPLES.php).toContain("getenv('DIZPARA_WEBHOOK_SECRET')")
    for (const code of Object.values(VERIFY_SAMPLES)) expect(code).not.toMatch(/whsec_[0-9a-f]{16,}/)
  })

  it('usam comparação em tempo constante e a tolerância de 5 minutos (300 s)', () => {
    expect(VERIFY_SAMPLES.node).toContain('timingSafeEqual')
    expect(VERIFY_SAMPLES.python).toContain('compare_digest')
    expect(VERIFY_SAMPLES.php).toContain('hash_equals')
    for (const code of Object.values(VERIFY_SAMPLES)) expect(code).toContain('300')
  })

  it('o snippet Node aceita uma assinatura legítima gerada como o servidor gera', () => {
    const verify = loadNodeVerifier(SECRET)
    const raw = '{"id":"evt_1","event":"lead.created","data":{"lead":{"id":"x"}}}'
    expect(verify(raw, sign(NOW(), raw))).toBe(true)
  })

  it('o snippet Node recusa corpo adulterado, segredo errado e cabeçalhos quebrados', () => {
    const verify = loadNodeVerifier(SECRET)
    const raw = '{"id":"evt_1"}'
    expect(verify(`${raw} `, sign(NOW(), raw))).toBe(false)
    expect(loadNodeVerifier('whsec_outro')(raw, sign(NOW(), raw))).toBe(false)
    expect(verify(raw, undefined)).toBe(false)
    expect(verify(raw, '')).toBe(false)
    expect(verify(raw, 't=abc,v1=00')).toBe(false)
    expect(verify(raw, `t=${NOW()}`)).toBe(false)
  })

  it('o snippet Node recusa timestamp fora da tolerância (replay), no passado e no futuro', () => {
    const verify = loadNodeVerifier(SECRET)
    const raw = '{"id":"evt_1"}'
    expect(verify(raw, sign(NOW() - 301, raw))).toBe(false)
    expect(verify(raw, sign(NOW() + 301, raw))).toBe(false)
    expect(verify(raw, sign(NOW() - 250, raw))).toBe(true)
  })
})
