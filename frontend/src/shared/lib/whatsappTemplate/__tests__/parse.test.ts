import { describe, it, expect } from 'vitest'
import { parseTemplateComponents } from '../parse'

// Mesma tabela de casos de supabase/functions/_shared/whatsapp/template-parse.test.ts
// (Deno) -- é isso que prova que o espelho não derivou.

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

describe('parseTemplateComponents', () => {
  it('fixture real dzp_spike_rico_img: header IMAGE + body + footer + 4 botões', () => {
    const p = parseTemplateComponents(RICO_IMG_COMPONENTS)
    expect(p.header).toEqual({ format: 'IMAGE', exampleHandle: 'https://scontent.whatsapp.net/v/spike1.png' })
    expect(p.body).toBe('Ola {{1}}, este e um teste de template rico do DizPara.')
    expect(p.bodyExample).toEqual(['Maria'])
    expect(p.footer).toBe('DizPara - teste interno')
    expect(p.buttons.length).toBe(4)
    expect(p.buttons[0]).toEqual({ kind: 'QUICK_REPLY', text: 'Tenho interesse' })
    expect(p.buttons[2]).toEqual({ kind: 'URL', text: 'Ver oferta', url: 'https://dizpara.com/{{1}}', hasVariable: true })
    expect(p.buttons[3]).toEqual({ kind: 'COPY_CODE', text: 'Copiar código da oferta', example: ['BLACK20'] })
    expect(p.isCarousel).toBe(false)
    expect(p.unknownComponents).toEqual([])
  })

  it('COPY_CODE.example como string simples (não array) também é aceito', () => {
    const p = parseTemplateComponents([
      { type: 'BODY', text: 'Oi' },
      { type: 'BUTTONS', buttons: [{ type: 'COPY_CODE', text: 'Copiar', example: 'BLACK20' }] },
    ])
    expect(p.buttons[0]).toEqual({ kind: 'COPY_CODE', text: 'Copiar', example: ['BLACK20'] })
  })

  it('fixture real dzp_spike_carrossel: body fora + 2 cards com header/body/botões próprios', () => {
    const p = parseTemplateComponents(CARROSSEL_COMPONENTS)
    expect(p.isCarousel).toBe(true)
    expect(p.body).toBe('Confira as ofertas da semana, {{1}}! Aproveite enquanto durar.')
    expect(p.cards.length).toBe(2)
    expect(p.cards[0].header).toEqual({ format: 'IMAGE', exampleHandle: 'https://scontent.whatsapp.net/v/card1.jpg' })
    expect(p.cards[0].body).toBe('Oferta 1 com desconto especial.')
    expect(p.cards[0].buttons.length).toBe(2)
    expect(p.cards[1].body).toBe('Oferta 2 com desconto especial.')
  })

  it('header TEXT com variável', () => {
    const p = parseTemplateComponents([{ type: 'HEADER', format: 'TEXT', text: 'Olá {{1}}' }, { type: 'BODY', text: 'corpo' }])
    expect(p.header).toEqual({ format: 'TEXT', text: 'Olá {{1}}', hasVariable: true })
  })

  it('NAMED: body_text_named_params vira bodyNamedExample', () => {
    const p = parseTemplateComponents([
      { type: 'BODY', text: 'Ola {{nome}}', example: { body_text_named_params: [{ param_name: 'nome', example: 'João' }] } },
    ])
    expect(p.bodyNamedExample).toEqual({ nome: 'João' })
  })

  it('componente de tipo desconhecido é preservado em unknownComponents, nunca descartado silenciosamente sem rastro', () => {
    const p = parseTemplateComponents([
      { type: 'BODY', text: 'corpo' },
      { type: 'LIMITED_TIME_OFFER', limited_time_offer: { text: 'Oferta!' } },
    ])
    expect(p.unknownComponents.length).toBe(1)
    expect(p.unknownComponents[0].type).toBe('LIMITED_TIME_OFFER')
  })

  it('array vazio ou não-array nunca lança, devolve template vazio', () => {
    expect(parseTemplateComponents([]).body).toBe('')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(parseTemplateComponents(null as any).body).toBe('')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(parseTemplateComponents('not an array' as any).body).toBe('')
  })

  it('BUTTONS com botão de tipo desconhecido no meio: os outros continuam sendo parseados', () => {
    const p = parseTemplateComponents([
      { type: 'BODY', text: 'corpo' },
      { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'ok' }, { type: 'FLOW', text: 'abrir fluxo' }] },
    ])
    expect(p.buttons.length).toBe(1)
    expect(p.buttons[0].kind).toBe('QUICK_REPLY')
  })
})
