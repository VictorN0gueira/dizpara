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
const { authState, profileData, selectError, updateCalls, updateEqMock, selectEqMock } = vi.hoisted(() => {
  const profileData = { current: null as Record<string, string | null> | null }
  const selectError = { current: null as { message: string } | null }
  return {
    authState: { user: null as { id: string } | null },
    profileData,
    selectError,
    updateCalls: [] as Array<Record<string, string | null>>,
    updateEqMock: vi.fn(() => Promise.resolve({ data: null, error: null as { message: string } | null })),
    // Mesmo formato do PostgREST: `data` e `error` são mutuamente exclusivos.
    selectEqMock: vi.fn(() => ({
      single: () => Promise.resolve(
        selectError.current ? { data: null, error: selectError.current } : { data: profileData.current, error: null },
      ),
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

import { useTourProfile } from './useTourProfile'

function newQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

beforeEach(() => {
  authState.user = null
  profileData.current = null
  selectError.current = null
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
