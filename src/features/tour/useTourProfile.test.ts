import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

// Harness mínimo de "renderHook" -- confirmado por grep que
// @testing-library/react NÃO é dependência deste projeto. Segue o mesmo
// padrão de src/features/campaigns/lib/useMetaMessageState.test.ts, com o
// acréscimo de um QueryClientProvider porque este hook (diferente daquele)
// usa useQuery/useQueryClient de verdade.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function renderHook<T>(hook: () => T, qc: QueryClient): { result: { current: T } } {
  const result = {} as { current: T }
  function TestComponent() {
    result.current = hook()
    return null
  }
  const container = document.createElement('div')
  let root: Root | undefined
  act(() => {
    root = createRoot(container)
    root!.render(
      React.createElement(QueryClientProvider, { client: qc }, React.createElement(TestComponent)),
    )
  })
  void root
  return { result }
}

// Estado mutável capturado pelos mocks hoisted -- cada teste ajusta
// authState.user/profileData antes de renderizar e inspeciona updateCalls
// depois. vi.mock(...) é hoisted para o topo do módulo, então o estado
// precisa vir de vi.hoisted() pra não virar "Cannot access before
// initialization".
const { authState, profileData, selectError, selectGate, updateCalls, updateEqMock, selectEqMock } = vi.hoisted(() => {
  const profileData = { current: null as Record<string, string | null> | null }
  const selectError = { current: null as { message: string } | null }
  // Quando preenchido, a leitura fica "em voo" até a promise resolver — e devolve o banco como estava no INÍCIO da
  // leitura (fotografia tirada na chamada), como uma leitura de verdade que cruzou com uma gravação.
  const selectGate = { current: null as Promise<void> | null }
  return {
    authState: { user: null as { id: string } | null },
    profileData,
    selectError,
    selectGate,
    updateCalls: [] as Array<Record<string, string | null>>,
    updateEqMock: vi.fn(() => Promise.resolve({ data: null, error: null as { message: string } | null })),
    // Mesmo formato do PostgREST: `data` e `error` são mutuamente exclusivos.
    selectEqMock: vi.fn(() => ({
      single: () => {
        const snapshot = selectError.current
          ? { data: null, error: selectError.current }
          : { data: profileData.current ? { ...profileData.current } : null, error: null }
        return selectGate.current ? selectGate.current.then(() => snapshot) : Promise.resolve(snapshot)
      },
    })),
  }
})

vi.mock('@/app/providers/AuthContext', () => ({
  useAuth: () => ({ user: authState.user }),
}))

vi.mock('@/shared/lib/supabase', () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: selectEqMock,
      }),
      update: (patch: Record<string, string | null>) => {
        updateCalls.push(patch)
        return { eq: updateEqMock }
      },
    }),
  },
}))

import { useTourProfile, type TourProfileData } from './useTourProfile'

function newQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}

type WriteResult = { data: null; error: { message: string } | null }

beforeEach(() => {
  authState.user = null
  profileData.current = null
  selectError.current = null
  selectGate.current = null
  updateCalls.length = 0
  selectEqMock.mockClear()
  updateEqMock.mockReset()
  updateEqMock.mockImplementation(() => Promise.resolve({ data: null, error: null }))
})

/** Deixa a queryFn (assíncrona) terminar e o React Query publicar o resultado. */
async function flushQuery() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0))
  })
}

