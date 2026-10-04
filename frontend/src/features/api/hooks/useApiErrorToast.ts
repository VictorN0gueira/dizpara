import { useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { ApiRpcError, errorMessage } from '../lib/apiRpc'

const PLAN_LIMIT_TOAST_MS = 9000

// Diálogo modal aberto do Radix põe `pointer-events: none` no <body> e o toast herdaria
// isso (o atalho "Ver planos" ficaria sem clique). O toast reabilita o próprio ponteiro.
const CLICKABLE = { pointerEvents: 'auto' } as const

/**
 * Toast de erro das RPCs da API. A mensagem já vem em português do banco (ou é a
 * genérica segura). Estouro de limite do plano ganha o atalho "Ver planos".
 */
export function useApiErrorToast(): (error: unknown) => void {
  const navigate = useNavigate()
  return useCallback(
    (error: unknown) => {
      const message = errorMessage(error)
      if (error instanceof ApiRpcError && error.isPlanLimit) {
        toast.error(message, {
          duration: PLAN_LIMIT_TOAST_MS,
          style: CLICKABLE,
          action: { label: 'Ver planos', onClick: () => navigate('/billing') },
        })
        return
      }
      toast.error(message, { style: CLICKABLE })
    },
    [navigate],
  )
}
