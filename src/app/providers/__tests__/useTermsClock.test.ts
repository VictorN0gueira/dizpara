import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { useTermsClock } from '../useTermsClock'

// O estado do gate é calculado na renderização com `new Date()`. Sem este hook, uma aba que ficou aberta atravessa a data de vigência
// e continua mostrando o aviso até algo causar um novo render. O hook agenda UM render exatamente na vigência.
// Mesmo padrão dos outros testes de componente do projeto: sem @testing-library — react-dom/client + act.

const DAY = 24 * 60 * 60 * 1000

let container: HTMLDivElement
let root: Root
let renders = 0

function Probe({ effectiveAt }: { effectiveAt: string }) {
  renders++
  useTermsClock(effectiveAt)
  return null
}

function mount(effectiveAt: string) {
  act(() => root.render(createElement(Probe, { effectiveAt })))
}

beforeEach(() => {
  vi.useFakeTimers()
  renders = 0
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

describe('useTermsClock', () => {
  it('força um novo render quando a vigência chega, e só então', () => {
    vi.setSystemTime(new Date('2026-11-05T23:59:00-03:00'))
    mount('2026-11-06T00:00:00-03:00')
    expect(renders).toBe(1)
    act(() => { vi.advanceTimersByTime(59_000) })
    expect(renders).toBe(1) // ainda antes da vigência
    act(() => { vi.advanceTimersByTime(2_000) })
    expect(renders).toBe(2) // atravessou a vigência
  })

  it('vigência a 31 dias (> limite de 2^31 ms do setTimeout): reagenda em etapas e ainda dispara na hora certa', () => {
    vi.setSystemTime(new Date('2026-10-07T00:00:00-03:00'))
    mount('2026-11-07T00:00:00-03:00') // 31 dias
    expect(vi.getTimerCount()).toBe(1)
    // Em tempo real o relógio anda ENTRE os renders; no act síncrono o React só renderiza ao sair do callback, então cada etapa é um act.
    act(() => { vi.advanceTimersByTime(25 * DAY) }) // passa do teto de ~24,8 dias: dispara a etapa intermediária
    expect(renders).toBe(2)
    expect(vi.getTimerCount()).toBe(1) // reagendou o que faltava (~6 dias)
    act(() => { vi.advanceTimersByTime(6 * DAY + 5_000) }) // chega na vigência
    expect(renders).toBe(3) // inicial + etapa intermediária + vigência
    act(() => { vi.advanceTimersByTime(DAY) })
    expect(renders).toBe(3) // depois da vigência nada mais agenda
    expect(vi.getTimerCount()).toBe(0)
  })

  it('vigência que já passou ou data inválida: nenhum timer', () => {
    vi.setSystemTime(new Date('2026-11-10T00:00:00-03:00'))
    mount('2026-11-06T00:00:00-03:00')
    expect(vi.getTimerCount()).toBe(0)
    mount('amanhã')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ao desmontar, o timer é cancelado', () => {
    vi.setSystemTime(new Date('2026-10-07T00:00:00-03:00'))
    mount('2026-11-07T00:00:00-03:00')
    expect(vi.getTimerCount()).toBe(1)
    act(() => root.unmount())
    expect(vi.getTimerCount()).toBe(0)
    root = createRoot(container) // o afterEach desmonta de novo
  })
})
