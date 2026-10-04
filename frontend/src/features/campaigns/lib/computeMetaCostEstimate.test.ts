import { describe, it, expect } from 'vitest'
import { computeMetaCostEstimate } from './computeMetaCostEstimate'

describe('computeMetaCostEstimate', () => {
  it('mode=free -> payableCount 0, freeCount = total, costUsd 0, independente de categoria/janela', () => {
    const result = computeMetaCostEstimate({
      mode: 'free', category: 'MARKETING', recipientCount: 10, outsideWindowCount: 7, priceUsd: 0.05,
    })
    expect(result).toEqual({ payableCount: 0, freeCount: 10, costUsd: 0, overFreeQuotaCount: 0 })
  })

  it('mode=template, category=MARKETING -> payableCount = total (MARKETING sempre cobra, janela não importa)', () => {
    const result = computeMetaCostEstimate({
      mode: 'template', category: 'MARKETING', recipientCount: 10, outsideWindowCount: 3, priceUsd: 0.05,
    })
    expect(result).toEqual({ payableCount: 10, freeCount: 0, costUsd: 0.5, overFreeQuotaCount: 0 })
  })

  it('mode=template, category=UTILITY -> payableCount = só quem está FORA da janela (dentro é grátis via CSW)', () => {
    const result = computeMetaCostEstimate({
      mode: 'template', category: 'UTILITY', recipientCount: 10, outsideWindowCount: 4, priceUsd: 0.02,
    })
    expect(result).toEqual({ payableCount: 4, freeCount: 6, costUsd: 0.08, overFreeQuotaCount: 0 })
  })

  it('mode=template, category=AUTHENTICATION -> mesmo comportamento de UTILITY (só cobra fora da janela)', () => {
    const result = computeMetaCostEstimate({
      mode: 'template', category: 'AUTHENTICATION', recipientCount: 10, outsideWindowCount: 4, priceUsd: 0.02,
    })
    expect(result).toEqual({ payableCount: 4, freeCount: 6, costUsd: 0.08, overFreeQuotaCount: 0 })
  })

  it('mode=combined -> payableCount = quantidade FORA da janela, categoria não muda esse número', () => {
    const resultMarketing = computeMetaCostEstimate({
      mode: 'combined', category: 'MARKETING', recipientCount: 10, outsideWindowCount: 6, priceUsd: 0.05,
    })
    expect(resultMarketing.payableCount).toBe(6)
    expect(resultMarketing.freeCount).toBe(4)
    expect(resultMarketing.costUsd).toBeCloseTo(0.3)

    const resultUtility = computeMetaCostEstimate({
      mode: 'combined', category: 'UTILITY', recipientCount: 10, outsideWindowCount: 6, priceUsd: 0.05,
    })
    expect(resultUtility.payableCount).toBe(6)
    expect(resultUtility.freeCount).toBe(4)
    expect(resultUtility.costUsd).toBeCloseTo(0.3)
  })

  it('priceUsd=null -> ainda calcula as contagens, mas costUsd vem null', () => {
    const result = computeMetaCostEstimate({
      mode: 'template', category: 'MARKETING', recipientCount: 10, outsideWindowCount: 4, priceUsd: null,
    })
    expect(result).toEqual({ payableCount: 10, freeCount: 0, costUsd: null, overFreeQuotaCount: 0 })
  })

  it('recipientCount=0 -> todos os campos zerados, sem dividir por zero nem erro', () => {
    const result = computeMetaCostEstimate({
      mode: 'template', category: 'MARKETING', recipientCount: 0, outsideWindowCount: 0, priceUsd: 0.05,
    })
    expect(result).toEqual({ payableCount: 0, freeCount: 0, costUsd: 0, overFreeQuotaCount: 0 })
  })

  it('modo free COM cota estourada conta excedente como pagável (overFreeQuotaCount)', () => {
    const result = computeMetaCostEstimate({
      mode: 'free', category: 'UTILITY', recipientCount: 50, outsideWindowCount: 0,
      priceUsd: null, freeQuotaRemaining: 10, servicePriceUsd: 0.008,
    })
    expect(result.payableCount).toBe(0)
    expect(result.overFreeQuotaCount).toBe(40)
    expect(result.costUsd).toBeCloseTo(40 * 0.008)
    expect(result.freeCount).toBe(10)
  })

  it('modo free SEM freeQuotaRemaining informado preserva comportamento antigo (tudo grátis)', () => {
    const result = computeMetaCostEstimate({
      mode: 'free', category: 'UTILITY', recipientCount: 50, outsideWindowCount: 0, priceUsd: null,
    })
    expect(result.overFreeQuotaCount).toBe(0)
    expect(result.costUsd).toBeNull()
    expect(result.freeCount).toBe(50)
  })

  it('modo combined: parte livre respeita cota, parte template continua com regra de categoria', () => {
    const result = computeMetaCostEstimate({
      mode: 'combined', category: 'UTILITY', recipientCount: 30, outsideWindowCount: 10,
      priceUsd: 0.008, freeQuotaRemaining: 5, servicePriceUsd: 0.008,
    })
    expect(result.payableCount).toBe(10)
    expect(result.overFreeQuotaCount).toBe(15)
    expect(result.freeCount).toBe(5)
    expect(result.costUsd).toBeCloseTo(10 * 0.008 + 15 * 0.008)
  })
})