describe('useTourProfile', () => {
  it('data fica undefined e a query não dispara quando user é undefined (enabled: false)', () => {
    authState.user = null
    const { result } = renderHook(() => useTourProfile(), newQueryClient())
    expect(result.current.data).toBeUndefined()
    expect(result.current.isLoading).toBe(false)
    // Sem user, a queryFn nunca chega a rodar -- confirma que enabled:false
    // de fato impediu o fetch, não só que o dado "parece" ausente.
    expect(selectEqMock).not.toHaveBeenCalled()
  })

  it('markCompleted(version) grava tour_completed_at preenchido e tour_version_seen na mesma chamada de update', async () => {
    authState.user = { id: 'user-1' }
    profileData.current = { tour_completed_at: null, tour_skipped_at: null, tour_version_seen: null }
    const { result } = renderHook(() => useTourProfile(), newQueryClient())

    await act(async () => {
      await result.current.markCompleted('v1')
    })

    expect(updateCalls).toHaveLength(1)
    const patch = updateCalls[0]
    expect(patch.tour_version_seen).toBe('v1')
    expect(typeof patch.tour_completed_at).toBe('string')
    expect(new Date(patch.tour_completed_at as string).toString()).not.toBe('Invalid Date')
    // markCompleted não pode tocar em tour_skipped_at -- isso é job do
    // markSkipped/clearSkip, não dele.
    expect(patch.tour_skipped_at).toBeUndefined()
    expect(updateEqMock).toHaveBeenCalledWith('id', 'user-1')
  })

  it('markSkipped() grava tour_skipped_at preenchido', async () => {
    authState.user = { id: 'user-2' }
    profileData.current = { tour_completed_at: null, tour_skipped_at: null, tour_version_seen: null }
    const { result } = renderHook(() => useTourProfile(), newQueryClient())

    await act(async () => {
      await result.current.markSkipped()
    })

    expect(updateCalls).toHaveLength(1)
    const patch = updateCalls[0]
    expect(typeof patch.tour_skipped_at).toBe('string')
    expect(new Date(patch.tour_skipped_at as string).toString()).not.toBe('Invalid Date')
    expect(patch.tour_completed_at).toBeUndefined()
    expect(updateEqMock).toHaveBeenCalledWith('id', 'user-2')
  })

  it('lê as 3 colunas do perfil quando a leitura dá certo', async () => {
    authState.user = { id: 'user-4' }
    profileData.current = { tour_completed_at: '2026-10-17T12:00:00.000Z', tour_skipped_at: null, tour_version_seen: 'v1' }
    const { result } = renderHook(() => useTourProfile(), newQueryClient())
    await flushQuery()
    expect(result.current.isError).toBe(false)
    expect(result.current.data).toEqual({ tourCompletedAt: '2026-10-17T12:00:00.000Z', tourSkippedAt: null, tourVersionSeen: 'v1' })
  })

  it('erro na leitura vira isError (NUNCA data null, que o TourGate leria como "nunca viu o tour")', async () => {
    authState.user = { id: 'user-5' }
    // Ex.: frontend no ar antes da migration 611 — o PostgREST recusa a coluna inexistente.
    selectError.current = { message: 'column profiles.tour_completed_at does not exist' }
    const { result } = renderHook(() => useTourProfile(), newQueryClient())
    await flushQuery()
    expect(result.current.isError).toBe(true)
    expect(result.current.isLoading).toBe(false)
    expect(result.current.data).toBeUndefined()
  })

  it('erro na gravação é lançado para quem chamou, sem fingir sucesso', async () => {
    authState.user = { id: 'user-6' }
    profileData.current = { tour_completed_at: null, tour_skipped_at: null, tour_version_seen: null }
    updateEqMock.mockImplementation(() => Promise.resolve({ data: null, error: { message: 'permission denied' } }))
    const { result } = renderHook(() => useTourProfile(), newQueryClient())

    let caught: unknown
    await act(async () => {
      try { await result.current.markSkipped() } catch (err) { caught = err }
    })
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toContain('permission denied')
  })

  it('clearSkip() grava tour_skipped_at como null explícito', async () => {
    authState.user = { id: 'user-3' }
    profileData.current = { tour_completed_at: null, tour_skipped_at: new Date().toISOString(), tour_version_seen: null }
    const { result } = renderHook(() => useTourProfile(), newQueryClient())

    await act(async () => {
      await result.current.clearSkip()
    })

    expect(updateCalls).toHaveLength(1)
    expect(updateCalls[0]).toEqual({ tour_skipped_at: null })
    expect(updateEqMock).toHaveBeenCalledWith('id', 'user-3')
  })
})

