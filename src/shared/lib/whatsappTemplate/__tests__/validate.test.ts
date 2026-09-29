import { describe, it, expect } from 'vitest'
import { parseTemplateComponents } from '../parse'
import { validateTemplateForSubmit, validateCategoryLockedOnApproved } from '../validate'

// Mesma tabela de casos de supabase/functions/_shared/whatsapp/template-validate.test.ts
// (Deno) -- é isso que prova que o espelho não derivou.

const VALID_RICO = parseTemplateComponents([
  { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } },
  { type: 'BODY', text: 'Ola {{1}}, este e um teste de template rico do DizPara.' },
  { type: 'FOOTER', text: 'DizPara' },
  { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Interesse' }, { type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}' }] },
])

describe('validateTemplateForSubmit', () => {
  it('template válido não gera issues', () => {
    expect(validateTemplateForSubmit(VALID_RICO, { category: 'MARKETING' })).toEqual([])
  })

  it('variável no INÍCIO do corpo é rejeitada (achado ao vivo Bloco 0)', () => {
    const tpl = parseTemplateComponents([{ type: 'BODY', text: '{{1}}, veja essa oferta.' }])
    const issues = validateTemplateForSubmit(tpl, { category: 'MARKETING' })
    expect(issues.some(i => i.path === 'body' && i.message.includes('primeiro'))).toBe(true)
  })

  it('variável no FIM seguida só de pontuação é rejeitada (fixture exata do erro real)', () => {
    const tpl = parseTemplateComponents([{ type: 'BODY', text: 'Confira as ofertas da semana, {{1}}!' }])
    const issues = validateTemplateForSubmit(tpl, { category: 'MARKETING' })
    expect(issues.some(i => i.path === 'body')).toBe(true)
  })

  it('variável no fim com texto real depois passa', () => {
    const tpl = parseTemplateComponents([{ type: 'BODY', text: 'Confira as ofertas da semana, {{1}}! Aproveite enquanto durar.' }])
    expect(validateTemplateForSubmit(tpl, { category: 'MARKETING' })).toEqual([])
  })

  it('corpo vazio é rejeitado', () => {
    const tpl = parseTemplateComponents([{ type: 'BODY', text: '' }])
    expect(validateTemplateForSubmit(tpl, { category: 'MARKETING' }).some(i => i.path === 'body')).toBe(true)
  })

  it('mais de 2 botões URL é rejeitado', () => {
    const tpl = parseTemplateComponents([
      { type: 'BODY', text: 'corpo valido aqui' },
      { type: 'BUTTONS', buttons: [
        { type: 'URL', text: 'a', url: 'https://a.com' },
        { type: 'URL', text: 'b', url: 'https://b.com' },
        { type: 'URL', text: 'c', url: 'https://c.com' },
      ] },
    ])
    expect(validateTemplateForSubmit(tpl, { category: 'MARKETING' }).some(i => i.message.includes('botões de link'))).toBe(true)
  })

  it('carrossel fora de MARKETING é rejeitado', () => {
    const tpl = parseTemplateComponents([
      { type: 'BODY', text: 'corpo valido aqui' },
      { type: 'CAROUSEL', cards: [
        { components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } }, { type: 'BODY', text: 'a' }] },
        { components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['y'] } }, { type: 'BODY', text: 'b' }] },
      ] },
    ])
    expect(validateTemplateForSubmit(tpl, { category: 'UTILITY' }).some(i => i.path === 'carousel')).toBe(true)
  })

  it('carrossel com 1 card só é rejeitado (mínimo 2)', () => {
    const tpl = parseTemplateComponents([
      { type: 'BODY', text: 'corpo valido aqui' },
      { type: 'CAROUSEL', cards: [{ components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } }, { type: 'BODY', text: 'a' }] }] },
    ])
    expect(validateTemplateForSubmit(tpl, { category: 'MARKETING' }).some(i => i.path === 'carousel.cards')).toBe(true)
  })

  it('card de carrossel sem header é rejeitado', () => {
    const tpl = parseTemplateComponents([
      { type: 'BODY', text: 'corpo valido aqui' },
      { type: 'CAROUSEL', cards: [
        { components: [{ type: 'BODY', text: 'sem header' }] },
        { components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['y'] } }, { type: 'BODY', text: 'b' }] },
      ] },
    ])
    expect(validateTemplateForSubmit(tpl, { category: 'MARKETING' }).some(i => i.path === 'carousel.cards[0].header')).toBe(true)
  })

  it('carrossel com tipos de botao diferentes entre cards e rejeitado', () => {
    const tpl = parseTemplateComponents([
      { type: 'BODY', text: 'corpo valido aqui' },
      { type: 'CAROUSEL', cards: [
        { components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } }, { type: 'BODY', text: 'a' },
          { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero' }] },
        ] },
        { components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['y'] } }, { type: 'BODY', text: 'b' },
          { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Ver', url: 'https://x.com' }] },
        ] },
      ] },
    ])
    const issues = validateTemplateForSubmit(tpl, { category: 'MARKETING' })
    expect(issues.some(i => i.path === 'carousel.cards' && i.message.includes('mesmos tipos de botão'))).toBe(true)
  })

  it('carrossel com mesmos tipos de botao em todos os cards nao gera issue de consistencia', () => {
    const tpl = parseTemplateComponents([
      { type: 'BODY', text: 'corpo valido aqui' },
      { type: 'CAROUSEL', cards: [
        { components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } }, { type: 'BODY', text: 'a' },
          { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero 1' }, { type: 'URL', text: 'Ver', url: 'https://a.com' }] },
        ] },
        { components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['y'] } }, { type: 'BODY', text: 'b' },
          { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero 2' }, { type: 'URL', text: 'Ver', url: 'https://b.com' }] },
        ] },
      ] },
    ])
    expect(validateTemplateForSubmit(tpl, { category: 'MARKETING' })).toEqual([])
  })

  it('carrossel com PHONE_NUMBER em card e permitido pela Meta', () => {
    const tpl = parseTemplateComponents([
      { type: 'BODY', text: 'corpo valido aqui' },
      { type: 'CAROUSEL', cards: [
        { components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } }, { type: 'BODY', text: 'a' },
          { type: 'BUTTONS', buttons: [{ type: 'PHONE_NUMBER', text: 'Ligar', phoneNumber: '+5581999999999' }] },
        ] },
        { components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['y'] } }, { type: 'BODY', text: 'b' },
          { type: 'BUTTONS', buttons: [{ type: 'PHONE_NUMBER', text: 'Ligar', phoneNumber: '+5581999999999' }] },
        ] },
      ] },
    ])
    expect(validateTemplateForSubmit(tpl, { category: 'MARKETING' })).toEqual([])
  })

  it('carrossel com COPY_CODE em card e rejeitado (tipo nao suportado pela Meta em cards)', () => {
    const tpl = parseTemplateComponents([
      { type: 'BODY', text: 'corpo valido aqui' },
      { type: 'CAROUSEL', cards: [
        { components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } }, { type: 'BODY', text: 'a' },
          { type: 'BUTTONS', buttons: [{ type: 'COPY_CODE', text: 'Copiar', example: ['X'] }] },
        ] },
        { components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['y'] } }, { type: 'BODY', text: 'b' },
          { type: 'BUTTONS', buttons: [{ type: 'COPY_CODE', text: 'Copiar', example: ['Y'] }] },
        ] },
      ] },
    ])
    const issues = validateTemplateForSubmit(tpl, { category: 'MARKETING' })
    expect(issues.some(i => i.message.includes('Copiar código') || i.message.includes('COPY_CODE'))).toBe(true)
  })
})

describe('validateCategoryLockedOnApproved', () => {
  it('bloqueia mudança de categoria em template aprovado', () => {
    expect(validateCategoryLockedOnApproved('MARKETING', 'UTILITY', 'approved').length).toBe(1)
  })

  it('permite mudança de categoria em rascunho', () => {
    expect(validateCategoryLockedOnApproved('MARKETING', 'UTILITY', 'draft').length).toBe(0)
  })

  it('mesma categoria nunca é issue, mesmo aprovado', () => {
    expect(validateCategoryLockedOnApproved('MARKETING', 'MARKETING', 'approved').length).toBe(0)
  })
})
