// supabase/functions/_shared/whatsapp/template-build.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { parseTemplateComponents } from './template-parse.ts'
import { buildTemplateComponents } from './template-build.ts'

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

Deno.test('round-trip: parse -> build -> parse de novo dá o MESMO modelo (fixture real rico_img)', () => {
  const parsed1 = parseTemplateComponents(RICO_IMG_COMPONENTS)
  const rebuilt = buildTemplateComponents(parsed1)
  const parsed2 = parseTemplateComponents(rebuilt)
  assertEquals(parsed2, parsed1)
})

Deno.test('buildTemplateComponents - ordem sempre HEADER -> BODY -> FOOTER -> BUTTONS', () => {
  const parsed = parseTemplateComponents(RICO_IMG_COMPONENTS)
  const rebuilt = buildTemplateComponents(parsed) as { type: string }[]
  assertEquals(rebuilt.map(c => c.type), ['HEADER', 'BODY', 'FOOTER', 'BUTTONS'])
})

Deno.test('buildTemplateComponents - botões QUICK_REPLY sempre ficam contíguos antes de URL/COPY_CODE, mesmo se o editor reordenar', () => {
  const parsed = parseTemplateComponents(RICO_IMG_COMPONENTS)
  // Simula o editor tendo colocado URL antes de um QUICK_REPLY (ordem inválida pra Meta).
  parsed.buttons = [parsed.buttons[2], parsed.buttons[0], parsed.buttons[1], parsed.buttons[3]]
  const rebuilt = buildTemplateComponents(parsed) as { type: string; buttons: { type: string }[] }[]
  const buttonsComp = rebuilt.find(c => c.type === 'BUTTONS')!
  assertEquals(buttonsComp.buttons.map(b => b.type), ['QUICK_REPLY', 'QUICK_REPLY', 'URL', 'COPY_CODE'])
})

Deno.test('round-trip: carrossel (fixture real dzp_spike_carrossel)', () => {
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
  assertEquals(parsed2, parsed1)
})

Deno.test('buildTemplateComponents - unknownComponents são reanexados intactos no fim', () => {
  const parsed = parseTemplateComponents([
    { type: 'BODY', text: 'corpo' },
    { type: 'LIMITED_TIME_OFFER', limited_time_offer: { text: 'Oferta!' } },
  ])
  // Divergência do plano (achado ao vivo rodando `deno check` sobre o
  // diretório inteiro, não só arquivo a arquivo): o cast `as { type:
  // string }[]` aqui era desnecessário (esta asserção só faz index access,
  // que já funciona sobre unknown[]) e fazia o TypeScript inferir o
  // genérico de assertEquals como `{ type: string }`, disparando excess
  // property check contra o literal esperado (que tem `limited_time_offer`
  // a mais) -- sem o cast, T infere como `unknown` e a checagem passa.
  const rebuilt = buildTemplateComponents(parsed)
  assertEquals(rebuilt[rebuilt.length - 1], { type: 'LIMITED_TIME_OFFER', limited_time_offer: { text: 'Oferta!' } })
})
