// supabase/functions/_shared/whatsapp/template-bindings.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { parseTemplateComponents } from './template-parse.ts'
import {
  deriveBindingSlots, defaultBindings, validateBindings, bindingsStale, resolveBodyBinding,
} from './template-bindings.ts'

const RICO = parseTemplateComponents([
  { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } },
  { type: 'BODY', text: 'Ola {{1}}, aqui e a {{2}}.' },
  { type: 'BUTTONS', buttons: [
    { type: 'QUICK_REPLY', text: 'Interesse' },
    { type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}' },
    { type: 'COPY_CODE', text: 'Copiar', example: ['X'] },
  ] },
])

Deno.test('deriveBindingSlots - template rico gera slots pra 2 variaveis de corpo, midia do header, sufixo de URL e cupom', () => {
  const slots = deriveBindingSlots(RICO)
  const paths = slots.map(s => s.path)
  assertEquals(paths.includes('body.1'), true)
  assertEquals(paths.includes('body.2'), true)
  assertEquals(paths.includes('header.media'), true)
  assertEquals(paths.includes('buttons.1.suffix'), true)
  assertEquals(paths.includes('buttons.2.coupon'), true)
  assertEquals(paths.includes('buttons.0.intent'), true)
})

Deno.test('defaultBindings - reconhece {{1}} como "nome" e {{2}} nao reconhecido cai pra fixed vazio', () => {
  // Nota: {{1}}/{{2}} sao POSITIONAL, o guess por nome so funciona pra NAMED --
  // aqui confirma que POSITIONAL cai no fallback fixed vazio, exigindo
  // preenchimento manual (comportamento esperado, nao um bug).
  const b = defaultBindings(RICO)
  assertEquals(b.body?.['1'], { src: 'fixed', value: '' })
  assertEquals(b.header?.media, { src: 'template_default' })
})

Deno.test('defaultBindings - NAMED reconhece variavel pelo nome exato do vocabulario', () => {
  const named = parseTemplateComponents([{ type: 'BODY', text: 'Ola {{nome}}, sua empresa e {{empresa}}', example: { body_text_named_params: [{ param_name: 'nome', example: 'Maria' }, { param_name: 'empresa', example: 'Acme' }] } }])
  const b = defaultBindings(named)
  assertEquals(b.body?.nome, { src: 'lead', field: 'nome' })
  assertEquals(b.body?.empresa, { src: 'lead', field: 'empresa' })
})

Deno.test('validateBindings - bindings vazios geram issue pra cada slot obrigatorio', () => {
  const issues = validateBindings(RICO, { v: 1 }, 'org-1')
  assertEquals(issues.length > 0, true)
  assertEquals(issues.some(i => i.path === 'header.media'), true)
})

Deno.test('validateBindings - bindings completos (defaultBindings + preenchidos) nao geram issue', () => {
  const b = defaultBindings(RICO)
  b.body!['1'] = { src: 'fixed', value: 'Maria' }
  b.body!['2'] = { src: 'fixed', value: 'DizPara' }
  b.buttons!['1'].suffix = { src: 'fixed', value: 'promo' }
  b.buttons!['2'].coupon = { src: 'fixed', value: 'BLACK20' }
  assertEquals(validateBindings(RICO, b, 'org-1'), [])
})

Deno.test('validateBindings - path de storage fora da pasta da org e rejeitado (anti-exfiltracao)', () => {
  const b = defaultBindings(RICO)
  b.header!.media = { src: 'storage', path: 'outra-org/x.jpg', mime: 'image/jpeg' }
  const issues = validateBindings(RICO, b, 'org-1')
  assertEquals(issues.some(i => i.path === 'header.media'), true)
})

Deno.test('bindingsStale - bindings vazios pra um template com slots sao staleness (precisa preencher)', () => {
  assertEquals(bindingsStale(RICO, { v: 1 }), true)
})

