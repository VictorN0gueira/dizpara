import { describe, it, expect } from 'vitest'
import { diffPlanFeatures, canUseAiQualify, canUseOfficialWhatsApp, PLAN_FEATURE_MATRIX } from '../planFeatures'
import { SITE_ENRICH_LIMITS, siteEnrichMatrixLabel } from '../siteEnrichment'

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

  it('detecta TODAS as diferenças ao pular vários tiers (business -> basico = 25 linhas mudam)', () => {
    // 25, não mais 24: conexões MCP (2026-10-21, Plano 3/N/Fase 6, migration 613) entrou na
    // matriz ('—'/1/3/10), que diverge entre business e basico. Antes: 24, não mais 23: o enriquecimento de leads pelo site (2026-10-08, migration 605)
    // entrou na matriz com cota por plano (400/900/2.600/30.000), que diverge
    // entre business e basico. Antes: 23, não mais 21: a API pública (2026-10-02) adicionou 2 linhas de limite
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
    expect(diffs).toHaveLength(25)
  })

  it('enriquecimento pelo site: linha na matriz com a cota real de cada plano (alimenta Landing, Billing e os diffs de upgrade/downgrade)', () => {
    const row = PLAN_FEATURE_MATRIX.find(r => r.label.startsWith('Enriquecimento de leads pelo site'))
    expect(row).toBeDefined()
    expect(row!.basico).toBe(SITE_ENRICH_LIMITS.basico.toLocaleString('pt-BR'))
    expect(row!.inicial).toBe(SITE_ENRICH_LIMITS.inicial.toLocaleString('pt-BR'))
    expect(row!.pro).toBe(SITE_ENRICH_LIMITS.pro.toLocaleString('pt-BR'))
    expect(row!.business).toBe(SITE_ENRICH_LIMITS.business.toLocaleString('pt-BR'))
  })

  it('enriquecimento pelo site: a linha vem logo depois da capacidade da base de leads', () => {
    const labels = PLAN_FEATURE_MATRIX.map(r => r.label)
    const base = labels.indexOf('Base de leads (capacidade total)')
    expect(labels[base + 1].startsWith('Enriquecimento de leads pelo site')).toBe(true)
  })

  it('o rótulo anuncia a data de abertura antes da vigência e a omite depois', () => {
    const before = Date.parse('2026-11-11T23:59:59-03:00')
    const at = Date.parse('2026-11-12T00:00:00-03:00')
    expect(siteEnrichMatrixLabel(before)).toBe('Enriquecimento de leads pelo site (leituras/mês, a partir de 12/11/2026)')
    expect(siteEnrichMatrixLabel(at)).toBe('Enriquecimento de leads pelo site (leituras/mês)')
  })

  it('upgrade e downgrade mostram a mudança de cota (inicial <-> pro)', () => {
    const find = (from: 'inicial' | 'pro', to: 'inicial' | 'pro') =>
      diffPlanFeatures(from, to).find(d => d.label.startsWith('Enriquecimento de leads pelo site'))
    expect(find('inicial', 'pro')).toMatchObject({ from: '900', to: '2.600' })
    expect(find('pro', 'inicial')).toMatchObject({ from: '2.600', to: '900' })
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
