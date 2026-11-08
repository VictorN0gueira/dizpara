import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MediaAvisoBanner } from '../MediaAvisoBanner'
import type { FlowNodeLog } from '../types'

// @testing-library/react não é dependência do projeto: monta via react-dom/client + act, como os outros testes de componente.

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const no = (output?: Record<string, unknown>): FlowNodeLog => ({
  node_id: 'n1', type: 'action', status: 'success', duration_ms: 1, output,
})

describe('MediaAvisoBanner', () => {
  it('mostra o aviso que o motor mandou no output', () => {
    act(() => root.render(<MediaAvisoBanner node={no({ simulated: true, media_aviso: 'No envio real, a mídia seria descartada.' })} />))
    expect(container.textContent).toContain('No envio real, a mídia seria descartada.')
    expect(container.querySelector('[role="status"]')).not.toBeNull()
  })

  it('não renderiza nada quando não há aviso', () => {
    act(() => root.render(<MediaAvisoBanner node={no({ simulated: true })} />))
    expect(container.innerHTML).toBe('')
  })

  it('não quebra com output nulo (o servidor devolve `output ?? null`)', () => {
    act(() => root.render(<MediaAvisoBanner node={{ ...no(), output: null } as unknown as FlowNodeLog} />))
    expect(container.innerHTML).toBe('')
  })
})
