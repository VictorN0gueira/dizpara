import { describe, expect, test, vi, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { CityAutocomplete } from './city-autocomplete'
import { buildMunicipiosIndex, type Municipio } from '@/shared/lib/municipiosIndex'

// @testing-library/react não é dependência deste projeto — monta via
// react-dom/client + act + eventos nativos, mesmo padrão de
// src/features/api/components/__tests__/domTestUtils.tsx.

const FIXTURE: Municipio[] = [
  { codigoIbge: '2933307', nome: 'Vitória da Conquista', uf: 'BA', lat: -14.8619, lng: -40.8444 },
  { codigoIbge: '3205309', nome: 'Vitória', uf: 'ES', lat: -20.3222, lng: -40.3381 },
  { codigoIbge: '3550308', nome: 'São Paulo', uf: 'SP', lat: -23.5505, lng: -46.6333 },
]
const INDEX = buildMunicipiosIndex(FIXTURE)

const mounted: Array<{ root: Root; container: HTMLElement }> = []

function mount(element: React.ReactElement) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mounted.push({ root, container })
  act(() => root.render(element))
  return container
}

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount())
    container.remove()
  }
})

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  act(() => {
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function click(element: Element) {
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

function getInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector('input')
  if (!input) throw new Error('input não encontrado')
  return input
}

describe('CityAutocomplete', () => {
  test('mostra sugestões ao digitar um prefixo', () => {
    const container = mount(<CityAutocomplete value={[]} onChange={vi.fn()} index={INDEX} />)
    typeInto(getInput(container), 'vitoria')
    expect(container.textContent).toContain('Vitória da Conquista')
    expect(container.textContent).toContain('Vitória')
  })

  test('clicar numa sugestão adiciona a cidade e limpa o campo', () => {
    const onChange = vi.fn()
    const container = mount(<CityAutocomplete value={[]} onChange={onChange} index={INDEX} />)
    const input = getInput(container)
    typeInto(input, 'sao paulo')
    const option = Array.from(container.querySelectorAll('button')).find(b =>
      b.textContent?.includes('São Paulo'),
    )
    if (!option) throw new Error('opção São Paulo não encontrada')
    click(option)
    expect(onChange).toHaveBeenCalledWith([FIXTURE[2]])
    expect(input.value).toBe('')
  })

  test('cidade selecionada aparece como chip com nome e UF', () => {
    const container = mount(<CityAutocomplete value={[FIXTURE[2]]} onChange={vi.fn()} index={INDEX} />)
    expect(container.textContent).toContain('São Paulo')
    expect(container.textContent).toContain('SP')
  })

  test('clicar no X do chip remove a cidade', () => {
    const onChange = vi.fn()
    const container = mount(<CityAutocomplete value={[FIXTURE[2]]} onChange={onChange} index={INDEX} />)
    const removeButton = container.querySelector('button[aria-label*="São Paulo"]')
    if (!removeButton) throw new Error('botão de remover não encontrado')
    click(removeButton)
    expect(onChange).toHaveBeenCalledWith([])
  })

  test('backspace em campo vazio remove a última cidade selecionada', () => {
    const onChange = vi.fn()
    const container = mount(
      <CityAutocomplete value={[FIXTURE[1], FIXTURE[2]]} onChange={onChange} index={INDEX} />,
    )
    const input = getInput(container)
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }))
    })
    expect(onChange).toHaveBeenCalledWith([FIXTURE[1]])
  })

  test('não sugere uma cidade que já está selecionada', () => {
    const container = mount(<CityAutocomplete value={[FIXTURE[2]]} onChange={vi.fn()} index={INDEX} />)
    typeInto(getInput(container), 'sao paulo')
    const options = Array.from(container.querySelectorAll('button')).filter(b =>
      b.textContent?.includes('São Paulo'),
    )
    expect(options).toHaveLength(0)
  })

  test('respeita o limite máximo de cidades (esconde o campo de digitar ao atingir o teto)', () => {
    const container = mount(
      <CityAutocomplete
        value={[FIXTURE[0], FIXTURE[1]]}
        onChange={vi.fn()}
        index={INDEX}
        maxCities={2}
      />,
    )
    expect(container.querySelector('input')).toBeNull()
  })

  test('onInputChange repassa o texto digitado pro componente pai (fallback de texto livre)', () => {
    const onInputChange = vi.fn()
    const container = mount(
      <CityAutocomplete value={[]} onChange={vi.fn()} index={INDEX} onInputChange={onInputChange} />,
    )
    typeInto(getInput(container), 'cidade que nao existe')
    expect(onInputChange).toHaveBeenCalledWith('cidade que nao existe')
  })
})
