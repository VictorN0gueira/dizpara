import { useEffect, useState } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { ArrowClockwise, CircleNotch, ListMagnifyingGlass, X } from '@phosphor-icons/react'
import { Button } from '@/shared/ui/button'
import { useRedeliverWebhook, useWebhookDeliveries } from '../../hooks/useWebhookDeliveries'
import { errorMessage } from '../../lib/apiRpc'
import type { WebhookDelivery, WebhookEndpoint } from '../../lib/apiSchemas'
import { EmptyState, ErrorState, ListSkeleton } from '../ListStates'
import { DeliveryDetailDialog } from './DeliveryDetailDialog'
import { DeliveryHeader, DeliveryRow } from './DeliveryRow'

type DeliveriesQuery = ReturnType<typeof useWebhookDeliveries>

interface DeliveriesListProps {
  endpointId: string
  query: DeliveriesQuery
  onOpen: (deliveryId: string) => void
}

function DeliveriesList({ endpointId, query, onOpen }: DeliveriesListProps) {
  const redeliver = useRedeliverWebhook(endpointId)
  const deliveries = query.data?.pages.flat() ?? []

  if (query.isLoading) return <ListSkeleton rows={4} label="Carregando entregas" />
  // Falha de atualização em segundo plano (polling, foco) NÃO esconde o que já foi carregado.
  if (query.error && !query.data) {
    return <ErrorState title="Não foi possível carregar as entregas" message={errorMessage(query.error)} onRetry={() => { void query.refetch() }} isRetrying={query.isFetching} />
  }
  if (deliveries.length === 0) {
    return (
      <EmptyState
        icon={<ListMagnifyingGlass size={28} weight="duotone" aria-hidden="true" />}
        title="Nenhuma entrega ainda"
        description="Assim que um evento assinado acontecer, ou você usar Enviar teste, a entrega aparece aqui com o resultado de cada tentativa."
      />
    )
  }
  return (
    <div className="space-y-2">
      {query.error && (
        <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs">
          Não foi possível atualizar agora. Mostrando as últimas entregas carregadas.
        </p>
      )}
      <DeliveryHeader />
      <ul className="space-y-2" aria-label="Entregas do endpoint">
        {deliveries.map((delivery: WebhookDelivery) => (
          <DeliveryRow
            key={delivery.id}
            delivery={delivery}
            onOpen={(item) => onOpen(item.id)}
            onRedeliver={(item) => redeliver.mutate(item.id)}
            isRedelivering={redeliver.isPending && redeliver.variables === delivery.id}
          />
        ))}
      </ul>
      {query.hasNextPage && (
        <div className="flex justify-center pt-2">
          <Button type="button" variant="outline" size="sm" onClick={() => { void query.fetchNextPage() }} disabled={query.isFetchingNextPage}>
            {query.isFetchingNextPage && <CircleNotch size={14} className="animate-spin" aria-hidden="true" />}
            Carregar mais
          </Button>
        </div>
      )}
    </div>
  )
}

interface DeliveriesDrawerProps {
  /** Endpoint cujas entregas aparecem; null = fechado. */
  endpoint: WebhookEndpoint | null
  onClose: () => void
  onCloseAutoFocus?: (event: Event) => void
}

/**
 * Painel lateral com o histórico de entregas de um endpoint. Usa as primitivas do
 * Radix direto (o DialogContent compartilhado é centralizado) e o mesmo contêiner
 * de portal do resto do app, pra ficar no mesmo contexto de empilhamento.
 *
 * A query vive AQUI (um único observador, um único polling) e o detalhe da entrega
 * fica fora da lista, então uma falha de atualização nunca desmonta o diálogo aberto.
 */
export function DeliveriesDrawer({ endpoint, onClose, onCloseAutoFocus }: DeliveriesDrawerProps) {
  const container = typeof document === 'undefined' ? undefined : (document.getElementById('app-portal-root') ?? document.body)
  // Mantém o último endpoint durante a animação de saída (título/URL não somem antes do painel).
  const [lastEndpoint, setLastEndpoint] = useState<WebhookEndpoint | null>(endpoint)
  useEffect(() => {
    if (endpoint) setLastEndpoint(endpoint)
  }, [endpoint])
  const shown = endpoint ?? lastEndpoint

  const query = useWebhookDeliveries(endpoint?.id ?? null)
  const [openDeliveryId, setOpenDeliveryId] = useState<string | null>(null)

  return (
    <DialogPrimitive.Root open={endpoint !== null} onOpenChange={(open) => {
        if (open) return
        setOpenDeliveryId(null)
        onClose()
      }}>
      <DialogPrimitive.Portal container={container}>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[9998] bg-black/60 backdrop-blur-sm data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0" />
        <DialogPrimitive.Content
          onCloseAutoFocus={onCloseAutoFocus}
          className="fixed inset-y-0 right-0 z-[9999] flex w-full max-w-4xl flex-col border-l bg-card shadow-2xl duration-300 data-[state=open]:animate-in data-[state=open]:slide-in-from-right data-[state=closed]:animate-out data-[state=closed]:slide-out-to-right"
        >
          <header className="flex items-start justify-between gap-3 border-b px-5 py-4 sm:px-6">
            <div className="min-w-0">
              <DialogPrimitive.Title className="truncate text-lg font-bold">Entregas: {shown?.name}</DialogPrimitive.Title>
              <DialogPrimitive.Description className="mt-0.5 truncate font-mono text-xs text-muted-foreground">{shown?.url}</DialogPrimitive.Description>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button type="button" variant="ghost" size="icon" onClick={() => { void query.refetch() }} aria-label="Atualizar entregas" title="Atualizar" className="h-8 w-8">
                <ArrowClockwise size={16} className={query.isFetching ? 'animate-spin' : undefined} aria-hidden="true" />
              </Button>
              <DialogPrimitive.Close className="rounded-lg p-1.5 text-muted-foreground transition-colors hover:text-foreground focus:outline-none focus:ring-2 focus:ring-ring" aria-label="Fechar painel de entregas">
                <X size={18} aria-hidden="true" />
              </DialogPrimitive.Close>
            </div>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
            {shown && <DeliveriesList endpointId={shown.id} query={query} onOpen={setOpenDeliveryId} />}
          </div>
          <DeliveryDetailDialog deliveryId={openDeliveryId} endpointId={shown?.id ?? null} onClose={() => setOpenDeliveryId(null)} />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
