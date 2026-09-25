// supabase/functions/_shared/whatsapp/template-parse.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { parseTemplateComponents } from './template-parse.ts'

// Fixture real: resposta da Meta pro template dzp_spike_rico_img, aprovado
// ao vivo no Bloco 0 (2026-09-25) -- colada exatamente como veio no GET
// (só a URL do header_handle foi encurtada, é opaca pro parser).
const RICO_IMG_COMPONENTS = [
  { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['https://scontent.whatsapp.net/v/spike1.png'] } },
  { type: 'BODY', text: 'Ola {{1}}, este e um teste de template rico do DizPara.', example: { body_text: [['Maria']] } },
  { type: 'FOOTER', text: 'DizPara - teste interno' },
  {
    type: 'BUTTONS',
    buttons: [
      { type: 'QUICK_REPLY', text: 'Tenho interesse' },
      { type: 'QUICK_REPLY', text: 'Parar' },
      { type: 'URL', text: 'Ver oferta', url: 'https://dizpara.com/{{1}}', example: ['promo'] },
      { type: 'COPY_CODE', text: 'Copiar código da oferta', example: ['BLACK20'] },
    ],
  },
]

// Fixture real: dzp_spike_carrossel, aprovado no mesmo teste.
const CARROSSEL_COMPONENTS = [
  { type: 'BODY', text: 'Confira as ofertas da semana, {{1}}! Aproveite enquanto durar.', example: { body_text: [['Maria']] } },
  {
    type: 'CAROUSEL',
    cards: [
      {
        components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['https://scontent.whatsapp.net/v/card1.jpg'] } },
          { type: 'BODY', text: 'Oferta 1 com desconto especial.' },
          { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero esta' }, { type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}', example: ['oferta1'] }] },
        ],
      },
      {
        components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['https://scontent.whatsapp.net/v/card2.jpg'] } },
          { type: 'BODY', text: 'Oferta 2 com desconto especial.' },
          { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero esta' }, { type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}', example: ['oferta2'] }] },
        ],
      },
    ],
  },
]

Deno.test('parseTemplateComponents - fixture real dzp_spike_rico_img: header IMAGE + body + footer + 4 botões', () => {
  const p = parseTemplateComponents(RICO_IMG_COMPONENTS)
  assertEquals(p.header, { format: 'IMAGE', exampleHandle: 'https://scontent.whatsapp.net/v/spike1.png' })
  assertEquals(p.body, 'Ola {{1}}, este e um teste de template rico do DizPara.')
  assertEquals(p.bodyExample, ['Maria'])
  assertEquals(p.footer, 'DizPara - teste interno')
  assertEquals(p.buttons.length, 4)
  assertEquals(p.buttons[0], { kind: 'QUICK_REPLY', text: 'Tenho interesse' })
  assertEquals(p.buttons[2], { kind: 'URL', text: 'Ver oferta', url: 'https://dizpara.com/{{1}}', hasVariable: true })
  assertEquals(p.buttons[3], { kind: 'COPY_CODE', text: 'Copiar código da oferta', example: ['BLACK20'] })
  assertEquals(p.isCarousel, false)
  assertEquals(p.unknownComponents, [])
})

Deno.test('parseTemplateComponents - COPY_CODE.example como string simples (não array) também é aceito', () => {
  const p = parseTemplateComponents([
    { type: 'BODY', text: 'Oi' },
    { type: 'BUTTONS', buttons: [{ type: 'COPY_CODE', text: 'Copiar', example: 'BLACK20' }] },
  ])
  assertEquals(p.buttons[0], { kind: 'COPY_CODE', text: 'Copiar', example: ['BLACK20'] })
})

Deno.test('parseTemplateComponents - fixture real dzp_spike_carrossel: body fora + 2 cards com header/body/botões próprios', () => {
  const p = parseTemplateComponents(CARROSSEL_COMPONENTS)
  assertEquals(p.isCarousel, true)
  assertEquals(p.body, 'Confira as ofertas da semana, {{1}}! Aproveite enquanto durar.')
  assertEquals(p.cards.length, 2)
  assertEquals(p.cards[0].header, { format: 'IMAGE', exampleHandle: 'https://scontent.whatsapp.net/v/card1.jpg' })
  assertEquals(p.cards[0].body, 'Oferta 1 com desconto especial.')
  assertEquals(p.cards[0].buttons.length, 2)
  assertEquals(p.cards[1].body, 'Oferta 2 com desconto especial.')
})

Deno.test('parseTemplateComponents - header TEXT com variável', () => {
  const p = parseTemplateComponents([{ type: 'HEADER', format: 'TEXT', text: 'Olá {{1}}' }, { type: 'BODY', text: 'corpo' }])
  assertEquals(p.header, { format: 'TEXT', text: 'Olá {{1}}', hasVariable: true })
})

Deno.test('parseTemplateComponents - NAMED: body_text_named_params vira bodyNamedExample', () => {
  const p = parseTemplateComponents([
    { type: 'BODY', text: 'Ola {{nome}}', example: { body_text_named_params: [{ param_name: 'nome', example: 'João' }] } },
  ])
  assertEquals(p.bodyNamedExample, { nome: 'João' })
})

Deno.test('parseTemplateComponents - componente de tipo desconhecido é preservado em unknownComponents, nunca descartado silenciosamente sem rastro', () => {
  const p = parseTemplateComponents([
    { type: 'BODY', text: 'corpo' },
    { type: 'LIMITED_TIME_OFFER', limited_time_offer: { text: 'Oferta!' } },
  ])
  assertEquals(p.unknownComponents.length, 1)
  assertEquals(p.unknownComponents[0].type, 'LIMITED_TIME_OFFER')
})

Deno.test('parseTemplateComponents - array vazio ou não-array nunca lança, devolve template vazio', () => {
  assertEquals(parseTemplateComponents([]).body, '')
  // deno-lint-ignore no-explicit-any
  assertEquals(parseTemplateComponents(null as any).body, '')
  // deno-lint-ignore no-explicit-any
  assertEquals(parseTemplateComponents('not an array' as any).body, '')
})

Deno.test('parseTemplateComponents - BUTTONS com botão de tipo desconhecido no meio: os outros continuam sendo parseados', () => {
  const p = parseTemplateComponents([
    { type: 'BODY', text: 'corpo' },
    { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'ok' }, { type: 'FLOW', text: 'abrir fluxo' }] },
  ])
  assertEquals(p.buttons.length, 1)
  assertEquals(p.buttons[0].kind, 'QUICK_REPLY')
})
