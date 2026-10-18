import { useMemo, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/app/providers/AuthContext'
import { useOrg } from '@/app/providers/OrgContext'
import type { OrgRole, PermissionKey } from '@/shared/types/database'
import { useTourProfile } from './useTourProfile'
import { TOUR_STEPS, TOUR_VERSION, type TourStep } from './tour-steps'

/** Sessão do tour nesta aba: se está aberto e em qual passo. */
interface TourSession {
  isActive: boolean
  currentIndex: number
}

const IDLE_SESSION: TourSession = { isActive: false, currentIndex: 0 }

/**
 * Passos que este usuário pode ver: some quem exige um papel que ele não tem ou uma permissão
 * granular negada (ex.: membro sem `can_access_automations` não vê o passo de Automações, já que
 * o item nem aparece no menu dele). Função pura, exportada para teste.
 */
export function filterTourSteps(
  steps: readonly TourStep[],
  role: OrgRole,
  hasPermission: (key: PermissionKey) => boolean,
): TourStep[] {
  return steps.filter(s => {
    if (s.requiresRole && !s.requiresRole.includes(role)) return false
    if (s.requiresPermission && !hasPermission(s.requiresPermission)) return false
    return true
  })
}

export interface UseTourResult {
  isActive: boolean
  currentIndex: number
  steps: TourStep[]
  currentStep: TourStep | undefined
  tourCompletedAt: string | null
  tourSkippedAt: string | null
  isProfileLoading: boolean
  /** A leitura do estado do tour falhou: o TourGate trata como "ainda não sei" e não inicia nada sozinho. */
  isProfileError: boolean
  start: () => void
  next: () => void
  prev: () => void
  skip: () => Promise<void>
  complete: () => Promise<void>
  restart: () => Promise<void>
}

export function useTour(): UseTourResult {
  const { currentRole, hasPermission } = useOrg()
  const { user } = useAuth()
  const tourProfile = useTourProfile()
  const navigate = useNavigate()
  const qc = useQueryClient()

  // A sessão NÃO pode ficar em useState: o RouteErrorBoundary de App.tsx tem key={pathname}, então toda troca de rota
  // desmonta e remonta o AppLayout (e este hook), inclusive a do próprio tour (btn-search-leads navega para /leads).
  // Em useState o tour sumia no passo 4 — e, para quem abriu por "Refazer o tour" (tourCompletedAt preenchido), não
  // voltava mais, porque o TourGate da montagem nova não tem auto-início para essa pessoa. O cache do React Query fica
  // ACIMA do boundary (QueryClientProvider em main.tsx) e sobrevive à remontagem; a montagem nova lê a sessão de forma
  // síncrona já no 1º render. A chave leva o id do usuário (outro login na mesma aba não herda o tour em andamento) e
  // o logout limpa o cache inteiro (AuthContext/OrgContext). Não é dado de servidor: nunca busca nada (enabled: false,
  // initialData) e só muda por setQueryData.
  const sessionKey = useMemo(() => ['tour-session', user?.id] as const, [user?.id])
  const { data: session } = useQuery<TourSession>({
    queryKey: sessionKey,
    queryFn: () => qc.getQueryData<TourSession>(sessionKey) ?? IDLE_SESSION,
    initialData: IDLE_SESSION,
    enabled: false,
    staleTime: Infinity,
    gcTime: Infinity,
  })
  const { isActive, currentIndex } = session

  // O React Query avisa o componente da mudança no cache com setTimeout(0): até lá, `currentIndex` deste render está
  // velho. As ações leem e escrevem o cache direto, para dois cliques seguidos em "Próximo" andarem dois passos.
  const readSession = useCallback(
    () => qc.getQueryData<TourSession>(sessionKey) ?? IDLE_SESSION,
    [qc, sessionKey],
  )
  const patchSession = useCallback((patch: Partial<TourSession>) => {
    qc.setQueryData<TourSession>(sessionKey, old => ({ ...(old ?? IDLE_SESSION), ...patch }))
  }, [qc, sessionKey])

  const steps = useMemo<TourStep[]>(
    () => filterTourSteps(TOUR_STEPS, currentRole, hasPermission),
    [currentRole, hasPermission],
  )

  // Grava o passo ANTES de navegar: a navegação remonta o AppLayout, e a montagem nova precisa já achar o passo novo.
  const goTo = useCallback((index: number, extra: Partial<TourSession> = {}) => {
    patchSession({ ...extra, currentIndex: index })
    const step = steps[index]
    if (step?.routeOnEnter) navigate(step.routeOnEnter)
  }, [steps, navigate, patchSession])

  const start = useCallback(() => { goTo(0, { isActive: true }) }, [goTo])

  const complete = useCallback(async () => {
    patchSession({ isActive: false })
    await tourProfile.markCompleted(TOUR_VERSION)
  }, [patchSession, tourProfile])

  const next = useCallback(() => {
    const index = readSession().currentIndex
    if (index + 1 >= steps.length) { void complete(); return }
    goTo(index + 1)
  }, [readSession, steps.length, goTo, complete])

  const prev = useCallback(() => {
    const index = readSession().currentIndex
    if (index === 0) return
    goTo(index - 1)
  }, [readSession, goTo])

  const skip = useCallback(async () => {
    patchSession({ isActive: false })
    await tourProfile.markSkipped()
  }, [patchSession, tourProfile])

  const restart = useCallback(async () => {
    try {
      await tourProfile.clearSkip()
    } finally {
      // "Refazer o tour" é pedido explícito do usuário: o tour abre mesmo se a gravação falhar. O erro continua
      // subindo para quem chamou (useTourProfile lança em vez de fingir sucesso).
      start()
    }
  }, [tourProfile, start])

  return {
    isActive,
    currentIndex,
    steps,
    currentStep: steps[currentIndex],
    tourCompletedAt: tourProfile.data?.tourCompletedAt ?? null,
    tourSkippedAt: tourProfile.data?.tourSkippedAt ?? null,
    isProfileLoading: tourProfile.isLoading,
    isProfileError: tourProfile.isError,
    start,
    next,
    prev,
    skip,
    complete,
    restart,
  }
}
