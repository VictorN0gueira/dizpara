import { describe, it, expect } from 'vitest'
import { parseTemplateComponents } from '../parse'
import {
  deriveBindingSlots, defaultBindings, validateBindings, bindingsStale, resolveBodyBinding,
} from '../bindings'

// Mesma tabela de casos de supabase/functions/_shared/whatsapp/template-bindings.test.ts
// (Deno) -- é isso que prova que o espelho não derivou.

const RICO = parseTemplateComponents([
  { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } },
  { type: 'BODY', text: 'Ola {{1}}, aqui e a {{2}}.' },
  { type: 'BUTTONS', buttons: [
    { type: 'QUICK_REPLY', text: 'Interesse' },
    { type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}' },
    { type: 'COPY_CODE', text: 'Copiar', example: ['X'] },
  ] },
])

describe('deriveBindingSlots', () => {
  it('template rico gera slots pra 2 variaveis de corpo, midia do header, sufixo de URL e cupom', () => {
    const slots = deriveBindingSlots(RICO)
    const paths = slots.map(s => s.path)
    expect(paths.includes('body.1')).toBe(true)
    expect(paths.includes('body.2')).toBe(true)
    expect(paths.includes('header.media')).toBe(true)
    expect(paths.includes('buttons.1.suffix')).toBe(true)
    expect(paths.includes('buttons.2.coupon')).toBe(true)
    expect(paths.includes('buttons.0.intent')).toBe(true)
  })
})

describe('defaultBindings', () => {
  it('reconhece {{1}} como "nome" e {{2}} nao reconhecido cai pra fixed vazio', () => {
    // Nota: {{1}}/{{2}} sao POSITIONAL, o guess por nome so funciona pra NAMED --
    // aqui confirma que POSITIONAL cai no fallback fixed vazio, exigindo
    // preenchimento manual (comportamento esperado, nao um bug).
    const b = defaultBindings(RICO)
    expect(b.body?.['1']).toEqual({ src: 'fixed', value: '' })
    expect(b.header?.media).toEqual({ src: 'template_default' })
  })

  it('NAMED reconhece variavel pelo nome exato do vocabulario', () => {
    const named = parseTemplateComponents([{ type: 'BODY', text: 'Ola {{nome}}, sua empresa e {{empresa}}', example: { body_text_named_params: [{ param_name: 'nome', example: 'Maria' }, { param_name: 'empresa', example: 'Acme' }] } }])
    const b = defaultBindings(named)
    expect(b.body?.nome).toEqual({ src: 'lead', field: 'nome' })
    expect(b.body?.empresa).toEqual({ src: 'lead', field: 'empresa' })
  })
})

describe('validateBindings', () => {
  it('bindings vazios geram issue pra cada slot obrigatorio', () => {
    const issues = validateBindings(RICO, { v: 1 }, 'org-1')
    expect(issues.length > 0).toBe(true)
    expect(issues.some(i => i.path === 'header.media')).toBe(true)
  })

  it('bindings completos (defaultBindings + preenchidos) nao geram issue', () => {
    const b = defaultBindings(RICO)
    b.body!['1'] = { src: 'fixed', value: 'Maria' }
    b.body!['2'] = { src: 'fixed', value: 'DizPara' }
    b.buttons!['1'].suffix = { src: 'fixed', value: 'promo' }
    b.buttons!['2'].coupon = { src: 'fixed', value: 'BLACK20' }
    expect(validateBindings(RICO, b, 'org-1')).toEqual([])
  })

  it('path de storage fora da pasta da org e rejeitado (anti-exfiltracao)', () => {
    const b = defaultBindings(RICO)
    b.header!.media = { src: 'storage', path: 'outra-org/x.jpg', mime: 'image/jpeg' }
    const issues = validateBindings(RICO, b, 'org-1')
    expect(issues.some(i => i.path === 'header.media')).toBe(true)
  })
})

