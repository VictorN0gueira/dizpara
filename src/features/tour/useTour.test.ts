import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Rocket } from '@phosphor-icons/react'
import type { PermissionKey } from '@/shared/types/database'
import type { TourStep } from './tour-steps'

// Harness mínimo de "renderHook" — @testing-library/react não é dependência deste projeto (mesmo padrão de
// useTourProfile.test.ts). Sem JSX de propósito, para o arquivo continuar .ts como pede o plano.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Estado mutável lido pelos mocks (vi.mock é hoisted, por isso vi.hoisted).
const { orgState, authState, navigateMock, profile, stepsOverride } = vi.hoisted(() => ({
  orgState: { role: 'owner' as 'owner' | 'admin' | 'member', denied: new Set<string>() },
  authState: { user: { id: 'user-1' } as { id: string } | null },
  navigateMock: vi.fn(),
  profile: {
    data: undefined as undefined | { tourCompletedAt: string | null; tourSkippedAt: string | null; tourVersionSeen: string | null },
    isLoading: false,
    isError: false,
    markCompleted: vi.fn<(version: string) => Promise<void>>(async () => {}),
    markSkipped: vi.fn(async () => {}),
    clearSkip: vi.fn(async () => {}),
  },
  // Permite trocar TOUR_STEPS por uma lista sintética num teste (ex.: 1º passo COM routeOnEnter, que a lista real não tem).
  stepsOverride: { current: null as TourStep[] | null },
}))

vi.mock('react-router-dom', () => ({ useNavigate: () => navigateMock }))
vi.mock('@/app/providers/AuthContext', () => ({ useAuth: () => ({ user: authState.user }) }))
vi.mock('@/app/providers/OrgContext', () => ({
  useOrg: () => ({
    currentRole: orgState.role,
    hasPermission: (key: PermissionKey) => !orgState.denied.has(key),
  }),
}))
vi.mock('./useTourProfile', () => ({ useTourProfile: () => profile }))
vi.mock('./tour-steps', async importOriginal => {
  const actual = await importOriginal<typeof import('./tour-steps')>()
  return {
    ...actual,
    get TOUR_STEPS() {
      return stepsOverride.current ?? actual.TOUR_STEPS
    },
  }
})

import { useTour, filterTourSteps, type UseTourResult } from './useTour'
import { TOUR_STEPS, TOUR_VERSION } from './tour-steps'

let root: Root | undefined

function newQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

/**
 * Monta o hook. A QueryClient é a mesma de main.tsx no app real: fica ACIMA do RouteErrorBoundary (key={pathname}) e
 * por isso sobrevive à remontagem do AppLayout. Passar a mesma QueryClient a duas montagens simula a troca de rota.
 */
function renderTour(qc: QueryClient = newQueryClient()): { current: UseTourResult } {
  const result = {} as { current: UseTourResult }
  function TestComponent() {
    result.current = useTour()
    return null
  }
  act(() => {
    root = createRoot(document.createElement('div'))
    root.render(React.createElement(QueryClientProvider, { client: qc }, React.createElement(TestComponent)))
  })
  return result
}

/** Desmonta a árvore atual, como o RouteErrorBoundary faz a cada troca de pathname. */
function unmountTour() {
  act(() => root?.unmount())
  root = undefined
}

/**
 * Roda uma ação do tour e deixa o React Query avisar o componente: o notifyManager do v5 entrega a mudança do cache
 * com setTimeout(0), então sem esperar um tick o `current` ainda seria o do render anterior.
 */
