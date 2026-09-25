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
