import { describe, expect, it } from 'vitest'
import { attemptsLabel, expiryInfo, formatAbsolute, formatRelative, prettyJson } from '../format'
import { canRedeliver, isDeliveryInFlight } from '../statusMeta'
import { resolveApiLimits } from '../apiLimits'

const NOW = new Date('2026-10-02T12:00:00.000Z')

describe('expiryInfo', () => {
  it('sem data = sem expiração', () => {
    expect(expiryInfo(null, NOW)).toEqual({ state: 'never', label: 'Sem expiração' })
  })

  it('mais de 7 dias restantes: ok', () => {
    expect(expiryInfo('2026-11-01T12:00:00.000Z', NOW).state).toBe('ok')
  })

  it('7 dias ou menos: aviso', () => {
    expect(expiryInfo('2026-10-08T12:00:00.000Z', NOW).state).toBe('soon')
    expect(expiryInfo('2026-10-09T12:00:00.000Z', NOW).state).toBe('soon')
  })

  it('no passado: expirado, com texto "Expirou"', () => {
    const info = expiryInfo('2026-09-30T12:00:00.000Z', NOW)
    expect(info.state).toBe('expired')
    expect(info.label).toMatch(/^Expirou /)
  })
})

describe('formatação', () => {
  it('formatRelative devolve null para vazio/inválido (a tela escolhe o texto, ex.: "Nunca")', () => {
    expect(formatRelative(null)).toBeNull()
    expect(formatRelative('nao-e-data')).toBeNull()
    expect(formatRelative('2026-10-02T11:00:00.000Z', NOW)).toContain('há cerca de 1 hora')
  })

  it('formatAbsolute usa traço para vazio', () => {
    expect(formatAbsolute(null)).toBe('—')
    expect(formatAbsolute('2026-10-02T12:00:00.000Z')).toMatch(/02\/10\/2026/)
  })

  it('attemptsLabel e prettyJson', () => {
    expect(attemptsLabel(2, 6)).toBe('2/6')
    expect(prettyJson({ a: 1 })).toBe('{\n  "a": 1\n}')
    expect(prettyJson(undefined)).toBe('null')
  })
})

describe('regras de status de entrega', () => {
  it('só entregues e esgotadas podem ser reenviadas', () => {
    expect(canRedeliver('delivered')).toBe(true)
    expect(canRedeliver('exhausted')).toBe(true)
    expect(canRedeliver('pending')).toBe(false)
    expect(canRedeliver('delivering')).toBe(false)
  })

  it('pendentes e em andamento justificam atualização automática', () => {
    expect(isDeliveryInFlight('pending')).toBe(true)
    expect(isDeliveryInFlight('delivering')).toBe(true)
    expect(isDeliveryInFlight('delivered')).toBe(false)
  })
})

describe('resolveApiLimits', () => {
  it('sem override usa o padrão do plano', () => {
    expect(resolveApiLimits({ plan: 'pro' }, 'pro')).toEqual({ tokens: 5, webhookEndpoints: 10 })
    expect(resolveApiLimits(null, 'basico')).toEqual({ tokens: 1, webhookEndpoints: 1 })
  })

  it('override por organização (Business sob medida) vence o padrão', () => {
    expect(resolveApiLimits({ plan: 'business', api_tokens_limit: 50, api_webhook_endpoints_limit: 100 }, 'business')).toEqual({ tokens: 50, webhookEndpoints: 100 })
  })

  it('override nulo cai no padrão (não vira zero)', () => {
    expect(resolveApiLimits({ plan: 'inicial', api_tokens_limit: null, api_webhook_endpoints_limit: null }, 'inicial')).toEqual({ tokens: 2, webhookEndpoints: 3 })
  })
})
