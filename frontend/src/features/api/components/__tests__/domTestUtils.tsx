import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach } from 'vitest'

// @testing-library/react não é dependência deste projeto: mesmo padrão dos outros
// testes de componente (react-dom/client + act + eventos nativos).

interface Mounted {
  container: HTMLElement
  unmount: () => void
}

const mounted: Array<{ root: Root; container: HTMLElement }> = []

export function mount(element: ReactElement): Mounted {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mounted.push({ root, container })
  act(() => root.render(element))
  return { container, unmount: () => act(() => root.unmount()) }
}

// Desmonta tudo depois de cada teste (portais do Radix inclusive) pra um teste não enxergar o DOM do outro.
afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount())
    container.remove()
  }
  document.body.innerHTML = ''
})

/** Radix renderiza diálogos em portal no body: as buscas dos testes usam o documento todo. */
export const page = (): HTMLElement => document.body

export function click(element: Element): void {
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

export function pressKey(key: string, target: EventTarget = document): void {
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
}

export function typeInto(input: HTMLInputElement, value: string): void {
  // Setter nativo: atribuir input.value direto pula o rastreador de valor do React.
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  act(() => {
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

export function buttonByText(root: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from(root.querySelectorAll('button')).find((button) => button.textContent?.includes(text))
  if (!found) throw new Error(`Botão "${text}" não encontrado`)
  return found as HTMLButtonElement
}

export function buttonByLabel(root: ParentNode, label: string): HTMLButtonElement {
  const found = root.querySelector(`button[aria-label="${label}"]`)
  if (!found) throw new Error(`Botão com aria-label "${label}" não encontrado`)
  return found as HTMLButtonElement
}
