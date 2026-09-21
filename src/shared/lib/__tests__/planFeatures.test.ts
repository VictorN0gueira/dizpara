import { describe, it, expect } from 'vitest'
import { diffPlanFeatures, canUseAiQualify, canUseOfficialWhatsApp } from '../planFeatures'

describe('diffPlanFeatures', () => {
  it('retorna array vazio quando from e to são o mesmo plano', () => {
    expect(diffPlanFeatures('pro', 'pro')).toEqual([])
  })

  it('detecta diferença textual em par adjacente (inicial -> pro)', () => {
    const diffs = diffPlanFeatures('inicial', 'pro')
    const fluxos = diffs.find(d => d.label === 'Fluxos PLUS (automações visuais)')
    expect(fluxos).toEqual({ label: 'Fluxos PLUS (automações visuais)', from: '5', to: '10' })
  })

  it('detecta diferença booleana (basico -> inicial ganha Smart Lists)', () => {
    const diffs = diffPlanFeatures('basico', 'inicial')
    const smartLists = diffs.find(d => d.label === 'Smart Lists (segmentos)')
    expect(smartLists).toEqual({ label: 'Smart Lists (segmentos)', from: false, to: true })
  })

  it('não inclui linhas idênticas entre os planos (ex: Campanhas de e-mail, sempre Ilimitadas)', () => {
    const diffs = diffPlanFeatures('basico', 'business')
    const emailCampaigns = diffs.find(d => d.label === 'Campanhas de e-mail')
    expect(emailCampaigns).toBeUndefined()
  })

  it('detecta TODAS as diferenças ao pular vários tiers (business -> basico = 19 linhas mudam)', () => {
    // 19, não mais 18: Bloco E (Task 4) adicionou a linha "WhatsApp API
    // Oficial (Meta Cloud API)" à matriz, que também diverge entre
    // business (true) e basico (false).
    const diffs = diffPlanFeatures('business', 'basico')
    expect(diffs).toHaveLength(19)
  })

  it('preserva a ordem original da PLAN_FEATURE_MATRIX (não reordena por relevância)', () => {
    const diffs = diffPlanFeatures('business', 'basico')
    expect(diffs[0].label).toBe('Leads capturados/mês via Google Maps')
  })
})

describe('canUseAiQualify', () => {
  it('retorna false para o plano básico', () => {
    expect(canUseAiQualify('basico')).toBe(false)
  })

  it('retorna true para inicial, pro e business', () => {
    expect(canUseAiQualify('inicial')).toBe(true)
    expect(canUseAiQualify('pro')).toBe(true)
    expect(canUseAiQualify('business')).toBe(true)
  })
})

describe('canUseOfficialWhatsApp', () => {
  it('retorna false para básico e inicial', () => {
    expect(canUseOfficialWhatsApp('basico')).toBe(false)
    expect(canUseOfficialWhatsApp('inicial')).toBe(false)
  })

  it('retorna true só para pro e business', () => {
    expect(canUseOfficialWhatsApp('pro')).toBe(true)
    expect(canUseOfficialWhatsApp('business')).toBe(true)
  })
})
