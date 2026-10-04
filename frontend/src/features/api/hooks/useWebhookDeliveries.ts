import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useOrg } from '@/app/providers/OrgContext'
import { DELIVERIES_PAGE_SIZE } from '../lib/apiConstants'
import { apiRpc } from '../lib/apiRpc'
import type { WebhookDelivery, WebhookDeliveryDetail } from '../lib/apiSchemas'
import { isDeliveryInFlight } from '../lib/statusMeta'
import { useApiErrorToast } from './useApiErrorToast'

const IN_FLIGHT_REFRESH_MS = 8_000

/**
 * Entregas de UM endpoint, paginadas por cursor de `created_at` (`p_before`).
 * Enquanto houver entrega pendente/em andamento, atualiza sozinha a cada poucos
 * segundos (o worker processa em lotes de ~30 s).
 */
export function useWebhookDeliveries(endpointId: string | null) {
  return useInfiniteQuery({
    queryKey: ['api-webhook-deliveries', endpointId],
    queryFn: ({ pageParam }) => apiRpc.listDeliveries(endpointId as string, DELIVERIES_PAGE_SIZE, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage: WebhookDelivery[]) =>
      lastPage.length < DELIVERIES_PAGE_SIZE ? undefined : lastPage[lastPage.length - 1]?.created_at,
    enabled: endpointId !== null,
    staleTime: 5_000,
    refetchInterval: (query) => {
      const pages = query.state.data?.pages ?? []
      return pages.some((page) => page.some((d) => isDeliveryInFlight(d.status))) ? IN_FLIGHT_REFRESH_MS : false
    },
  })
}

/**
 * Detalhe (com o payload do evento). `gcTime: 0`: o payload tem dados de leads e
 * mensagens, então não fica em cache depois que o diálogo fecha.
 */
export function useWebhookDelivery(deliveryId: string | null) {
  const { org } = useOrg()
  return useQuery<WebhookDeliveryDetail>({
    queryKey: ['api-webhook-delivery', org?.id, deliveryId],
    queryFn: () => apiRpc.getDelivery(deliveryId as string),
    enabled: deliveryId !== null && !!org?.id,
    gcTime: 0,
    staleTime: 0,
  })
}

export function useRedeliverWebhook(endpointId: string | null) {
  const { org } = useOrg()
  const qc = useQueryClient()
  const reportError = useApiErrorToast()
  return useMutation({
    mutationFn: (deliveryId: string) => apiRpc.redeliverWebhook(deliveryId),
    onSuccess: () => {
      toast.success('Entrega reenfileirada. O resultado aparece na lista em instantes.')
      return Promise.all([
        qc.invalidateQueries({ queryKey: ['api-webhook-deliveries', endpointId] }),
        qc.invalidateQueries({ queryKey: ['api-webhooks', org?.id] }),
      ])
    },
    onError: reportError,
  })
}
