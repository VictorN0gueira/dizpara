// supabase/functions/_shared/whatsapp/template-validate.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { parseTemplateComponents } from './template-parse.ts'
import { validateTemplateForSubmit, validateCategoryLockedOnApproved } from './template-validate.ts'

const VALID_RICO = parseTemplateComponents([
  { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } },
  { type: 'BODY', text: 'Ola {{1}}, este e um teste de template rico do DizPara.' },
  { type: 'FOOTER', text: 'DizPara' },
  { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Interesse' }, { type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}' }] },
])

Deno.test('validateTemplateForSubmit - template válido não gera issues', () => {
  assertEquals(validateTemplateForSubmit(VALID_RICO, { category: 'MARKETING' }), [])
})

Deno.test('validateTemplateForSubmit - variável no INÍCIO do corpo é rejeitada (achado ao vivo Bloco 0)', () => {
  const tpl = parseTemplateComponents([{ type: 'BODY', text: '{{1}}, veja essa oferta.' }])
  const issues = validateTemplateForSubmit(tpl, { category: 'MARKETING' })
  assertEquals(issues.some(i => i.path === 'body' && i.message.includes('primeiro')), true)
})

Deno.test('validateTemplateForSubmit - variável no FIM seguida só de pontuação é rejeitada (fixture exata do erro real)', () => {
  const tpl = parseTemplateComponents([{ type: 'BODY', text: 'Confira as ofertas da semana, {{1}}!' }])
  const issues = validateTemplateForSubmit(tpl, { category: 'MARKETING' })
  assertEquals(issues.some(i => i.path === 'body'), true)
})

Deno.test('validateTemplateForSubmit - variável no fim com texto real depois passa', () => {
  const tpl = parseTemplateComponents([{ type: 'BODY', text: 'Confira as ofertas da semana, {{1}}! Aproveite enquanto durar.' }])
  assertEquals(validateTemplateForSubmit(tpl, { category: 'MARKETING' }), [])
})

Deno.test('validateTemplateForSubmit - corpo vazio é rejeitado', () => {
  const tpl = parseTemplateComponents([{ type: 'BODY', text: '' }])
  assertEquals(validateTemplateForSubmit(tpl, { category: 'MARKETING' }).some(i => i.path === 'body'), true)
})

Deno.test('validateTemplateForSubmit - mais de 2 botões URL é rejeitado', () => {
  const tpl = parseTemplateComponents([
    { type: 'BODY', text: 'corpo valido aqui' },
    { type: 'BUTTONS', buttons: [
      { type: 'URL', text: 'a', url: 'https://a.com' },
      { type: 'URL', text: 'b', url: 'https://b.com' },
      { type: 'URL', text: 'c', url: 'https://c.com' },
    ] },
  ])
  assertEquals(validateTemplateForSubmit(tpl, { category: 'MARKETING' }).some(i => i.message.includes('botões de link')), true)
})

Deno.test('validateTemplateForSubmit - carrossel fora de MARKETING é rejeitado', () => {
  const tpl = parseTemplateComponents([
    { type: 'BODY', text: 'corpo valido aqui' },
    { type: 'CAROUSEL', cards: [
      { components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } }, { type: 'BODY', text: 'a' }] },
      { components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['y'] } }, { type: 'BODY', text: 'b' }] },
    ] },
  ])
  assertEquals(validateTemplateForSubmit(tpl, { category: 'UTILITY' }).some(i => i.path === 'carousel'), true)
})

Deno.test('validateTemplateForSubmit - carrossel com 1 card só é rejeitado (mínimo 2)', () => {
  const tpl = parseTemplateComponents([
    { type: 'BODY', text: 'corpo valido aqui' },
    { type: 'CAROUSEL', cards: [{ components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } }, { type: 'BODY', text: 'a' }] }] },
  ])
  assertEquals(validateTemplateForSubmit(tpl, { category: 'MARKETING' }).some(i => i.path === 'carousel.cards'), true)
})

Deno.test('validateTemplateForSubmit - card de carrossel sem header é rejeitado', () => {
  const tpl = parseTemplateComponents([
    { type: 'BODY', text: 'corpo valido aqui' },
    { type: 'CAROUSEL', cards: [
      { components: [{ type: 'BODY', text: 'sem header' }] },
      { components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['y'] } }, { type: 'BODY', text: 'b' }] },
    ] },
  ])
  assertEquals(validateTemplateForSubmit(tpl, { category: 'MARKETING' }).some(i => i.path === 'carousel.cards[0].header'), true)
})

Deno.test('validateTemplateForSubmit - carrossel com tipos de botao diferentes entre cards e rejeitado', () => {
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
  assertEquals(issues.some(i => i.path === 'carousel.cards' && i.message.includes('mesmos tipos de botão')), true)
})

Deno.test('validateTemplateForSubmit - carrossel com mesmos tipos de botao em todos os cards nao gera issue de consistencia', () => {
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
  assertEquals(validateTemplateForSubmit(tpl, { category: 'MARKETING' }), [])
})

Deno.test('validateTemplateForSubmit - carrossel com PHONE_NUMBER em card e permitido pela Meta', () => {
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
  assertEquals(validateTemplateForSubmit(tpl, { category: 'MARKETING' }), [])
})

Deno.test('validateTemplateForSubmit - carrossel com COPY_CODE em card e rejeitado (tipo nao suportado pela Meta em cards)', () => {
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
  assertEquals(issues.some(i => i.message.includes('Copiar código') || i.message.includes('COPY_CODE')), true)
})

Deno.test('validateCategoryLockedOnApproved - bloqueia mudança de categoria em template aprovado', () => {
  assertEquals(validateCategoryLockedOnApproved('MARKETING', 'UTILITY', 'approved').length, 1)
})

Deno.test('validateCategoryLockedOnApproved - permite mudança de categoria em rascunho', () => {
  assertEquals(validateCategoryLockedOnApproved('MARKETING', 'UTILITY', 'draft').length, 0)
})

Deno.test('validateCategoryLockedOnApproved - mesma categoria nunca é issue, mesmo aprovado', () => {
  assertEquals(validateCategoryLockedOnApproved('MARKETING', 'MARKETING', 'approved').length, 0)
})
