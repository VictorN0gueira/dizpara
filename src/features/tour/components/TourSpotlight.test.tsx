import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { TOUR_STEPS, type TourStep } from '../tour-steps'

// Mesmo padrão dos outros testes de componente do projeto: sem @testing-library — react-dom/client + act.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { ctx } = vi.hoisted(() => ({
  ctx: {
    currentIndex: 0,
    steps: [] as TourStep[],
    next: vi.fn(),
    prev: vi.fn(),
    skip: vi.fn(async () => {}),
  },
}))
vi.mock('../TourProvider', () => ({ useTourContext: () => ctx }))

import { TourSpotlight } from './TourSpotlight'

function stepById(id: string): TourStep {
  const step = TOUR_STEPS.find(s => s.id === id)
  if (!step) throw new Error(`passo ${id} não existe em TOUR_STEPS`)
  return step
}

let root: Root
let mountPoint: HTMLDivElement
let portalRoot: HTMLDivElement
const targets: HTMLElement[] = []

type Rect = { top: number; left: number; width: number; height: number }

function mockRect(el: HTMLElement, current: Rect) {
  el.getBoundingClientRect = () => ({
    ...current, x: current.left, y: current.top, right: current.left + current.width, bottom: current.top + current.height,
    toJSON: () => ({}),
  }) as DOMRect
}

/** Põe na página um alvo `data-tour` com um retângulo controlado (o jsdom não faz layout: tudo mede 0). */
function addTarget(value: string, rect: Rect, parent: HTMLElement = document.body) {
  const el = document.createElement('button')
  el.setAttribute('data-tour', value)
  const current = { ...rect }
  mockRect(el, current)
  parent.appendChild(el)
  targets.push(el)
  return { el, move: (next: Rect) => Object.assign(current, next) }
}

/** Contêiner com overflow e retângulo controlados (ex.: grupo recolhido da Sidebar, ou o <nav> rolável). */
function addContainer(overflow: { x: string; y: string }, rect: Rect, parent: HTMLElement = document.body) {
  const el = document.createElement('div')
  el.style.overflowX = overflow.x
  el.style.overflowY = overflow.y
  const current = { ...rect }
  mockRect(el, current)
  parent.appendChild(el)
  targets.push(el)
  return { el, move: (next: Partial<Rect>) => Object.assign(current, next) }
}

/** Janela de notebook 1366x768, a altura útil em que o menu passa da dobra. */
const VIEWPORT: Rect = { top: 0, left: 0, width: 1366, height: 768 }

/**
 * Estrutura real da Sidebar dentro do AppLayout: o shell `flex h-screen overflow-hidden` (AppLayout.tsx) envolve o
 * <nav> `overflow-y-auto overflow-x-hidden` (Sidebar.tsx), que é o contêiner rolável do menu. Sem o shell no teste,
 * a busca por ancestral que recorta o alvo nunca chegava a um `overflow: hidden` do tamanho da janela, e o bug do
 * alvo abaixo da dobra (classificado como "recortado" pelo shell) passava despercebido.
 */
function addSidebarShell() {
  const shell = addContainer({ x: 'hidden', y: 'hidden' }, VIEWPORT)
  const nav = addContainer({ x: 'hidden', y: 'auto' }, { top: 60, left: 0, width: 220, height: 708 }, shell.el)
  return { shell, nav }
}

function render(step: TourStep) {
  act(() => root.render(<TourSpotlight step={step} />))
}

function spotlight(): HTMLElement | null {
  return portalRoot.querySelector('[data-tour-spotlight]')
}

function dialog(): HTMLElement | null {
  return portalRoot.querySelector('[role="dialog"]')
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return Array.from(portalRoot.querySelectorAll('button')).find(b => b.textContent?.trim() === text)
}

beforeEach(() => {
  portalRoot = document.createElement('div')
  portalRoot.id = 'app-portal-root'
  document.body.appendChild(portalRoot)
  mountPoint = document.createElement('div')
  document.body.appendChild(mountPoint)
  root = createRoot(mountPoint)
  ctx.currentIndex = 0
  ctx.steps = TOUR_STEPS
  ctx.next.mockClear()
  ctx.prev.mockClear()
  ctx.skip.mockClear()
})

