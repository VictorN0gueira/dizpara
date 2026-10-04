import { describe, it, expect } from 'vitest'
import { parseTemplateComponents } from '../parse'
import { summarizeTemplate } from '../summary'
import { translateRejectionReason } from '../rejection'

// Mesma tabela de casos de supabase/functions/_shared/whatsapp/template-summary.test.ts
// (Deno) -- é isso que prova que o espelho não derivou.

describe('summarizeTemplate', () => {
  it('template rico (fixture real) reporta header de mídia, footer e 4 botões', () => {
    const tpl = parseTemplateComponents([
      { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } },
      { type: 'BODY', text: 'corpo' },
      { type: 'FOOTER', text: 'rodapé' },
      { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'a' }, { type: 'QUICK_REPLY', text: 'b' }, { type: 'URL', text: 'c', url: 'https://x.com' }, { type: 'COPY_CODE', text: 'd', example: ['X'] }] },
    ])
    expect(summarizeTemplate(tpl)).toEqual({ hasMediaHeader: true, hasTextHeader: false, hasFooter: true, buttonCount: 4, isCarousel: false, cardCount: 0 })
  })

  it('template simples (só corpo) não reporta nenhum extra', () => {
    const tpl = parseTemplateComponents([{ type: 'BODY', text: 'corpo simples' }])
    expect(summarizeTemplate(tpl)).toEqual({ hasMediaHeader: false, hasTextHeader: false, hasFooter: false, buttonCount: 0, isCarousel: false, cardCount: 0 })
  })

  it('carrossel soma botões de todos os cards', () => {
    const tpl = parseTemplateComponents([
      { type: 'BODY', text: 'corpo' },
      { type: 'CAROUSEL', cards: [
        { components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } }, { type: 'BODY', text: 'a' }, { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'q1' }] }] },
        { components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['y'] } }, { type: 'BODY', text: 'b' }, { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'q2' }, { type: 'URL', text: 'v', url: 'https://x.com' }] }] },
      ] },
    ])
    const s = summarizeTemplate(tpl)
    expect(s.isCarousel).toBe(true)
    expect(s.cardCount).toBe(2)
    expect(s.buttonCount).toBe(3)
  })
})

describe('translateRejectionReason', () => {
  it('mapeia os 6 motivos reais do enum oficial', () => {
    expect(translateRejectionReason('ABUSIVE_CONTENT').label).toBe('Conteúdo abusivo')
    expect(translateRejectionReason('INVALID_FORMAT').label).toBe('Formato inválido')
    expect(translateRejectionReason('PROMOTIONAL').label).toBe('Conteúdo promocional em categoria errada')
    expect(translateRejectionReason('TAG_CONTENT_MISMATCH').label).toBe('Categoria não bate com o conteúdo')
    expect(translateRejectionReason('SCAM').label).toBe('Suspeita de golpe')
    expect(translateRejectionReason('INCORRECT_CATEGORY').label).toBe('Categoria incorreta')
  })

  it('null e motivo desconhecido têm fallback', () => {
    expect(translateRejectionReason(null).label).toBe('Motivo não informado')
    expect(translateRejectionReason('ALGO_NOVO_DA_META').label).toBe('ALGO_NOVO_DA_META')
  })
})