async function step(action: () => unknown) {
  await act(async () => {
    await action()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

function ids(steps: TourStep[]): string[] {
  return steps.map(s => s.id)
}

function syntheticStep(over: Partial<TourStep> & { id: string }): TourStep {
  return { title: over.id, body: null, placement: 'auto', icon: Rocket, ...over }
}

beforeEach(() => {
  orgState.role = 'owner'
  orgState.denied = new Set()
  authState.user = { id: 'user-1' }
  navigateMock.mockClear()
  profile.data = undefined
  profile.isLoading = false
  profile.isError = false
  profile.markCompleted.mockClear()
  profile.markSkipped.mockClear()
  profile.clearSkip.mockReset()
  profile.clearSkip.mockImplementation(async () => {})
  stepsOverride.current = null
})

afterEach(() => {
  unmountTour()
})

describe('useTour — quais passos o usuário vê', () => {
  it('com todas as permissões, vê os 11 passos na ordem de TOUR_STEPS', () => {
    const tour = renderTour()
    expect(ids(tour.current.steps)).toEqual(ids(TOUR_STEPS))
    expect(tour.current.steps).toHaveLength(11)
  })

  it('sem can_access_automations, o passo nav-automations some — e só ele', () => {
    orgState.denied = new Set(['can_access_automations'])
    const tour = renderTour()
    expect(ids(tour.current.steps)).toEqual(ids(TOUR_STEPS).filter(id => id !== 'nav-automations'))
    expect(ids(tour.current.steps)).not.toContain('nav-automations')
  })

  it('sem can_access_automations nem can_access_connections, somem os dois passos', () => {
    orgState.denied = new Set(['can_access_automations', 'can_access_connections'])
    const tour = renderTour()
    expect(ids(tour.current.steps)).toEqual(
      ids(TOUR_STEPS).filter(id => id !== 'nav-automations' && id !== 'nav-connections'),
    )
  })

  it('o "Passo X de Y" acompanha a lista filtrada: o último passo continua sendo o último', () => {
    orgState.denied = new Set(['can_access_automations'])
    const tour = renderTour()
    expect(tour.current.steps).toHaveLength(10)
    expect(tour.current.steps[tour.current.steps.length - 1].id).toBe('header-help')
  })
})

describe('filterTourSteps — regra pura de papel e permissão', () => {
  const steps = [
    syntheticStep({ id: 'todos' }),
    syntheticStep({ id: 'so-owner-admin', requiresRole: ['owner', 'admin'] }),
    syntheticStep({ id: 'precisa-billing', requiresPermission: 'can_access_billing' }),
  ]

  it('membro não vê passo restrito a owner/admin', () => {
    expect(ids(filterTourSteps(steps, 'member', () => true))).toEqual(['todos', 'precisa-billing'])
  })

  it('admin vê o passo restrito a owner/admin', () => {
    expect(ids(filterTourSteps(steps, 'admin', () => true))).toEqual(['todos', 'so-owner-admin', 'precisa-billing'])
  })

  it('pergunta a permissão exata exigida pelo passo e respeita a resposta', () => {
    const hasPermission = vi.fn((key: PermissionKey) => key !== 'can_access_billing')
    expect(ids(filterTourSteps(steps, 'owner', hasPermission))).toEqual(['todos', 'so-owner-admin'])
    expect(hasPermission).toHaveBeenCalledWith('can_access_billing')
    expect(hasPermission).toHaveBeenCalledTimes(1)
  })
})

describe('useTour — navegação entre passos', () => {
  it('start() ativa o tour no passo 0 (welcome) e não navega, porque welcome não tem routeOnEnter', async () => {
    const tour = renderTour()
    expect(tour.current.isActive).toBe(false)
    await step(() => tour.current.start())
    expect(tour.current.isActive).toBe(true)
    expect(tour.current.currentIndex).toBe(0)
    expect(tour.current.currentStep?.id).toBe('welcome')
    expect(navigateMock).not.toHaveBeenCalled()
  })

  it('start() navega para o routeOnEnter quando o 1º passo tem rota', async () => {
    stepsOverride.current = [
      syntheticStep({ id: 'primeiro', routeOnEnter: '/pipeline' }),
      syntheticStep({ id: 'segundo' }),
    ]
    const tour = renderTour()
    await step(() => tour.current.start())
    expect(navigateMock).toHaveBeenCalledTimes(1)
    expect(navigateMock).toHaveBeenCalledWith('/pipeline')
  })

  it('next() até btn-search-leads navega para /leads exatamente uma vez', async () => {
    const tour = renderTour()
    await step(() => tour.current.start())
    await step(() => tour.current.next()) // nav-dashboard
    await step(() => tour.current.next()) // nav-leads
    expect(navigateMock).not.toHaveBeenCalled()
    await step(() => tour.current.next()) // btn-search-leads
    expect(tour.current.currentStep?.id).toBe('btn-search-leads')
    expect(navigateMock).toHaveBeenCalledTimes(1)
    expect(navigateMock).toHaveBeenCalledWith('/leads')
  })

  it('prev() no passo 0 não faz nada; nos demais volta um passo', async () => {
    const tour = renderTour()
    await step(() => tour.current.start())
    await step(() => tour.current.prev())
    expect(tour.current.currentIndex).toBe(0)
    await step(() => tour.current.next())
    await step(() => tour.current.next())
    expect(tour.current.currentIndex).toBe(2)
    await step(() => tour.current.prev())
    expect(tour.current.currentIndex).toBe(1)
    expect(tour.current.currentStep?.id).toBe('nav-dashboard')
  })

  it('next()/prev() partem do passo atual de verdade, não do último render: dois cliques seguidos andam dois passos', async () => {
    // O cache avisa o componente com setTimeout(0): entre dois cliques rápidos o `current` ainda é o do render
    // anterior. Se next() usasse o índice desse render, os dois cliques iriam para o MESMO passo.
    const tour = renderTour()
    await step(() => tour.current.start())
    const { next, prev } = tour.current
    await step(() => { next(); next() })
    expect(tour.current.currentIndex).toBe(2)
    await step(() => { prev(); prev() })
    expect(tour.current.currentIndex).toBe(0)
  })

  it('next() no último passo chama complete(): grava TOUR_VERSION, desativa e não passa do fim', async () => {
    const tour = renderTour()
    await step(() => tour.current.start())
    const last = tour.current.steps.length - 1
    for (let i = 0; i < last; i++) await step(() => tour.current.next())
    expect(tour.current.currentIndex).toBe(last)
    expect(tour.current.currentStep?.id).toBe('header-help')
    expect(profile.markCompleted).not.toHaveBeenCalled()

    await step(() => tour.current.next())

    expect(profile.markCompleted).toHaveBeenCalledTimes(1)
    expect(profile.markCompleted).toHaveBeenCalledWith(TOUR_VERSION)
    expect(tour.current.isActive).toBe(false)
    expect(tour.current.currentIndex).toBe(last)
    expect(profile.markSkipped).not.toHaveBeenCalled()
  })
})

describe('useTour — pular, concluir e refazer', () => {
  it('skip() desativa e grava o pulo (sem marcar como concluído)', async () => {
    const tour = renderTour()
    await step(() => tour.current.start())
    await step(() => tour.current.skip())
    expect(tour.current.isActive).toBe(false)
    expect(profile.markSkipped).toHaveBeenCalledTimes(1)
    expect(profile.markCompleted).not.toHaveBeenCalled()
  })

  it('restart() só reinicia DEPOIS de limpar o pulo, e reinicia no passo 0', async () => {
    let releaseClearSkip: () => void = () => {}
    profile.clearSkip.mockImplementation(() => new Promise<void>(resolve => { releaseClearSkip = resolve }))
    const tour = renderTour()
    await step(() => tour.current.start())
    await step(() => tour.current.next())
    await step(() => tour.current.skip())

    let restarting: Promise<void> = Promise.resolve()
    act(() => { restarting = tour.current.restart() })
    expect(profile.clearSkip).toHaveBeenCalledTimes(1)
    await step(() => {}) // deixa qualquer aviso pendente do cache chegar: o tour continua fechado
    expect(tour.current.isActive).toBe(false) // ainda esperando o clearSkip

    await step(() => {
      releaseClearSkip()
      return restarting
    })
    expect(tour.current.isActive).toBe(true)
    expect(tour.current.currentIndex).toBe(0)
  })

  it('restart() abre o tour mesmo se limpar o pulo falhar, e devolve o erro para quem chamou', async () => {
    profile.clearSkip.mockImplementation(async () => { throw new Error('falha ao gravar') })
    const tour = renderTour()
    let caught: unknown
    await step(async () => {
      try { await tour.current.restart() } catch (err) { caught = err }
    })
    expect((caught as Error).message).toBe('falha ao gravar')
    expect(tour.current.isActive).toBe(true)
    expect(tour.current.currentIndex).toBe(0)
  })

  it('expõe isProfileError do perfil', () => {
    profile.isError = true
    const tour = renderTour()
    expect(tour.current.isProfileError).toBe(true)
  })

  it('expõe tourCompletedAt/tourSkippedAt do perfil, e null enquanto o perfil não carregou', () => {
    profile.isLoading = true
    const loading = renderTour()
    expect(loading.current.isProfileLoading).toBe(true)
    expect(loading.current.tourCompletedAt).toBeNull()
    expect(loading.current.tourSkippedAt).toBeNull()
    unmountTour()

    profile.isLoading = false
    profile.data = { tourCompletedAt: '2026-10-17T12:00:00.000Z', tourSkippedAt: null, tourVersionSeen: TOUR_VERSION }
    const loaded = renderTour()
    expect(loaded.current.isProfileLoading).toBe(false)
    expect(loaded.current.tourCompletedAt).toBe('2026-10-17T12:00:00.000Z')
    expect(loaded.current.tourSkippedAt).toBeNull()
  })
})

// App.tsx envolve as rotas num RouteErrorBoundary com key={pathname}: TODA troca de rota desmonta e remonta o
// AppLayout inteiro, TourProvider incluso — inclusive a do próprio tour (btn-search-leads tem routeOnEnter: '/leads').
// Com a sessão em useState, o tour sumia no passo 4: quem nunca tinha visto via o tour recomeçar do "Bem-vindo" 500ms
// depois, e quem clicou "Refazer o tour" (tourCompletedAt preenchido) perdia o tour de vez, sem auto-início para
// trazê-lo de volta. A sessão agora vive no cache do React Query, que fica acima do boundary (main.tsx).
describe('useTour — a sessão sobrevive à remontagem do AppLayout (troca de rota)', () => {
  const searchLeadsIndex = TOUR_STEPS.findIndex(s => s.id === 'btn-search-leads')

  async function advanceTo(tour: { current: UseTourResult }, index: number) {
    for (let i = 0; i < index; i++) await step(() => tour.current.next())
  }

  it('o tour segue no mesmo passo depois da remontagem, já no 1º render da montagem nova', async () => {
    const qc = newQueryClient()
    const before = renderTour(qc)
    await step(() => before.current.start())
    await advanceTo(before, searchLeadsIndex)
    expect(before.current.currentStep?.id).toBe('btn-search-leads')
    expect(navigateMock).toHaveBeenCalledWith('/leads') // no app, é esta navegação que remonta o AppLayout

    unmountTour()
    const after = renderTour(qc)
    // Sem nenhum flush: a montagem nova lê o cache de forma síncrona — o overlay não pisca nem some.
    expect(after.current.isActive).toBe(true)
    expect(after.current.currentIndex).toBe(searchLeadsIndex)
    expect(after.current.currentStep?.id).toBe('btn-search-leads')

    await step(() => after.current.next())
    expect(after.current.currentStep?.id).toBe(TOUR_STEPS[searchLeadsIndex + 1].id)
  })

  it('"Refazer o tour" de quem já concluiu: a remontagem do passo com rota não derruba o tour', async () => {
    profile.data = { tourCompletedAt: '2026-10-01T12:00:00.000Z', tourSkippedAt: null, tourVersionSeen: TOUR_VERSION }
    const qc = newQueryClient()
    const before = renderTour(qc)
    await step(() => before.current.restart())
    await advanceTo(before, searchLeadsIndex)

    unmountTour()
    const after = renderTour(qc)
    // tourCompletedAt continua preenchido: o TourGate da montagem nova não tem auto-início para reabrir o tour. Ele
    // só continua porque a sessão ativa sobreviveu.
    expect(after.current.tourCompletedAt).toBe('2026-10-01T12:00:00.000Z')
    expect(after.current.isActive).toBe(true)
    expect(after.current.currentStep?.id).toBe('btn-search-leads')
  })

  it('Finalizar/Pular também vale para a montagem seguinte: o tour não volta aberto', async () => {
    const qc = newQueryClient()
    const before = renderTour(qc)
    await step(() => before.current.start())
    await step(() => before.current.next())
    await step(() => before.current.skip())

    unmountTour()
    const after = renderTour(qc)
    expect(after.current.isActive).toBe(false)
  })

  it('sem a mesma QueryClient (aba nova, recarregar a página) não há sessão: começa fechado no passo 0', async () => {
    const before = renderTour(newQueryClient())
    await step(() => before.current.start())
    await advanceTo(before, searchLeadsIndex)

    unmountTour()
    const after = renderTour(newQueryClient())
    expect(after.current.isActive).toBe(false)
    expect(after.current.currentIndex).toBe(0)
  })

  it('a sessão é do usuário: outro usuário na mesma aba não herda o tour em andamento', async () => {
    const qc = newQueryClient()
    const before = renderTour(qc)
    await step(() => before.current.start())
    await advanceTo(before, 2)

    unmountTour()
    authState.user = { id: 'user-2' }
    const other = renderTour(qc)
    expect(other.current.isActive).toBe(false)
    expect(other.current.currentIndex).toBe(0)
  })
})