afterEach(() => {
  act(() => root.unmount())
  mountPoint.remove()
  portalRoot.remove()
  targets.splice(0).forEach(t => t.remove())
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('TourSpotlight — passo sem alvo (welcome)', () => {
  it('mostra a bolha centralizada num diálogo, sem buraco e sem procurar nada no DOM', () => {
    const querySpy = vi.spyOn(document, 'querySelector')
    render(stepById('welcome'))
    const d = dialog()
    expect(d).not.toBeNull()
    expect(d?.getAttribute('aria-modal')).toBe('true')
    expect(d?.textContent).toContain('Bem-vindo ao DizPara!')
    expect(spotlight()).toBeNull()
    expect(querySpy).not.toHaveBeenCalled()
  })

  it('o diálogo é rotulado pelo título da bolha', () => {
    render(stepById('welcome'))
    const labelledBy = dialog()?.getAttribute('aria-labelledby')
    expect(labelledBy).toBeTruthy()
    expect(document.getElementById(labelledBy as string)?.textContent).toBe('Bem-vindo ao DizPara!')
  })

  it('vai por portal para o #app-portal-root (mesmo stacking context dos Dialogs)', () => {
    render(stepById('welcome'))
    expect(mountPoint.querySelector('[role="dialog"]')).toBeNull()
    expect(portalRoot.contains(dialog())).toBe(true)
  })
})

describe('TourSpotlight — passo com alvo na tela', () => {
  it('abre o buraco sobre o alvo (com folga de 6px) usando a sombra de 9999px', () => {
    addTarget('nav-leads', { top: 100, left: 20, width: 200, height: 40 })
    render(stepById('nav-leads'))
    const hole = spotlight()
    expect(hole).not.toBeNull()
    expect(hole?.style.top).toBe('94px')
    expect(hole?.style.left).toBe('14px')
    expect(hole?.style.width).toBe('212px')
    expect(hole?.style.height).toBe('52px')
    expect(hole?.style.boxShadow).toContain('9999px')
    expect(hole?.style.pointerEvents).toBe('none')
  })

  it('ancora a bolha numa âncora invisível exatamente sobre o retângulo do alvo', () => {
    addTarget('nav-leads', { top: 100, left: 20, width: 200, height: 40 })
    render(stepById('nav-leads'))
    const anchor = portalRoot.querySelector<HTMLElement>('[data-tour-anchor]')
    expect(anchor?.style.position).toBe('fixed')
    expect(anchor?.style.top).toBe('100px')
    expect(anchor?.style.left).toBe('20px')
    expect(anchor?.style.width).toBe('200px')
    expect(anchor?.style.height).toBe('40px')
    const d = dialog()
    expect(d?.textContent).toContain('Seus leads')
    expect(document.getElementById(d?.getAttribute('aria-labelledby') ?? '')?.textContent).toBe('Seus leads')
  })

  it('acompanha o alvo quando ele se move (animação de entrada, resize, rolagem)', async () => {
    const target = addTarget('nav-leads', { top: 100, left: 20, width: 200, height: 40 })
    render(stepById('nav-leads'))
    target.move({ top: 140, left: 20, width: 200, height: 40 })
    await act(async () => { await new Promise(resolve => requestAnimationFrame(() => resolve(null))) })
    await act(async () => { await new Promise(resolve => requestAnimationFrame(() => resolve(null))) })
    expect(spotlight()?.style.top).toBe('134px')
    expect(portalRoot.querySelector<HTMLElement>('[data-tour-anchor]')?.style.top).toBe('140px')
  })

  it('alvo no DOM mas sem caixa (display:none, ex. Sidebar no celular): cai no modo centralizado', () => {
    addTarget('nav-leads', { top: 0, left: 0, width: 0, height: 0 })
    render(stepById('nav-leads'))
    expect(spotlight()).toBeNull()
    expect(dialog()?.getAttribute('aria-modal')).toBe('true')
    expect(dialog()?.textContent).toContain('Seus leads')
  })
})

describe('TourSpotlight — alvo que ainda não apareceu (rota recém-navegada)', () => {
  it('espera escurecido, sem bolha, e ancora quando o alvo surge dentro do prazo', () => {
    vi.useFakeTimers({ toFake: ['Date', 'requestAnimationFrame', 'cancelAnimationFrame'] })
    render(stepById('btn-search-leads'))
    expect(dialog()).toBeNull()
    expect(portalRoot.querySelector('[data-tour-overlay]')).not.toBeNull()

    act(() => { vi.advanceTimersByTime(500) })
    addTarget('btn-search-leads', { top: 80, left: 600, width: 160, height: 36 })
    act(() => { vi.advanceTimersByTime(50) })
    expect(spotlight()?.style.top).toBe('74px')
    expect(dialog()?.textContent).toContain('Capture leads do Google Maps')
  })

  it('se o alvo não aparece em ~2s, mostra o passo centralizado em vez de travar', () => {
    vi.useFakeTimers({ toFake: ['Date', 'requestAnimationFrame', 'cancelAnimationFrame'] })
    render(stepById('header-help'))
    act(() => { vi.advanceTimersByTime(1900) })
    expect(dialog()).toBeNull()
    act(() => { vi.advanceTimersByTime(200) })
    expect(spotlight()).toBeNull()
    expect(dialog()?.getAttribute('aria-modal')).toBe('true')
    expect(dialog()?.textContent).toContain('Precisa de ajuda?')
  })
})

describe('TourSpotlight — alvo dentro de contêiner (Sidebar)', () => {
  it('grupo recolhido (overflow:hidden com altura 0): não abre buraco no lugar errado e centraliza logo', () => {
    vi.useFakeTimers({ toFake: ['Date', 'requestAnimationFrame', 'cancelAnimationFrame'] })
    // gridTemplateRows: 0fr encolhe o CONTÊINER; o item continua medindo o tamanho cheio — por isso o teste usa
    // um retângulo de item normal dentro de um contêiner de altura 0. O grupo fica DENTRO do <nav> rolável e do
    // shell do AppLayout, como na tela: o recorte tem de ser achado antes de a busca parar no <nav>.
    const { nav } = addSidebarShell()
    const group = addContainer({ x: 'hidden', y: 'hidden' }, { top: 300, left: 12, width: 196, height: 0 }, nav.el)
    const { el } = addTarget('nav-automations', { top: 300, left: 20, width: 180, height: 36 }, group.el)
    const scrollSpy = vi.fn()
    el.scrollIntoView = scrollSpy
    render(stepById('nav-automations'))
    expect(spotlight()).toBeNull()
    expect(dialog()).toBeNull() // espera a transição de abertura do grupo, se houver

    act(() => { vi.advanceTimersByTime(450) })
    expect(spotlight()).toBeNull()
    expect(dialog()?.getAttribute('aria-modal')).toBe('true')
    expect(dialog()?.textContent).toContain('Automações')
    expect(scrollSpy).not.toHaveBeenCalled()
  })

  it('grupo que abre durante a espera: ancora no alvo assim que ele fica visível', () => {
    vi.useFakeTimers({ toFake: ['Date', 'requestAnimationFrame', 'cancelAnimationFrame'] })
    const { nav } = addSidebarShell()
    const group = addContainer({ x: 'hidden', y: 'hidden' }, { top: 300, left: 12, width: 196, height: 0 }, nav.el)
    addTarget('nav-automations', { top: 300, left: 20, width: 180, height: 36 }, group.el)
    render(stepById('nav-automations'))
    expect(spotlight()).toBeNull()

    group.move({ height: 120 }) // gridTemplateRows 0fr → 1fr
    act(() => { vi.advanceTimersByTime(50) })
    expect(spotlight()?.style.top).toBe('294px')
  })

  it('alvo abaixo da dobra do <nav> rolável, fora até do shell do AppLayout: NÃO é recorte — rola até ele uma única vez e ancora', () => {
    vi.useFakeTimers({ toFake: ['Date', 'requestAnimationFrame', 'cancelAnimationFrame'] })
    const { nav } = addSidebarShell()
    // Grupo ABERTO (o item cabe nele) mais abaixo do que a janela mostra: top 900 passa da altura do shell (768).
    // A busca não pode subir além do <nav>: o shell `overflow-hidden` do tamanho da janela classificaria o item
    // como recortado, e o tour cairia no modo centralizado sem nunca rolar o menu.
    const group = addContainer({ x: 'hidden', y: 'hidden' }, { top: 860, left: 12, width: 196, height: 120 }, nav.el)
    const target = addTarget('nav-settings', { top: 900, left: 20, width: 180, height: 36 }, group.el)
    // Rolar o <nav> desloca todo o conteúdo dele por igual: o grupo sobe junto com o item (200px).
    const scrollSpy = vi.fn(() => {
      group.move({ top: 660 })
      target.move({ top: 700, left: 20, width: 180, height: 36 })
    })
    target.el.scrollIntoView = scrollSpy
    render(stepById('nav-settings'))

    expect(scrollSpy).toHaveBeenCalledTimes(1)
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
    // Mede de novo depois de rolar: o buraco já sai na posição nova, sem passar pela antiga.
    expect(spotlight()?.style.top).toBe('694px')

    act(() => { vi.advanceTimersByTime(500) })
    expect(scrollSpy).toHaveBeenCalledTimes(1)
  })

  it('item direto no <nav>, abaixo da dobra e do shell: também rola em vez de centralizar', () => {
    vi.useFakeTimers({ toFake: ['Date', 'requestAnimationFrame', 'cancelAnimationFrame'] })
    const { nav } = addSidebarShell()
    const target = addTarget('nav-connections', { top: 820, left: 12, width: 196, height: 36 }, nav.el)
    const scrollSpy = vi.fn(() => target.move({ top: 720, left: 12, width: 196, height: 36 }))
    target.el.scrollIntoView = scrollSpy
    render(stepById('nav-connections'))

    expect(scrollSpy).toHaveBeenCalledTimes(1)
    expect(spotlight()?.style.top).toBe('714px')
  })
})

describe('TourSpotlight — teclado e botões da bolha', () => {
  it('Escape pula o tour e não chega aos outros atalhos de Escape da página', () => {
    const pageHandler = vi.fn()
    document.addEventListener('keydown', pageHandler)
    render(stepById('welcome'))
    act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    document.removeEventListener('keydown', pageHandler)
    expect(ctx.skip).toHaveBeenCalledTimes(1)
    expect(pageHandler).not.toHaveBeenCalled()
  })

  it('outras teclas não pulam o tour', () => {
    render(stepById('welcome'))
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })) })
    expect(ctx.skip).not.toHaveBeenCalled()
  })

  it('no 1º passo: "Passo 1 de N", sem "Voltar", e "Próximo" avança', () => {
    render(stepById('welcome'))
    expect(dialog()?.textContent).toContain(`Passo 1 de ${TOUR_STEPS.length}`)
    expect(buttonByText('Voltar')).toBeUndefined()
    const nextButton = buttonByText('Próximo')
    expect(nextButton).toBeDefined()
    // autoFocus: quem usa teclado avança com Enter sem procurar o botão.
    expect(document.activeElement).toBe(nextButton)
    act(() => nextButton?.click())
    expect(ctx.next).toHaveBeenCalledTimes(1)
  })

  it('no último passo (ancorado): mostra "Finalizar" no lugar de "Próximo", e "Voltar" volta', () => {
    addTarget('header-help', { top: 12, left: 900, width: 36, height: 36 })
    ctx.currentIndex = TOUR_STEPS.length - 1
    render(stepById('header-help'))
    expect(dialog()?.textContent).toContain(`Passo ${TOUR_STEPS.length} de ${TOUR_STEPS.length}`)
    expect(buttonByText('Próximo')).toBeUndefined()
    const finish = buttonByText('Finalizar')
    const back = buttonByText('Voltar')
    expect(finish).toBeDefined()
    expect(back).toBeDefined()
    // Na bolha ancorada (Popover do Radix) o foco também fica no botão principal, não no X de pular.
    expect(document.activeElement).toBe(finish)
    act(() => finish?.click())
    expect(ctx.next).toHaveBeenCalledTimes(1)
    act(() => back?.click())
    expect(ctx.prev).toHaveBeenCalledTimes(1)
  })

  it('o X e o "Pular tour" pulam o tour', () => {
    render(stepById('welcome'))
    const close = portalRoot.querySelector<HTMLButtonElement>('button[aria-label="Pular tour"]')
    const skipButton = buttonByText('Pular tour')
    expect(close).not.toBeNull()
    expect(skipButton).toBeDefined()
    act(() => close?.click())
    act(() => skipButton?.click())
    expect(ctx.skip).toHaveBeenCalledTimes(2)
  })
})