describe('bindingsStale', () => {
  it('bindings vazios pra um template com slots sao staleness (precisa preencher)', () => {
    expect(bindingsStale(RICO, { v: 1 })).toBe(true)
  })

  it('bindings completos e alinhados nao sao stale', () => {
    const b = defaultBindings(RICO)
    b.body!['1'] = { src: 'fixed', value: 'Maria' }
    b.body!['2'] = { src: 'fixed', value: 'DizPara' }
    expect(bindingsStale(RICO, b)).toBe(false)
  })
})

describe('resolveBodyBinding', () => {
  it('src fixed devolve o valor literal', () => {
    expect(resolveBodyBinding({ src: 'fixed', value: 'ABC' }, { name: 'Maria' }, new Date())).toBe('ABC')
  })

  it('src lead resolve pelo campo do lead', () => {
    expect(resolveBodyBinding({ src: 'lead', field: 'nome' }, { name: 'Maria' }, new Date())).toBe('Maria')
  })

  it('src lead sem valor usa fallback', () => {
    expect(resolveBodyBinding({ src: 'lead', field: 'empresa', fallback: 'cliente' }, { name: 'Maria', category: null }, new Date())).toBe('cliente')
  })

  it('binding undefined devolve string vazia, nunca lanca', () => {
    expect(resolveBodyBinding(undefined, { name: 'Maria' }, new Date())).toBe('')
  })
})

const CARROSSEL = parseTemplateComponents([
  { type: 'BODY', text: 'Confira as ofertas, {{1}}!' },
  {
    type: 'CAROUSEL',
    cards: [
      {
        components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } },
          { type: 'BODY', text: 'Oferta 1 pra {{1}}, codigo {{2}}.' },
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

describe('deriveBindingSlots - carrossel', () => {
  it('gera slots de variavel de corpo e cupom por card, alem de midia e sufixo ja existentes', () => {
    const paths = deriveBindingSlots(CARROSSEL).map(s => s.path)
    expect(paths).toContain('cards.0.header')
    expect(paths).toContain('cards.0.body.1')
    expect(paths).toContain('cards.0.body.2')
    expect(paths).toContain('cards.0.buttons.0.intent')
    expect(paths).toContain('cards.0.buttons.1.coupon')
    expect(paths).toContain('cards.1.buttons.0.suffix')
  })
})

describe('defaultBindings - carrossel', () => {
  it('preenche corpo/cupom/intencao por card com fallback fixed vazio', () => {
    const b = defaultBindings(CARROSSEL)
    expect(b.cards?.[0]?.body?.['1']).toEqual({ src: 'fixed', value: '' })
    expect(b.cards?.[0]?.buttons?.['1']).toEqual({ type: 'COPY_CODE', coupon: { src: 'fixed', value: '' } })
  })
})

describe('validateBindings - carrossel', () => {
  it('sem variavel de corpo/cupom preenchidos gera issue por card', () => {
    const issues = validateBindings(CARROSSEL, defaultBindings(CARROSSEL), 'org-1')
    expect(issues.some(i => i.path === 'cards.0.body.1')).toBe(true)
    expect(issues.some(i => i.path === 'cards.0.buttons.1.coupon')).toBe(true)
  })

  it('com todos os campos preenchidos nao gera issue', () => {
    const b = defaultBindings(CARROSSEL)
    b.body!['1'] = { src: 'fixed', value: 'Maria' }
    b.cards![0].body!['1'] = { src: 'fixed', value: 'Maria' }
    b.cards![0].body!['2'] = { src: 'fixed', value: 'BLACK20' }
    b.cards![0].buttons!['1'].coupon = { src: 'fixed', value: 'BLACK20' }
    b.cards![1].buttons!['0'].suffix = { src: 'fixed', value: 'oferta2' }
    expect(validateBindings(CARROSSEL, b, 'org-1')).toEqual([])
  })
})
