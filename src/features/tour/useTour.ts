import { useState, useMemo, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { useOrg } from '@/app/providers/OrgContext'
import type { OrgRole, PermissionKey } from '@/shared/types/database'
import { useTourProfile } from './useTourProfile'
import { TOUR_STEPS, TOUR_VERSION, type TourStep } from './tour-steps'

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
  const tourProfile = useTourProfile()
  const navigate = useNavigate()
  const [currentIndex, setCurrentIndex] = useState(0)
  const [isActive, setIsActive] = useState(false)

  const steps = useMemo<TourStep[]>(
    () => filterTourSteps(TOUR_STEPS, currentRole, hasPermission),
    [currentRole, hasPermission],
  )

  const goTo = useCallback((index: number) => {
    setCurrentIndex(index)
    const step = steps[index]
    if (step?.routeOnEnter) navigate(step.routeOnEnter)
  }, [steps, navigate])

  const start = useCallback(() => { setIsActive(true); goTo(0) }, [goTo])

  const complete = useCallback(async () => {
    setIsActive(false)
    await tourProfile.markCompleted(TOUR_VERSION)
  }, [tourProfile])

  const next = useCallback(() => {
    if (currentIndex + 1 >= steps.length) { void complete(); return }
    goTo(currentIndex + 1)
  }, [currentIndex, steps.length, goTo, complete])

  const prev = useCallback(() => {
    if (currentIndex === 0) return
    goTo(currentIndex - 1)
  }, [currentIndex, goTo])

  const skip = useCallback(async () => {
    setIsActive(false)
    await tourProfile.markSkipped()
  }, [tourProfile])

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
