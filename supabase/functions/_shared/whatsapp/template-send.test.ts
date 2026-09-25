// supabase/functions/_shared/whatsapp/template-send.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { parseTemplateComponents } from './template-parse.ts'
import { buildTemplateSendComponents } from './template-send.ts'
import type { TemplateBindings } from './template-bindings.ts'

const RICO = parseTemplateComponents([
  { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } },
  { type: 'BODY', text: 'Ola {{1}}, aqui e a DizPara.' },
  { type: 'BUTTONS', buttons: [
    { type: 'QUICK_REPLY', text: 'Interesse' },
    { type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}' },
    { type: 'COPY_CODE', text: 'Copiar', example: ['X'] },
  ] },
])

Deno.test('buildTemplateSendComponents - monta header (media id), body resolvido e 3 componentes de botao', () => {
  const bindings: TemplateBindings = {
    v: 1,
    body: { '1': { src: 'lead', field: 'nome' } },
    header: {},
    buttons: {
      '0': { type: 'QUICK_REPLY', intent: 'interessado' },
      '1': { type: 'URL', suffix: { src: 'fixed', value: 'promo' } },
      '2': { type: 'COPY_CODE', coupon: { src: 'fixed', value: 'BLACK20' } },
    },
  }
  const result = buildTemplateSendComponents(RICO, bindings, { name: 'Maria' }, { header: { id: 'media123' } })
  assertEquals(result.components[0], { type: 'header', parameters: [{ type: 'image', image: { id: 'media123' } }] })
  assertEquals(result.components[1].type, 'body')
  assertEquals(result.renderedText, 'Ola Maria, aqui e a DizPara.')
  assertEquals(result.components[2], { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'dzp1.0.interessado' }] })
  assertEquals(result.components[3], { type: 'button', sub_type: 'url', index: '1', parameters: [{ type: 'text', text: 'promo' }] })
  assertEquals(result.components[4], { type: 'button', sub_type: 'copy_code', index: '2', parameters: [{ type: 'coupon_code', coupon_code: 'BLACK20' }] })
})

Deno.test('buildTemplateSendComponents - header de midia sem id usa link', () => {
  const result = buildTemplateSendComponents(RICO, { v: 1, body: { '1': { src: 'fixed', value: 'x' } } }, { name: 'x' }, { header: { link: 'https://dizpara.com/img.jpg' } })
  assertEquals(result.components[0], { type: 'header', parameters: [{ type: 'image', image: { link: 'https://dizpara.com/img.jpg' } }] })
})

Deno.test('buildTemplateSendComponents - QUICK_REPLY sem intent usa "-" no payload', () => {
  const result = buildTemplateSendComponents(RICO, { v: 1, body: { '1': { src: 'fixed', value: 'x' } } }, { name: 'x' }, {})
  const qr = result.components.find(c => c.sub_type === 'quick_reply')!
  assertEquals(qr.parameters![0], { type: 'payload', payload: 'dzp1.0.-' })
})

Deno.test('buildTemplateSendComponents - variavel sem binding usa espaco (nunca manda vazio pra Meta)', () => {
  const result = buildTemplateSendComponents(RICO, { v: 1 }, { name: 'x' }, {})
  assertEquals(result.renderedText, 'Ola  , aqui e a DizPara.')
})

Deno.test('buildTemplateSendComponents - template so-texto (sem header/botao) gera so o componente body', () => {
  const simple = parseTemplateComponents([{ type: 'BODY', text: 'Ola {{1}}' }])
  const result = buildTemplateSendComponents(simple, { v: 1, body: { '1': { src: 'lead', field: 'nome' } } }, { name: 'Maria' }, {})
  assertEquals(result.components.length, 1)
  assertEquals(result.components[0].type, 'body')
})
