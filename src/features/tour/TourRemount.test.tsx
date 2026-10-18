import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, Fragment, useEffect, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation, useNavigate, type Location } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TourStep } from './tour-steps'
import type { UseTourResult } from './useTour'

// Mesmo padrão dos outros testes de componente do projeto: sem @testing-library — react-dom/client + act.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// TourProvider, TourGate e useTour são os REAIS. Ficam de fora só a leitura/gravação do perfil (banco), a organização,
// o login e o desenho do spotlight (coberto em TourSpotlight.test.tsx): aqui importa qual passo está aberto.
const { profile } = vi.hoisted(() => ({
  profile: {
    data: undefined as undefined | { tourCompletedAt: string | null; tourSkippedAt: string | null; tourVersionSeen: string | null },
    isLoading: false,
    isError: false,
    markCompleted: vi.fn<(version: string) => Promise<void>>(async () => {}),
    markSkipped: vi.fn(async () => {}),
    clearSkip: vi.fn(async () => {}),
  },
}))
vi.mock('./useTourProfile', () => ({ useTourProfile: () => profile }))
vi.mock('@/app/providers/AuthContext', () => ({ useAuth: () => ({ user: { id: 'user-1' } }) }))
vi.mock('@/app/providers/OrgContext', () => ({
  useOrg: () => ({
    currentRole: 'owner',
    hasPermission: () => true,
    termsState: 'ok',
    needsPlan: false,
    isOverdue: false,
    org: { suspended_at: null },
  }),
}))
vi.mock('./components/TourSpotlight', () => ({
  TourSpotlight: ({ step }: { step: TourStep }) => <div data-spotlight-step={step.id} />,
}))

import { TourProvider, useTourContext } from './TourProvider'
import { TourGate } from './TourGate'
import { TOUR_STEPS } from './tour-steps'

/** Mesmo efeito do RouteErrorBoundary de App.tsx (key={location.pathname}): toda troca de rota monta uma árvore nova. */
function RemountOnPathname({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()
  return <Fragment key={pathname}>{children}</Fragment>
}

const probe = {
  tour: null as UseTourResult | null,
  mounts: 0,
  location: null as Location | null,
  navigate: null as ReturnType<typeof useNavigate> | null,
}

function TourProbe() {
  probe.tour = useTourContext()
  useEffect(() => { probe.mounts++ }, [])
  return null
}

function LocationProbe() {
  probe.location = useLocation()
  return null
}

/** Expõe `navigate` pra simular, no teste, uma troca de rota real (ex.: o Voltar do navegador, ou outro clique em
 * "Refazer o tour"), fora do fluxo normal `routeOnEnter` do próprio tour. */
function NavigationProbe() {
  probe.navigate = useNavigate()
  return null
}

let root: Root
let container: HTMLDivElement

function render(entry: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => {
    root.render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[entry]}>
          <LocationProbe />
          <NavigationProbe />
          <RemountOnPathname>
            <TourProvider>
              <TourGate />
              <TourProbe />
            </TourProvider>
          </RemountOnPathname>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  })
}

/** Passo aberto na tela agora (null = nenhum overlay). */
function openStep(): string | null {
  return container.querySelector('[data-spotlight-step]')?.getAttribute('data-spotlight-step') ?? null
}

async function wait(ms: number) {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })
}

