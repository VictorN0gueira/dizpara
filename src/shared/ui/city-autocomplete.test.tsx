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

function focus(element: HTMLElement) {
  // React delega onFocus via o evento nativo "focusin" (que borbulha), não
  // "focus" (que não borbulha por padrão) — .focus() real do jsdom dispara
  // os dois corretamente.
  act(() => {
    element.focus()
  })
}

function getInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector('input')
  if (!input) throw new Error('input não encontrado')
  return input
}

function renderDefault(overrides: Partial<Parameters<typeof CityAutocomplete>[0]> = {}) {
  const onChange = vi.fn()
  const onInputValueChange = vi.fn()
  const container = mount(
    <CityAutocomplete
      value={[]}
      onChange={onChange}
      inputValue=""
      onInputValueChange={onInputValueChange}
      index={INDEX}
      {...overrides}
    />,
  )
  return { container, onChange, onInputValueChange }
}

describe('CityAutocomplete', () => {
  test('mostra sugestões de acordo com inputValue ao focar (controlado pelo pai)', () => {
    const { container } = renderDefault({ inputValue: 'vitoria' })
    focus(getInput(container))
    expect(container.textContent).toContain('Vitória da Conquista')
    expect(container.textContent).toContain('Vitória')
  })

  test('não abre sugestões sozinho só porque o pai setou inputValue (ex: ao aplicar histórico)', () => {
    const { container } = renderDefault({ inputValue: 'vitoria' })
    expect(container.textContent).not.toContain('Vitória da Conquista')
  })

  test('digitar chama onInputValueChange (o pai decide o valor exibido)', () => {
    const { container, onInputValueChange } = renderDefault()
    typeInto(getInput(container), 'sao paulo')
    expect(onInputValueChange).toHaveBeenCalledWith('sao paulo')
  })

  test('clicar numa sugestão adiciona a cidade e limpa o inputValue', () => {
    const { container, onChange, onInputValueChange } = renderDefault({ inputValue: 'sao paulo' })
    focus(getInput(container))
    const option = Array.from(container.querySelectorAll('button')).find(b =>
      b.textContent?.includes('São Paulo'),
    )
    if (!option) throw new Error('opção São Paulo não encontrada')
    click(option)
    expect(onChange).toHaveBeenCalledWith([FIXTURE[2]])
    expect(onInputValueChange).toHaveBeenCalledWith('')
  })

  test('cidade selecionada aparece como chip com nome e UF', () => {
    const { container } = renderDefault({ value: [FIXTURE[2]] })
    expect(container.textContent).toContain('São Paulo')
    expect(container.textContent).toContain('SP')
  })

  test('clicar no X do chip remove a cidade', () => {
    const { container, onChange } = renderDefault({ value: [FIXTURE[2]] })
    const removeButton = container.querySelector('button[aria-label*="São Paulo"]')
    if (!removeButton) throw new Error('botão de remover não encontrado')
    click(removeButton)
    expect(onChange).toHaveBeenCalledWith([])
  })

  test('backspace em campo vazio remove a última cidade selecionada', () => {
    const { container, onChange } = renderDefault({ value: [FIXTURE[1], FIXTURE[2]] })
    const input = getInput(container)
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }))
    })
    expect(onChange).toHaveBeenCalledWith([FIXTURE[1]])
  })

  test('não sugere uma cidade que já está selecionada', () => {
    const { container } = renderDefault({ value: [FIXTURE[2]], inputValue: 'sao paulo' })
    focus(getInput(container))
    const options = Array.from(container.querySelectorAll('button')).filter(b =>
      b.textContent?.includes('São Paulo'),
    )
    expect(options).toHaveLength(0)
  })

  test('respeita o limite máximo de cidades (esconde o campo de digitar ao atingir o teto)', () => {
    const { container } = renderDefault({ value: [FIXTURE[0], FIXTURE[1]], maxCities: 2 })
    expect(container.querySelector('input')).toBeNull()
  })

  test('mostra o inputValue vindo do pai (ex: ao aplicar um item do histórico de buscas)', () => {
    const { container } = renderDefault({ inputValue: 'Recife - PE' })
    expect(getInput(container).value).toBe('Recife - PE')
  })

  test('Enter com sugestões abertas escolhe a 1ª e NÃO deixa o Enter borbulhar pro submit do form (achado MEDIUM: Enter disparava a busca com texto parcial)', () => {
    const { container, onChange, onInputValueChange } = renderDefault({ inputValue: 'vitoria' })
    const input = getInput(container)
    focus(input)
    const preventDefault = vi.fn()
    act(() => {
      input.dispatchEvent(Object.assign(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }), { preventDefault }))
    })
    expect(onChange).toHaveBeenCalledWith([FIXTURE[1]]) // "Vitória" (ES) -- match exato, rank mais alto
    expect(onInputValueChange).toHaveBeenCalledWith('')
    expect(preventDefault).toHaveBeenCalled()
  })

  test('Enter sem sugestões abertas não faz nada (deixa o form decidir)', () => {
    const { container, onChange } = renderDefault({ inputValue: 'xyzxyz' })
    const input = getInput(container)
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(onChange).not.toHaveBeenCalled()
  })
})
