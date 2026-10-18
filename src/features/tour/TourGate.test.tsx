import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation, type Location } from 'react-router-dom'

// Mesmo padrão dos outros testes de componente do projeto: sem @testing-library — react-dom/client + act.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type TermsState = 'ok' | 'notice' | 'blocking'

// Estado mutável lido pelos mocks (vi.mock é hoisted, por isso vi.hoisted). Cada teste ajusta antes de renderizar.
const { ctx, orgState } = vi.hoisted(() => ({
  ctx: {
    tourCompletedAt: null as string | null,
    tourSkippedAt: null as string | null,
    isProfileLoading: false,
    isProfileError: false,
    isActive: false,
    start: (() => {}) as () => void,
    restart: (async () => {}) as () => Promise<void>,
  },
  orgState: {
    termsState: 'ok' as 'ok' | 'notice' | 'blocking',
    needsPlan: false,
    isOverdue: false,
    org: { suspended_at: null as string | null } as { suspended_at: string | null } | null,
  },
}))
vi.mock('./TourProvider', () => ({ useTourContext: () => ctx }))
vi.mock('@/app/providers/OrgContext', () => ({ useOrg: () => orgState }))

import { TourGate } from './TourGate'

const DELAY_MS = 500

let root: Root
let container: HTMLDivElement
let entry = '/dashboard'
const current: { location: Location | null } = { location: null }

function LocationProbe() {
  current.location = useLocation()
  return null
}

/**
 * (Re)renderiza o TourGate dentro de um MemoryRouter. Chamar de novo força um re-render com o MESMO roteador (o
 * MemoryRouter guarda o histórico na 1ª montagem e ignora `initialEntries` depois) — é assim que o teste simula o
 * OrgProvider re-renderizando e trocando a identidade de `start`.
 */
function render() {
  act(() => {
    root.render(
      <MemoryRouter initialEntries={[entry]}>
        <TourGate />
        <LocationProbe />
      </MemoryRouter>,
    )
  })
}

function advance(ms: number) {
  act(() => { vi.advanceTimersByTime(ms) })
}

let start: ReturnType<typeof vi.fn<() => void>>
let restart: ReturnType<typeof vi.fn<() => Promise<void>>>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  entry = '/dashboard'
  current.location = null
  start = vi.fn<() => void>()
  restart = vi.fn<() => Promise<void>>(async () => {})
  Object.assign(ctx, {
    tourCompletedAt: null, tourSkippedAt: null, isProfileLoading: false, isProfileError: false, isActive: false,
    start, restart,
  })
  Object.assign(orgState, { termsState: 'ok' as TermsState, needsPlan: false, isOverdue: false, org: { suspended_at: null } })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

describe('TourGate — auto-início no primeiro login', () => {
  it('quem nunca viu o tour: abre sozinho depois de 500ms, uma vez só', () => {
    render()
    advance(DELAY_MS - 1)
    expect(start).not.toHaveBeenCalled()
    advance(1)
    expect(start).toHaveBeenCalledTimes(1)
    render()
    advance(5000)
    expect(start).toHaveBeenCalledTimes(1)
  })

  it('debounce: re-render com `start` de identidade nova reagenda, e só o último dispara, 500ms depois do último render', () => {
    const first = vi.fn<() => void>()
    ctx.start = first
    render()
    advance(300)

    const second = vi.fn<() => void>()
    ctx.start = second
    render() // OrgProvider re-renderizou: `start` virou outro objeto
    advance(300) // 600ms desde o 1º render, mas só 300 desde o último
    expect(first).not.toHaveBeenCalled()
    expect(second).not.toHaveBeenCalled()

    advance(200)
    expect(second).toHaveBeenCalledTimes(1)
    expect(first).not.toHaveBeenCalled()

    // A trava só liga quando o timer dispara de fato (o re-render aos 300ms não a ligou, senão `second` nunca
    // seria chamado). Depois de disparar, novos renders não agendam outro início.
    const third = vi.fn<() => void>()
    ctx.start = third
    render()
    advance(5000)
    expect(third).not.toHaveBeenCalled()
  })

  it('já concluiu ou já pulou: não abre', () => {
    ctx.tourCompletedAt = '2026-10-17T12:00:00.000Z'
    render()
    advance(5000)
    ctx.tourCompletedAt = null
    ctx.tourSkippedAt = '2026-10-17T12:00:00.000Z'
    render()
    advance(5000)
    expect(start).not.toHaveBeenCalled()
  })

  it('perfil ainda carregando: não abre', () => {
    ctx.isProfileLoading = true
    render()
    advance(5000)
    expect(start).not.toHaveBeenCalled()
  })

  it('erro ao ler o estado do tour (ex.: frontend antes da migration 611): não abre — seria um overlay que o usuário não consegue dispensar de vez', () => {
    ctx.isProfileError = true
    render()
    advance(5000)
    expect(start).not.toHaveBeenCalled()
  })

  it('modal de termos bloqueando: não abre por cima dele', () => {
    orgState.termsState = 'blocking'
    render()
    advance(5000)
    expect(start).not.toHaveBeenCalled()
  })

  it('aviso de termos (não bloqueante): abre normalmente', () => {
    orgState.termsState = 'notice'
    render()
    advance(DELAY_MS)
    expect(start).toHaveBeenCalledTimes(1)
  })
})

