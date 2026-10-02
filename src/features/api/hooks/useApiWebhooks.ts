import { useCallback } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useOrg } from '@/app/providers/OrgContext'
import { apiRpc, type UpdateWebhookInput } from '../lib/apiRpc'
import type { CreatedWebhook, RotatedSecret, WebhookEndpoint } from '../lib/apiSchemas'
import { useApiErrorToast } from './useApiErrorToast'
import { useEphemeralAction } from './useEphemeralAction'

const webhooksKey = (orgId: string | undefined) => ['api-webhooks', orgId] as const

/**
 * Endpoints de webhook. As RPCs exigem owner/admin: para outros perfis a query fica
 * desligada (`enabled`) em vez de falhar com "sem permissão" na cara do usuário.
 */
export function useApiWebhooks(enabled: boolean) {
  const { org } = useOrg()
  return useQuery<WebhookEndpoint[]>({
    queryKey: webhooksKey(org?.id),
    queryFn: () => apiRpc.listWebhooks(),
    enabled: enabled && !!org?.id,
    staleTime: 15_000,
  })
}

function useRefreshWebhooks() {
  const { org } = useOrg()
  const qc = useQueryClient()
  return useCallback(() => qc.invalidateQueries({ queryKey: webhooksKey(org?.id) }), [qc, org?.id])
}

/** Registra o endpoint. O segredo `whsec_...` volta só na promessa de `run`, fora do cache. */
export function useCreateWebhook() {
  const refresh = useRefreshWebhooks()
  const action = useCallback(
    (input: { name: string; url: string; events: readonly string[] }) => apiRpc.createWebhook(input),
    [],
  )
  return useEphemeralAction<{ name: string; url: string; events: readonly string[] }, CreatedWebhook>(action, refresh)
}

/** Gira o segredo (o antigo deixa de valer na hora). O novo volta só na promessa de `run`. */
export function useRotateWebhookSecret() {
  const refresh = useRefreshWebhooks()
  const action = useCallback((endpointId: string) => apiRpc.rotateWebhookSecret(endpointId), [])
  return useEphemeralAction<string, RotatedSecret>(action, refresh)
}

/** Editar, pausar e reativar (todos passam por update_api_webhook_endpoint). */
export function useUpdateWebhook(successMessage: string) {
  const refresh = useRefreshWebhooks()
  const reportError = useApiErrorToast()
  return useMutation({
    mutationFn: (input: UpdateWebhookInput) => apiRpc.updateWebhook(input),
    onSuccess: () => {
      toast.success(successMessage)
      return refresh()
    },
    onError: reportError,
  })
}

export function useDeleteWebhook() {
  const refresh = useRefreshWebhooks()
  const reportError = useApiErrorToast()
  return useMutation({
    mutationFn: (endpointId: string) => apiRpc.deleteWebhook(endpointId),
    onSuccess: () => {
      toast.success('Endpoint excluído.')
      return refresh()
    },
    onError: reportError,
  })
}

export function usePingWebhook() {
  const refresh = useRefreshWebhooks()
  const reportError = useApiErrorToast()
  return useMutation({
    mutationFn: (endpointId: string) => apiRpc.pingWebhook(endpointId),
    onSuccess: () => {
      toast.success('Teste enfileirado. O resultado aparece em Entregas em até ~30 segundos.')
      return refresh()
    },
    onError: reportError,
  })
}
