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

Deno.test('validateCategoryLockedOnApproved - bloqueia mudança de categoria em template aprovado', () => {
  assertEquals(validateCategoryLockedOnApproved('MARKETING', 'UTILITY', 'approved').length, 1)
})

Deno.test('validateCategoryLockedOnApproved - permite mudança de categoria em rascunho', () => {
  assertEquals(validateCategoryLockedOnApproved('MARKETING', 'UTILITY', 'draft').length, 0)
})

Deno.test('validateCategoryLockedOnApproved - mesma categoria nunca é issue, mesmo aprovado', () => {
  assertEquals(validateCategoryLockedOnApproved('MARKETING', 'MARKETING', 'approved').length, 0)
})
