import { describe, it, expect } from 'vitest'
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { useMetaMessageState } from './useMetaMessageState'
import type { DbWhatsAppTemplate } from '@/shared/types/database'

// Harness mínimo de "renderHook" -- confirmado por grep que @testing-library/react
// NÃO é dependência deste projeto e não existe nenhum precedente de teste de
// hook em src/ (nenhum arquivo use*.test.tsx). Em vez de instalar uma
// dependência nova sem necessidade real (YAGNI), monta um componente
// descartável com react-dom/client + act -- ambos já são dependências
// existentes do projeto -- que só existe pra capturar o retorno do hook a
// cada render.
function renderHook<T>(hook: () => T): { result: { current: T } } {
  const result = {} as { current: T }
  function TestComponent() {
    result.current = hook()
    return null
  }
  const container = document.createElement('div')
  let root: Root | undefined
  act(() => {
    root = createRoot(container)
    root!.render(React.createElement(TestComponent))
  })
  void root
  return { result }
}

// Template mínimo NAMED com 1 variável de corpo reconhecida pelo vocabulário
// de NAME_TO_LEAD_FIELD (bindings.ts) -- suficiente pra exercitar
// selectTemplate -> defaultBindings sem precisar de um template rico.
const SIMPLE_TEMPLATE: DbWhatsAppTemplate = {
  id: 'tpl-1',
  org_id: 'org-1',
  instance_id: 'inst-1',
  meta_template_id: null,
  name: 'boas_vindas',
  language: 'pt_BR',
  category: 'MARKETING',
  status: 'approved',
  rejection_reason: null,
  components: [
    {
      type: 'BODY',
      text: 'Ola {{nome}}, tudo bem?',
      example: { body_text_named_params: [{ param_name: 'nome', example: 'Maria' }] },
    },
  ],
  variable_map: ['nome'],
  parameter_format: 'NAMED',
  created_at: new Date().toISOString(),
  synced_at: null,
  media_assets: {},
  rejection_recommendation: null,
  appeal_requested_at: null,
  last_edited_at: null,
  source: 'dizpara',
}

describe('useMetaMessageState', () => {
  it('estado inicial sem template escolhido -> mode free', () => {
    const { result } = renderHook(() => useMetaMessageState())
    expect(result.current.mode).toBe('free')
    expect(result.current.template).toBeNull()
    expect(result.current.bindings).toBeUndefined()
  })

  it('selectTemplate(tpl) -> mode vira template automaticamente e bindings vem de defaultBindings', () => {
    const { result } = renderHook(() => useMetaMessageState())
    act(() => result.current.selectTemplate(SIMPLE_TEMPLATE))
    expect(result.current.mode).toBe('template')
    expect(result.current.template).toBe(SIMPLE_TEMPLATE)
    expect(result.current.bindings?.body?.nome).toEqual({ src: 'lead', field: 'nome' })
  })

  it('setMode(combined) depois de escolher template mantem template e bindings, so muda mode', () => {
    const { result } = renderHook(() => useMetaMessageState())
    act(() => result.current.selectTemplate(SIMPLE_TEMPLATE))
    const bindingsBefore = result.current.bindings
    act(() => result.current.setMode('combined'))
    expect(result.current.mode).toBe('combined')
    expect(result.current.template).toBe(SIMPLE_TEMPLATE)
    expect(result.current.bindings).toBe(bindingsBefore)
  })

  it('selectTemplate(null) volta pra sem template -> mode free, bindings undefined', () => {
    const { result } = renderHook(() => useMetaMessageState())
    act(() => result.current.selectTemplate(SIMPLE_TEMPLATE))
    act(() => result.current.selectTemplate(null))
    expect(result.current.mode).toBe('free')
    expect(result.current.template).toBeNull()
    expect(result.current.bindings).toBeUndefined()
  })

  it('updateBindings faz merge raso, nao substitui o objeto inteiro', () => {
    const { result } = renderHook(() => useMetaMessageState())
    act(() => result.current.selectTemplate(SIMPLE_TEMPLATE))
    act(() => result.current.updateBindings({ header: { text: { src: 'fixed', value: 'Oi' } } }))
    // body.nome (setado pelo defaultBindings) precisa sobreviver ao merge --
    // updateBindings so deve sobrescrever a chave 'header', nao o objeto todo.
    expect(result.current.bindings?.body?.nome).toEqual({ src: 'lead', field: 'nome' })
    expect(result.current.bindings?.header?.text).toEqual({ src: 'fixed', value: 'Oi' })
  })
})
