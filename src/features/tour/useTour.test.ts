import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Rocket } from '@phosphor-icons/react'
import type { PermissionKey } from '@/shared/types/database'
import type { TourStep } from './tour-steps'

// Harness mínimo de "renderHook" — @testing-library/react não é dependência deste projeto (mesmo padrão de
// useTourProfile.test.ts). Sem JSX de propósito, para o arquivo continuar .ts como pede o plano.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Estado mutável lido pelos mocks (vi.mock é hoisted, por isso vi.hoisted).
const { orgState, navigateMock, profile, stepsOverride } = vi.hoisted(() => ({
  orgState: { role: 'owner' as 'owner' | 'admin' | 'member', denied: new Set<string>() },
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

function renderTour(): { current: UseTourResult } {
  const result = {} as { current: UseTourResult }
  function TestComponent() {
    result.current = useTour()
    return null
  }
  act(() => {
    root = createRoot(document.createElement('div'))
    root.render(React.createElement(TestComponent))
  })
  return result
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
  act(() => root?.unmount())
  root = undefined
})

describe('useTour — quais passos o usuário vê', () => {
  it('com todas as permissões, vê os 10 passos na ordem de TOUR_STEPS', () => {
    const tour = renderTour()
    expect(ids(tour.current.steps)).toEqual(ids(TOUR_STEPS))
    expect(tour.current.steps).toHaveLength(10)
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
    expect(tour.current.steps).toHaveLength(9)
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
  it('start() ativa o tour no passo 0 (welcome) e não navega, porque welcome não tem routeOnEnter', () => {
    const tour = renderTour()
    expect(tour.current.isActive).toBe(false)
    act(() => tour.current.start())
    expect(tour.current.isActive).toBe(true)
    expect(tour.current.currentIndex).toBe(0)
    expect(tour.current.currentStep?.id).toBe('welcome')
    expect(navigateMock).not.toHaveBeenCalled()
  })

  it('start() navega para o routeOnEnter quando o 1º passo tem rota', () => {
    stepsOverride.current = [
      syntheticStep({ id: 'primeiro', routeOnEnter: '/pipeline' }),
      syntheticStep({ id: 'segundo' }),
    ]
    const tour = renderTour()
    act(() => tour.current.start())
    expect(navigateMock).toHaveBeenCalledTimes(1)
    expect(navigateMock).toHaveBeenCalledWith('/pipeline')
  })

  it('next() até btn-search-leads navega para /leads exatamente uma vez', () => {
    const tour = renderTour()
    act(() => tour.current.start())
    act(() => tour.current.next()) // nav-dashboard
    act(() => tour.current.next()) // nav-leads
    expect(navigateMock).not.toHaveBeenCalled()
    act(() => tour.current.next()) // btn-search-leads
    expect(tour.current.currentStep?.id).toBe('btn-search-leads')
    expect(navigateMock).toHaveBeenCalledTimes(1)
    expect(navigateMock).toHaveBeenCalledWith('/leads')
  })

  it('prev() no passo 0 não faz nada; nos demais volta um passo', () => {
    const tour = renderTour()
    act(() => tour.current.start())
    act(() => tour.current.prev())
    expect(tour.current.currentIndex).toBe(0)
    act(() => tour.current.next())
    act(() => tour.current.next())
    expect(tour.current.currentIndex).toBe(2)
    act(() => tour.current.prev())
    expect(tour.current.currentIndex).toBe(1)
    expect(tour.current.currentStep?.id).toBe('nav-dashboard')
  })

  it('next() no último passo chama complete(): grava TOUR_VERSION, desativa e não passa do fim', async () => {
    const tour = renderTour()
    act(() => tour.current.start())
    const last = tour.current.steps.length - 1
    for (let i = 0; i < last; i++) act(() => tour.current.next())
    expect(tour.current.currentIndex).toBe(last)
    expect(tour.current.currentStep?.id).toBe('header-help')
    expect(profile.markCompleted).not.toHaveBeenCalled()

    await act(async () => { tour.current.next() })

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
    act(() => tour.current.start())
    await act(async () => { await tour.current.skip() })
    expect(tour.current.isActive).toBe(false)
    expect(profile.markSkipped).toHaveBeenCalledTimes(1)
    expect(profile.markCompleted).not.toHaveBeenCalled()
  })

  it('restart() só reinicia DEPOIS de limpar o pulo, e reinicia no passo 0', async () => {
    let releaseClearSkip: () => void = () => {}
    profile.clearSkip.mockImplementation(() => new Promise<void>(resolve => { releaseClearSkip = resolve }))
    const tour = renderTour()
    act(() => tour.current.start())
    act(() => tour.current.next())
    await act(async () => { await tour.current.skip() })

    let restarting: Promise<void> = Promise.resolve()
    act(() => { restarting = tour.current.restart() })
    expect(profile.clearSkip).toHaveBeenCalledTimes(1)
    expect(tour.current.isActive).toBe(false) // ainda esperando o clearSkip

    await act(async () => {
      releaseClearSkip()
      await restarting
    })
    expect(tour.current.isActive).toBe(true)
    expect(tour.current.currentIndex).toBe(0)
  })

  it('restart() abre o tour mesmo se limpar o pulo falhar, e devolve o erro para quem chamou', async () => {
    profile.clearSkip.mockImplementation(async () => { throw new Error('falha ao gravar') })
    const tour = renderTour()
    let caught: unknown
    await act(async () => {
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
    act(() => root?.unmount())

    profile.isLoading = false
    profile.data = { tourCompletedAt: '2026-10-17T12:00:00.000Z', tourSkippedAt: null, tourVersionSeen: TOUR_VERSION }
    const loaded = renderTour()
    expect(loaded.current.isProfileLoading).toBe(false)
    expect(loaded.current.tourCompletedAt).toBe('2026-10-17T12:00:00.000Z')
    expect(loaded.current.tourSkippedAt).toBeNull()
  })
})
