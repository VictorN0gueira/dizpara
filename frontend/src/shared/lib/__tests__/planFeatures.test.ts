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

  it('detecta TODAS as diferenças ao pular vários tiers (business -> basico = 23 linhas mudam)', () => {
    // 23, não mais 21: a API pública (2026-10-02) adicionou 2 linhas de limite
    // ("Tokens de API" 1/2/5/20 e "Webhooks de saída" 1/3/10/25), ambas
    // divergem entre business e basico. Antes: 21, não mais 22: migration 535 (2026-09-30, pedido do usuário: remover
    // restrição de tipo nativa/oficial em conexões WhatsApp) removeu a linha
    // "Conexões WhatsApp Oficial (Meta)" da matriz (sub-limite deixou de
    // existir). Antes disso eram 22, não mais 19: Fase 2 Bloco 1 (Task 2)
    // liberou "WhatsApp API Oficial (Meta Cloud API)" pro Starter e
    // adicionou 3 linhas novas de limite (Templates, Conexões WhatsApp
    // Oficial, Automações WhatsApp Oficial) -- todas divergem entre business
    // (valor real) e basico ('—'). Antes disso já eram 19, não mais 18:
    // Bloco E (Task 4) tinha adicionado a linha "WhatsApp API Oficial (Meta
    // Cloud API)" à matriz, que também divergia entre business (true) e
    // basico (false).
    const diffs = diffPlanFeatures('business', 'basico')
    expect(diffs).toHaveLength(23)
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
  it('retorna false só para básico', () => {
    expect(canUseOfficialWhatsApp('basico')).toBe(false)
  })

  it('retorna true para inicial, pro e business', () => {
    // Fase 2 Bloco 1 (Task 2, 2026-09-21) liberou o Starter no canal
    // oficial -- agora só bloqueia Básico, igual ao padrão de
    // canUseAiQualify (antes bloqueava Básico E Inicial).
    expect(canUseOfficialWhatsApp('inicial')).toBe(true)
    expect(canUseOfficialWhatsApp('pro')).toBe(true)
    expect(canUseOfficialWhatsApp('business')).toBe(true)
  })
})