// Toda troca de rota remonta o AppLayout (RouteErrorBoundary com key={pathname} em App.tsx) e o TourGate novo lê
// ESTE cache. Se "Finalizar"/"Pular" só chegassem ao cache pelo refetch do invalidate, uma navegação no meio da ida e
// volta ao banco mostraria as duas colunas null ao TourGate novo, e o tour reabriria sozinho.
describe('useTourProfile — gravação otimista no cache', () => {
  it('markCompleted escreve no cache NA HORA, antes de a gravação no banco responder', async () => {
    authState.user = { id: 'user-7' }
    profileData.current = { tour_completed_at: null, tour_skipped_at: null, tour_version_seen: null }
    const qc = newQueryClient()
    const { result } = renderHook(() => useTourProfile(), qc)
    await flushQuery()
    expect(result.current.data?.tourCompletedAt).toBeNull()

    const write = deferred<WriteResult>()
    updateEqMock.mockImplementation(() => write.promise)
    let pending: Promise<void> = Promise.resolve()
    act(() => { pending = result.current.markCompleted('v1') }) // sem esperar a gravação

    const cached = qc.getQueryData<TourProfileData>(['tour-profile', 'user-7'])
    expect(updateEqMock).toHaveBeenCalledTimes(1) // a gravação saiu e ainda não voltou
    expect(cached?.tourCompletedAt).toEqual(expect.any(String))
    expect(cached?.tourVersionSeen).toBe('v1')
    expect(cached?.tourSkippedAt).toBeNull()

    // O banco confirma: o refetch do invalidate traz o mesmo valor, agora vindo do servidor.
    profileData.current = { tour_completed_at: cached!.tourCompletedAt, tour_skipped_at: null, tour_version_seen: 'v1' }
    await act(async () => {
      write.resolve({ data: null, error: null })
      await pending
    })
    await flushQuery()
    expect(result.current.data).toEqual({ tourCompletedAt: cached!.tourCompletedAt, tourSkippedAt: null, tourVersionSeen: 'v1' })
  })

  it('leitura em voo com o valor de antes NÃO desfaz o otimista (Pular durante um refetch da remontagem)', async () => {
    authState.user = { id: 'user-8' }
    profileData.current = { tour_completed_at: null, tour_skipped_at: null, tour_version_seen: null }
    const qc = newQueryClient()
    const key = ['tour-profile', 'user-8']
    const { result } = renderHook(() => useTourProfile(), qc)
    await flushQuery()

    // Refetch em voo que já leu o banco ANTES do pulo (colunas null).
    let releaseRead: () => void = () => {}
    selectGate.current = new Promise<void>(resolve => { releaseRead = resolve })
    act(() => { void qc.refetchQueries({ queryKey: key }) })
    expect(qc.getQueryState(key)?.fetchStatus).toBe('fetching')

    const write = deferred<WriteResult>()
    updateEqMock.mockImplementation(() => write.promise)
    let pending: Promise<void> = Promise.resolve()
    act(() => { pending = result.current.markSkipped() })
    const skippedAt = qc.getQueryData<TourProfileData>(key)?.tourSkippedAt
    expect(skippedAt).toEqual(expect.any(String))

    // A leitura velha chega depois do otimista: não pode trazer as colunas null de volta.
    await act(async () => { releaseRead() })
    await flushQuery()
    expect(qc.getQueryData<TourProfileData>(key)?.tourSkippedAt).toBe(skippedAt)

    selectGate.current = null
    profileData.current = { tour_completed_at: null, tour_skipped_at: skippedAt as string, tour_version_seen: null }
    await act(async () => {
      write.resolve({ data: null, error: null })
      await pending
    })
    await flushQuery()
    expect(qc.getQueryData<TourProfileData>(key)?.tourSkippedAt).toBe(skippedAt)
  })

  it('falha na gravação: desfaz o otimista, relê o banco e o erro sobe para quem chamou', async () => {
    authState.user = { id: 'user-9' }
    profileData.current = { tour_completed_at: null, tour_skipped_at: null, tour_version_seen: null }
    const qc = newQueryClient()
    const key = ['tour-profile', 'user-9']
    const { result } = renderHook(() => useTourProfile(), qc)
    await flushQuery()
    const readsBefore = selectEqMock.mock.calls.length

    const write = deferred<WriteResult>()
    updateEqMock.mockImplementation(() => write.promise)
    let pending: Promise<void> = Promise.resolve()
    act(() => { pending = result.current.markSkipped() })
    expect(qc.getQueryData<TourProfileData>(key)?.tourSkippedAt).toEqual(expect.any(String))

    // A releitura do banco fica em voo: o que o cache mostra até ela voltar vem SÓ do desfazer do otimista.
    let releaseRead: () => void = () => {}
    selectGate.current = new Promise<void>(resolve => { releaseRead = resolve })
    let caught: unknown
    await act(async () => {
      write.resolve({ data: null, error: { message: 'permission denied' } })
      try { await pending } catch (err) { caught = err }
    })
    expect((caught as Error).message).toContain('permission denied')
    expect(selectEqMock.mock.calls.length).toBeGreaterThan(readsBefore) // relendo a verdade do servidor
    expect(qc.getQueryState(key)?.fetchStatus).toBe('fetching')
    expect(qc.getQueryData<TourProfileData>(key)?.tourSkippedAt).toBeNull()

    await act(async () => { releaseRead() })
    await flushQuery()
    expect(qc.getQueryData<TourProfileData>(key)?.tourSkippedAt).toBeNull()
  })

  it('perfil ainda não carregado (1ª leitura em voo): não inventa um perfil parcial nem cancela a leitura', async () => {
    authState.user = { id: 'user-10' }
    profileData.current = { tour_completed_at: '2026-10-01T00:00:00.000Z', tour_skipped_at: null, tour_version_seen: 'v1' }
    let releaseRead: () => void = () => {}
    selectGate.current = new Promise<void>(resolve => { releaseRead = resolve })
    const qc = newQueryClient()
    const key = ['tour-profile', 'user-10']
    const { result } = renderHook(() => useTourProfile(), qc)
    expect(qc.getQueryState(key)?.fetchStatus).toBe('fetching')

    let pending: Promise<void> = Promise.resolve()
    act(() => { pending = result.current.clearSkip() })
    expect(qc.getQueryData(key)).toBeUndefined()
    expect(qc.getQueryState(key)?.fetchStatus).toBe('fetching')

    await act(async () => {
      releaseRead()
      await pending
    })
    await flushQuery()
    // A leitura original seguiu até o fim: o perfil completo (com o tour já concluído) chegou ao cache.
    expect(qc.getQueryData<TourProfileData>(key)?.tourCompletedAt).toBe('2026-10-01T00:00:00.000Z')
  })
})
