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
const { authState, profileData, updateCalls, updateEqMock, selectEqMock } = vi.hoisted(() => ({
  authState: { user: null as { id: string } | null },
  profileData: { current: null as Record<string, string | null> | null },
  updateCalls: [] as Array<Record<string, string | null>>,
  updateEqMock: vi.fn(() => Promise.resolve({ data: null, error: null })),
  selectEqMock: vi.fn(() => ({
    single: () => Promise.resolve({ data: profileData.current }),
  })),
}))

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
  updateCalls.length = 0
  selectEqMock.mockClear()
  updateEqMock.mockClear()
})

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
