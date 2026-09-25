// supabase/functions/_shared/whatsapp/template-summary.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { parseTemplateComponents } from './template-parse.ts'
import { summarizeTemplate } from './template-summary.ts'
import { translateRejectionReason } from './template-rejection.ts'

Deno.test('summarizeTemplate - template rico (fixture real) reporta header de mídia, footer e 4 botões', () => {
  const tpl = parseTemplateComponents([
    { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } },
    { type: 'BODY', text: 'corpo' },
    { type: 'FOOTER', text: 'rodapé' },
    { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'a' }, { type: 'QUICK_REPLY', text: 'b' }, { type: 'URL', text: 'c', url: 'https://x.com' }, { type: 'COPY_CODE', text: 'd', example: ['X'] }] },
  ])
  assertEquals(summarizeTemplate(tpl), { hasMediaHeader: true, hasTextHeader: false, hasFooter: true, buttonCount: 4, isCarousel: false, cardCount: 0 })
})

Deno.test('summarizeTemplate - template simples (só corpo) não reporta nenhum extra', () => {
  const tpl = parseTemplateComponents([{ type: 'BODY', text: 'corpo simples' }])
  assertEquals(summarizeTemplate(tpl), { hasMediaHeader: false, hasTextHeader: false, hasFooter: false, buttonCount: 0, isCarousel: false, cardCount: 0 })
})

Deno.test('summarizeTemplate - carrossel soma botões de todos os cards', () => {
  const tpl = parseTemplateComponents([
    { type: 'BODY', text: 'corpo' },
    { type: 'CAROUSEL', cards: [
      { components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } }, { type: 'BODY', text: 'a' }, { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'q1' }] }] },
      { components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['y'] } }, { type: 'BODY', text: 'b' }, { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'q2' }, { type: 'URL', text: 'v', url: 'https://x.com' }] }] },
    ] },
  ])
  const s = summarizeTemplate(tpl)
  assertEquals(s.isCarousel, true)
  assertEquals(s.cardCount, 2)
  assertEquals(s.buttonCount, 3)
})

Deno.test('translateRejectionReason - mapeia os 6 motivos reais do enum oficial', () => {
  assertEquals(translateRejectionReason('ABUSIVE_CONTENT').label, 'Conteúdo abusivo')
  assertEquals(translateRejectionReason('INVALID_FORMAT').label, 'Formato inválido')
  assertEquals(translateRejectionReason('PROMOTIONAL').label, 'Conteúdo promocional em categoria errada')
  assertEquals(translateRejectionReason('TAG_CONTENT_MISMATCH').label, 'Categoria não bate com o conteúdo')
  assertEquals(translateRejectionReason('SCAM').label, 'Suspeita de golpe')
  assertEquals(translateRejectionReason('INCORRECT_CATEGORY').label, 'Categoria incorreta')
})

Deno.test('translateRejectionReason - null e motivo desconhecido têm fallback', () => {
  assertEquals(translateRejectionReason(null).label, 'Motivo não informado')
  assertEquals(translateRejectionReason('ALGO_NOVO_DA_META').label, 'ALGO_NOVO_DA_META')
})
