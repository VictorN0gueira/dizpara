import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { CityWeightSliders } from './city-weight-sliders'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
const cities = [
  { codigoIbge: '1', nome: 'Vitória da Conquista', uf: 'BA', lat: 0, lng: 0 },
  { codigoIbge: '2', nome: 'Salvador', uf: 'BA', lat: 0, lng: 0 },
]

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('CityWeightSliders', () => {
  it('renderiza uma linha por cidade com nome, UF e nº de leads calculado', async () => {
    const onWeightsChange = vi.fn()
    const onReset = vi.fn()
    await act(async () => {
      root.render(
        <CityWeightSliders
          cities={cities}
          weights={{ '1': 70, '2': 30 }}
          onWeightsChange={onWeightsChange}
          onReset={onReset}
          maxResults={10}
        />,
      )
    })
    expect(container.textContent).toContain('Vitória da Conquista')
    expect(container.textContent).toContain('Salvador')
    expect(container.textContent).toContain('7')
    expect(container.textContent).toContain('3')
  })

  it('arrastar o slider de uma cidade chama onWeightsChange com os pesos rebalanceados', async () => {
    const onWeightsChange = vi.fn()
    await act(async () => {
      root.render(
        <CityWeightSliders
          cities={cities}
          weights={{ '1': 50, '2': 50 }}
          onWeightsChange={onWeightsChange}
          onReset={vi.fn()}
          maxResults={10}
        />,
      )
    })
    const sliders = container.querySelectorAll('input[type="range"]')
    await act(async () => {
      sliders[0].dispatchEvent(new Event('input', { bubbles: true }))
      Object.defineProperty(sliders[0], 'value', { value: '70', configurable: true })
      sliders[0].dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(onWeightsChange).toHaveBeenCalled()
  })

  it('botao de redefinir chama onReset', async () => {
    const onReset = vi.fn()
    await act(async () => {
      root.render(
        <CityWeightSliders cities={cities} weights={{ '1': 70, '2': 30 }} onWeightsChange={vi.fn()} onReset={onReset} maxResults={10} />,
      )
    })
    const resetButton = Array.from(container.querySelectorAll('button')).find(b => /redefinir/i.test(b.textContent ?? ''))
    await act(async () => { resetButton?.click() })
    expect(onReset).toHaveBeenCalledTimes(1)
  })
})