Deno.test('bindingsStale - bindings completos e alinhados nao sao stale', () => {
  const b = defaultBindings(RICO)
  b.body!['1'] = { src: 'fixed', value: 'Maria' }
  b.body!['2'] = { src: 'fixed', value: 'DizPara' }
  assertEquals(bindingsStale(RICO, b), false)
})

Deno.test('resolveBodyBinding - src fixed devolve o valor literal', () => {
  assertEquals(resolveBodyBinding({ src: 'fixed', value: 'ABC' }, { name: 'Maria' }, new Date()), 'ABC')
})

Deno.test('resolveBodyBinding - src lead resolve pelo campo do lead', () => {
  assertEquals(resolveBodyBinding({ src: 'lead', field: 'nome' }, { name: 'Maria' }, new Date()), 'Maria')
})

Deno.test('resolveBodyBinding - src lead sem valor usa fallback', () => {
  assertEquals(resolveBodyBinding({ src: 'lead', field: 'empresa', fallback: 'cliente' }, { name: 'Maria', category: null }, new Date()), 'cliente')
})

Deno.test('resolveBodyBinding - binding undefined devolve string vazia, nunca lanca', () => {
  assertEquals(resolveBodyBinding(undefined, { name: 'Maria' }, new Date()), '')
})

const CARROSSEL = parseTemplateComponents([
  { type: 'BODY', text: 'Confira as ofertas, {{1}}!' },
  {
    type: 'CAROUSEL',
    cards: [
      {
        components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } },
          { type: 'BODY', text: 'Oferta 1 pra {{1}}, código {{2}}.' },
          { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero' }, { type: 'COPY_CODE', text: 'Copiar', example: ['X'] }] },
        ],
      },
      {
        components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['y'] } },
          { type: 'BODY', text: 'Oferta 2 sem variavel.' },
          { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}' }] },
        ],
      },
    ],
  },
])

Deno.test('deriveBindingSlots - carrossel gera slots de variavel de corpo e cupom por card, alem de midia e sufixo ja existentes', () => {
  const slots = deriveBindingSlots(CARROSSEL)
  const paths = slots.map(s => s.path)
  assertEquals(paths.includes('cards.0.header'), true)
  assertEquals(paths.includes('cards.0.body.1'), true)
  assertEquals(paths.includes('cards.0.body.2'), true)
  assertEquals(paths.includes('cards.0.buttons.0.intent'), true)
  assertEquals(paths.includes('cards.0.buttons.1.coupon'), true)
  assertEquals(paths.includes('cards.1.buttons.0.suffix'), true)
})

Deno.test('defaultBindings - carrossel preenche corpo/cupom/intencao por card com fallback fixed vazio', () => {
  const b = defaultBindings(CARROSSEL)
  assertEquals(b.cards?.[0]?.body?.['1'], { src: 'fixed', value: '' })
  assertEquals(b.cards?.[0]?.buttons?.['1'], { type: 'COPY_CODE', coupon: { src: 'fixed', value: '' } })
  assertEquals(b.cards?.[0]?.header, { src: 'template_default' })
})

Deno.test('validateBindings - carrossel sem variavel de corpo/cupom preenchidos gera issue por card', () => {
  const issues = validateBindings(CARROSSEL, defaultBindings(CARROSSEL), 'org-1')
  assertEquals(issues.some(i => i.path === 'cards.0.body.1'), true)
  assertEquals(issues.some(i => i.path === 'cards.0.buttons.1.coupon'), true)
})

Deno.test('validateBindings - carrossel com todos os campos preenchidos nao gera issue', () => {
  const b = defaultBindings(CARROSSEL)
  b.body!['1'] = { src: 'fixed', value: 'Maria' }
  b.cards![0].body!['1'] = { src: 'fixed', value: 'Maria' }
  b.cards![0].body!['2'] = { src: 'fixed', value: 'BLACK20' }
  b.cards![0].buttons!['1'].coupon = { src: 'fixed', value: 'BLACK20' }
  b.cards![1].buttons!['0'].suffix = { src: 'fixed', value: 'oferta2' }
  assertEquals(validateBindings(CARROSSEL, b, 'org-1'), [])
})
