import { describe, it, expect, vi } from 'vitest'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { TemplateBindingsForm } from './TemplateBindingsForm'
import { parseTemplateComponents } from '@/shared/lib/whatsappTemplate/parse'
import { deriveBindingSlots, defaultBindings } from '@/shared/lib/whatsappTemplate/bindings'

// Mesmo raciocínio de useMetaMessageState.test.ts: @testing-library/react não
// é dependência deste projeto e não há precedente de teste de componente com
// biblioteca de query -- em vez de instalar dependência nova, monta no DOM
// real via react-dom/client + act e interage com eventos nativos.

const RICO = parseTemplateComponents([
  { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } },
  { type: 'BODY', text: 'Ola {{1}}, aqui e a {{2}}.' },
  { type: 'BUTTONS', buttons: [
    { type: 'QUICK_REPLY', text: 'Interesse' },
    { type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}' },
    { type: 'COPY_CODE', text: 'Copiar', example: ['X'] },
  ] },
])

const NAMED = parseTemplateComponents([
  {
    type: 'BODY',
    text: 'Ola {{nome}}, sua empresa e {{empresa}}',
    example: { body_text_named_params: [{ param_name: 'nome', example: 'Maria' }, { param_name: 'empresa', example: 'Acme' }] },
  },
])

function renderIntoDom(el: React.ReactElement) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  act(() => {
    createRoot(container).render(el)
  })
  return container
}

function click(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

describe('TemplateBindingsForm', () => {
  it('renderiza 1 bloco por slot derivado do template (corpo, header de midia, botoes)', () => {
    const slots = deriveBindingSlots(RICO)
    const bindings = defaultBindings(RICO)
    const container = renderIntoDom(
      React.createElement(TemplateBindingsForm, { slots, bindings, onUpdate: () => {} }),
    )
    expect(slots.length).toBeGreaterThan(0)
    for (const slot of slots) {
      expect(container.querySelector(`[data-slot-path="${slot.path}"]`)).not.toBeNull()
    }
  })

  it('sem slots (template sem variavel) nao renderiza nada', () => {
    const container = renderIntoDom(
      React.createElement(TemplateBindingsForm, { slots: [], bindings: { v: 1 }, onUpdate: () => {} }),
    )
    expect(container.children.length).toBe(0)
  })

  it('muda um slot de corpo (lead) pra "valor fixo" e chama onUpdate com o shape certo', () => {
    const slots = deriveBindingSlots(NAMED)
    const bindings = defaultBindings(NAMED)
    // pré-condição: {{nome}} é reconhecido como binding de lead por padrão
    expect(bindings.body?.nome).toEqual({ src: 'lead', field: 'nome' })

    const onUpdate = vi.fn()
    const container = renderIntoDom(
      React.createElement(TemplateBindingsForm, { slots, bindings, onUpdate }),
    )
    const slotEl = container.querySelector('[data-slot-path="body.nome"]')!
    const fixedButton = Array.from(slotEl.querySelectorAll('button')).find(b => b.textContent === 'Valor fixo')!
    click(fixedButton)

    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(onUpdate).toHaveBeenCalledWith({ body: { ...bindings.body, nome: { src: 'fixed', value: '' } } })
  })
})

const CARROSSEL = parseTemplateComponents([
  { type: 'BODY', text: 'Ofertas da semana!' },
  {
    type: 'CAROUSEL',
    cards: [
      { components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Oferta 1 pra {{1}}.' }, { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero' }] }] },
      { components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Oferta 2 sem variavel.' }] },
    ],
  },
])

describe('TemplateBindingsForm - carrossel', () => {
  it('agrupa slots de card num acordeao, um item por card, e renderiza os slots do primeiro card aberto por padrao', () => {
    const slots = deriveBindingSlots(CARROSSEL)
    const bindings = defaultBindings(CARROSSEL)
    const container = renderIntoDom(
      React.createElement(TemplateBindingsForm, { slots, bindings, onUpdate: () => {} }),
    )
    expect(container.querySelectorAll('[data-card-index]').length).toBe(2)
    expect(container.querySelector('[data-slot-path="cards.0.body.1"]')).not.toBeNull()
  })

  it('clicar no cabecalho do card 2 abre seus slots e fecha o card 1', () => {
    const slots = deriveBindingSlots(CARROSSEL)
    const bindings = defaultBindings(CARROSSEL)
    const container = renderIntoDom(
      React.createElement(TemplateBindingsForm, { slots, bindings, onUpdate: () => {} }),
    )
    const card1Header = container.querySelectorAll('[data-card-index]')[1].querySelector('button')!
    click(card1Header)
    expect(container.querySelector('[data-slot-path="cards.0.body.1"]')).toBeNull()
    expect(container.querySelector('[data-slot-path="cards.1.header"]')).not.toBeNull()
  })

  it('muda a variavel de corpo do card 1 pra "valor fixo" e chama onUpdate com o array cards imutavel', () => {
    const slots = deriveBindingSlots(CARROSSEL)
    const bindings = defaultBindings(CARROSSEL)
    const onUpdate = vi.fn()
    const container = renderIntoDom(
      React.createElement(TemplateBindingsForm, { slots, bindings, onUpdate }),
    )
    const slotEl = container.querySelector('[data-slot-path="cards.0.body.1"]')!
    const leadButton = Array.from(slotEl.querySelectorAll('button')).find(b => b.textContent === 'Campo do lead')!
    click(leadButton)

    expect(onUpdate).toHaveBeenCalledTimes(1)
    const call = onUpdate.mock.calls[0][0]
    expect(call.cards[0].body['1']).toEqual({ src: 'lead', field: 'nome' })
    expect(call.cards[1]).toEqual(bindings.cards![1])
  })
})