/** "Próximo" na bolha, e espera o cache avisar a árvore (setTimeout(0) do React Query). */
async function clickNext() {
  await act(async () => {
    probe.tour!.next()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

const searchLeadsIndex = TOUR_STEPS.findIndex(s => s.id === 'btn-search-leads')
/** Mais que os 500ms do auto-início do TourGate: se a montagem nova fosse reabrir o tour, já teria reaberto. */
const LONGER_THAN_AUTO_START_MS = 700

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  probe.tour = null
  probe.mounts = 0
  probe.location = null
  profile.data = { tourCompletedAt: null, tourSkippedAt: null, tourVersionSeen: null }
  profile.isLoading = false
  profile.isError = false
  profile.markCompleted.mockClear()
  profile.markSkipped.mockClear()
  profile.clearSkip.mockClear()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('Tour guiado — a troca de rota do próprio tour (passo 4 → /leads) remonta o AppLayout', () => {
  it('"Refazer o tour" de quem já concluiu: o tour continua no passo 4 depois da remontagem e vai até o fim', async () => {
    profile.data = { tourCompletedAt: '2026-10-01T12:00:00.000Z', tourSkippedAt: null, tourVersionSeen: 'v1' }
    render('/dashboard?startTour=1')
    await wait(20)
    expect(profile.clearSkip).toHaveBeenCalledTimes(1)
    expect(openStep()).toBe('welcome')
    expect(probe.location?.search).toBe('')
    expect(probe.mounts).toBe(1) // tirar o ?startTour=1 não troca o pathname: sem remontagem

    for (let i = 0; i < searchLeadsIndex; i++) await clickNext()
    expect(probe.location?.pathname).toBe('/leads')
    expect(probe.mounts).toBe(2) // remontou de verdade
    expect(openStep()).toBe('btn-search-leads')

    // Quem já concluiu não tem auto-início: se a sessão tivesse se perdido, o tour não voltaria nunca mais.
    await wait(LONGER_THAN_AUTO_START_MS)
    expect(openStep()).toBe('btn-search-leads')

    for (let i = searchLeadsIndex; i < TOUR_STEPS.length; i++) await clickNext()
    expect(openStep()).toBeNull()
    expect(profile.markCompleted).toHaveBeenCalledTimes(1)
  })

  it('primeiro tour de conta nova: não some no passo 4 nem recomeça do "Bem-vindo"', async () => {
    render('/dashboard')
    await wait(LONGER_THAN_AUTO_START_MS) // auto-início do TourGate
    expect(openStep()).toBe('welcome')

    for (let i = 0; i < searchLeadsIndex; i++) await clickNext()
    expect(probe.mounts).toBe(2)
    expect(openStep()).toBe('btn-search-leads')

    await wait(LONGER_THAN_AUTO_START_MS)
    expect(openStep()).toBe('btn-search-leads')
    expect(probe.tour?.currentIndex).toBe(searchLeadsIndex)
  })
})

describe('Tour guiado — "Refazer o tour" nunca resume uma sessão abandonada', () => {
  it('sessão presa num passo > 0 (abandono pelo Voltar do navegador, sem Pular/Finalizar): startTour=1 reinicia do passo 1, não resume o passo travado', async () => {
    render('/dashboard')
    await wait(LONGER_THAN_AUTO_START_MS) // auto-início
    expect(openStep()).toBe('welcome')

    // Avança 2 passos sem rota própria (nav-dashboard, nav-leads — routeOnEnter só aparece no passo 3): fica com
    // uma sessão em andamento, nunca finalizada nem pulada.
    await clickNext()
    await clickNext()
    expect(probe.tour?.currentIndex).toBe(2)
    expect(openStep()).toBe('nav-leads')

    // Abandono real: o usuário sai da área do tour pelo Voltar do navegador, sem chamar Pular/Esc/Finalizar —
    // isActive continua `true` no cache do React Query, com currentIndex travado em 2. Trocar de pathname aqui
    // remonta o AppLayout (o mesmo efeito do RouteErrorBoundary key={pathname} de App.tsx, reproduzido por
    // RemountOnPathname), igual a uma navegação real pra fora do tour.
    act(() => { probe.navigate!('/outra-pagina') })
    await wait(20)
    // A sessão stale sobrevive à remontagem (fix anterior desta mesma rodada) — isso por si só está correto; o bug
    // é o que acontece a seguir.
    expect(probe.tour?.isActive).toBe(true)
    expect(probe.tour?.currentIndex).toBe(2)

    // O usuário clica em "Refazer o tour" de novo (?startTour=1), numa montagem NOVA do AppLayout — mesmo com a
    // sessão antiga ainda isActive:true e currentIndex:2 no cache, o tour tem que reiniciar do passo 1, nunca
    // resumir o passo 2 travado (era exatamente isso que o guard `if (!isActive)` antigo quebrava).
    act(() => { probe.navigate!('/dashboard?startTour=1') })
    await wait(20)
    expect(profile.clearSkip).toHaveBeenCalled()
    expect(openStep()).toBe('welcome')
    expect(probe.tour?.currentIndex).toBe(0)
    expect(probe.location?.search).toBe('') // o parâmetro startTour some da URL depois de consumido
  })
})
