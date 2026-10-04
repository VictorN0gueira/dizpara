import { describe, it, expect } from 'vitest'
import { parseTemplateComponents } from '../parse'
import { buildTemplateComponents } from '../build'

// Mesma tabela de casos de supabase/functions/_shared/whatsapp/template-build.test.ts
// (Deno) -- é isso que prova que o espelho não derivou.

const RICO_IMG_COMPONENTS = [
  { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['https://scontent.whatsapp.net/v/spike1.png'] } },
  { type: 'BODY', text: 'Ola {{1}}, este e um teste de template rico do DizPara.', example: { body_text: [['Maria']] } },
  { type: 'FOOTER', text: 'DizPara - teste interno' },
  { type: 'BUTTONS', buttons: [
    { type: 'QUICK_REPLY', text: 'Tenho interesse' },
    { type: 'QUICK_REPLY', text: 'Parar' },
    { type: 'URL', text: 'Ver oferta', url: 'https://dizpara.com/{{1}}', example: ['promo'] },
    { type: 'COPY_CODE', text: 'Copiar código da oferta', example: ['BLACK20'] },
  ] },
]

describe('buildTemplateComponents', () => {
  it('round-trip: parse -> build -> parse de novo dá o MESMO modelo (fixture real rico_img)', () => {
    const parsed1 = parseTemplateComponents(RICO_IMG_COMPONENTS)
    const rebuilt = buildTemplateComponents(parsed1)
    const parsed2 = parseTemplateComponents(rebuilt)
    expect(parsed2).toEqual(parsed1)
  })

  it('ordem sempre HEADER -> BODY -> FOOTER -> BUTTONS', () => {
    const parsed = parseTemplateComponents(RICO_IMG_COMPONENTS)
    const rebuilt = buildTemplateComponents(parsed) as { type: string }[]
    expect(rebuilt.map(c => c.type)).toEqual(['HEADER', 'BODY', 'FOOTER', 'BUTTONS'])
  })

  it('botões QUICK_REPLY sempre ficam contíguos antes de URL/COPY_CODE, mesmo se o editor reordenar', () => {
    const parsed = parseTemplateComponents(RICO_IMG_COMPONENTS)
    // Simula o editor tendo colocado URL antes de um QUICK_REPLY (ordem inválida pra Meta).
    parsed.buttons = [parsed.buttons[2], parsed.buttons[0], parsed.buttons[1], parsed.buttons[3]]
    const rebuilt = buildTemplateComponents(parsed) as { type: string; buttons: { type: string }[] }[]
    const buttonsComp = rebuilt.find(c => c.type === 'BUTTONS')!
    expect(buttonsComp.buttons.map(b => b.type)).toEqual(['QUICK_REPLY', 'QUICK_REPLY', 'URL', 'COPY_CODE'])
  })

  it('round-trip: carrossel (fixture real dzp_spike_carrossel)', () => {
    const CARROSSEL = [
      { type: 'BODY', text: 'Confira as ofertas da semana, {{1}}! Aproveite enquanto durar.', example: { body_text: [['Maria']] } },
      { type: 'CAROUSEL', cards: [
        { components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['https://scontent.whatsapp.net/v/card1.jpg'] } },
          { type: 'BODY', text: 'Oferta 1 com desconto especial.' },
          { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero esta' }, { type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}', example: ['oferta1'] }] },
        ] },
        { components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['https://scontent.whatsapp.net/v/card2.jpg'] } },
          { type: 'BODY', text: 'Oferta 2 com desconto especial.' },
          { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero esta' }, { type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}', example: ['oferta2'] }] },
        ] },
      ] },
    ]
    const parsed1 = parseTemplateComponents(CARROSSEL)
    const rebuilt = buildTemplateComponents(parsed1)
    const parsed2 = parseTemplateComponents(rebuilt)
    expect(parsed2).toEqual(parsed1)
  })

  it('unknownComponents são reanexados intactos no fim', () => {
    const parsed = parseTemplateComponents([
      { type: 'BODY', text: 'corpo' },
      { type: 'LIMITED_TIME_OFFER', limited_time_offer: { text: 'Oferta!' } },
    ])
    const rebuilt = buildTemplateComponents(parsed) as { type: string }[]
    expect(rebuilt[rebuilt.length - 1]).toEqual({ type: 'LIMITED_TIME_OFFER', limited_time_offer: { text: 'Oferta!' } })
  })
})