describe('TourGate — pagamento e rotas onde o tour não roda', () => {
  it('sem plano (todo cadastro novo cai em /billing?welcome=true): não abre na tela de pagamento', () => {
    entry = '/billing?welcome=true'
    orgState.needsPlan = true
    render()
    advance(5000)
    expect(start).not.toHaveBeenCalled()
  })

  it('pagamento em atraso: não abre', () => {
    entry = '/billing?overdue=true'
    orgState.isOverdue = true
    render()
    advance(5000)
    expect(start).not.toHaveBeenCalled()
  })

  it('assim que o pagamento libera o app, abre sozinho (o cliente vê o tour justo depois de pagar)', () => {
    entry = '/billing?welcome=true'
    orgState.needsPlan = true
    render()
    advance(5000)
    expect(start).not.toHaveBeenCalled()

    orgState.needsPlan = false
    render()
    advance(DELAY_MS)
    expect(start).toHaveBeenCalledTimes(1)
  })

  it('pagamento bloqueia DURANTE a espera de 500ms: cancela o início agendado', () => {
    render()
    advance(300)
    orgState.needsPlan = true
    render()
    advance(5000)
    expect(start).not.toHaveBeenCalled()
  })

  it('org suspensa (só /conta abre): não abre', () => {
    entry = '/conta'
    orgState.org = { suspended_at: '2026-10-01T00:00:00.000Z' }
    render()
    advance(5000)
    expect(start).not.toHaveBeenCalled()
  })

  it('rota /admin (admin de plataforma): não abre o tour da organização', () => {
    entry = '/admin/orgs'
    render()
    advance(5000)
    expect(start).not.toHaveBeenCalled()
  })
})

describe('TourGate — não reabre logo depois de Finalizar/Pular', () => {
  it('tour aberto por "Refazer o tour" e finalizado: com a gravação ainda em voo (colunas null no cache), não reabre', () => {
    ctx.isActive = true // sessão manual em andamento (o auto-início nunca disparou nesta montagem)
    render()
    advance(5000)
    expect(start).not.toHaveBeenCalled()

    ctx.isActive = false // Finalizar/Pular: isActive cai antes de o banco responder
    render()
    advance(5000)
    expect(start).not.toHaveBeenCalled()
  })

  it('tour automático pulado: também não reabre enquanto a gravação não volta', () => {
    render()
    advance(DELAY_MS)
    expect(start).toHaveBeenCalledTimes(1)
    ctx.isActive = true
    render()
    ctx.isActive = false
    render()
    advance(5000)
    expect(start).toHaveBeenCalledTimes(1)
  })
})

describe('TourGate — ?startTour=1 ("Refazer o tour" na Ajuda)', () => {
  it('reinicia o tour e tira SÓ o startTour da URL, mantendo os outros parâmetros e o hash', () => {
    ctx.tourCompletedAt = '2026-10-17T12:00:00.000Z'
    entry = '/dashboard?tab=resumo&startTour=1#kpis'
    render()
    expect(restart).toHaveBeenCalledTimes(1)
    expect(current.location?.pathname).toBe('/dashboard')
    expect(current.location?.search).toBe('?tab=resumo')
    expect(current.location?.hash).toBe('#kpis')
  })

  it('sem outros parâmetros: a URL fica limpa', () => {
    entry = '/dashboard?startTour=1'
    render()
    expect(restart).toHaveBeenCalledTimes(1)
    expect(current.location?.search).toBe('')
  })

  it('com o modal de termos bloqueando: espera, mantém o parâmetro e reinicia quando o usuário aceita', () => {
    orgState.termsState = 'blocking'
    entry = '/dashboard?startTour=1'
    render()
    expect(restart).not.toHaveBeenCalled()
    expect(current.location?.search).toBe('?startTour=1')

    orgState.termsState = 'ok'
    render()
    expect(restart).toHaveBeenCalledTimes(1)
    expect(current.location?.search).toBe('')
  })

  it('sem plano: não reinicia', () => {
    orgState.needsPlan = true
    entry = '/billing?startTour=1'
    render()
    expect(restart).not.toHaveBeenCalled()
  })

  it('tour já ativo (sessão abandonada sem Pular/Finalizar): reinicia mesmo assim, e tira o parâmetro da URL', () => {
    // isActive:true aqui não é "o tour que acabou de abrir por este mesmo clique" — é uma sessão ANTERIOR que
    // sobreviveu no cache do React Query (ex.: usuário saiu pelo Voltar do navegador sem Pular/Esc/Finalizar).
    // "Refazer o tour" tem que reiniciar do passo 1 mesmo assim, nunca resumir essa sessão velha em silêncio.
    ctx.isActive = true
    entry = '/dashboard?tab=resumo&startTour=1'
    render()
    expect(restart).toHaveBeenCalledTimes(1)
    expect(current.location?.search).toBe('?tab=resumo')
  })
})
