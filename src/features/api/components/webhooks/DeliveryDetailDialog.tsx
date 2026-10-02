import { ArrowCounterClockwise, CircleNotch } from '@phosphor-icons/react'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { cn } from '@/shared/lib/utils'
import { useRedeliverWebhook, useWebhookDelivery } from '../../hooks/useWebhookDeliveries'
import { errorMessage } from '../../lib/apiRpc'
import type { WebhookDeliveryDetail } from '../../lib/apiSchemas'
import { eventLabel } from '../../lib/apiWebhookEvents'
import { attemptsLabel, formatAbsolute, prettyJson } from '../../lib/format'
import { DELIVERY_STATUS_META, canRedeliver } from '../../lib/statusMeta'
import { CodeBlock } from '../CodeBlock'
import { ErrorState } from '../ListStates'

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words text-sm font-medium">{children}</dd>
    </div>
  )
}

function DetailBody({ delivery }: { delivery: WebhookDeliveryDetail }) {
  const status = DELIVERY_STATUS_META[delivery.status]
  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
        <Field label="Status">
          <span className={cn('inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-bold', status.badge)}>
            <span className={cn('h-1.5 w-1.5 rounded-full', status.dot)} aria-hidden="true" />
            {status.label}
          </span>
        </Field>
        <Field label="Tentativas">{attemptsLabel(delivery.attempts, delivery.max_attempts)}</Field>
        <Field label="HTTP">{delivery.response_code ?? '—'}</Field>
        <Field label="Criada em">{formatAbsolute(delivery.created_at)}</Field>
        <Field label="Última tentativa">{formatAbsolute(delivery.last_attempt_at)}</Field>
        <Field label={delivery.status === 'delivered' ? 'Entregue em' : 'Próxima tentativa'}>
          {formatAbsolute(delivery.status === 'delivered' ? delivery.delivered_at : delivery.status === 'pending' ? delivery.next_retry_at : null)}
        </Field>
      </dl>
      {delivery.last_error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm">
          <p className="text-[10px] font-bold uppercase tracking-wider text-red-700 dark:text-red-400">Último erro</p>
          <p className="mt-1 break-words">{delivery.last_error}</p>
        </div>
      )}
      {delivery.response_snippet && (
        <CodeBlock title="Resposta do seu endpoint (trecho)" language="text" code={delivery.response_snippet} maxHeightClass="max-h-40" />
      )}
      <CodeBlock title="Payload enviado" language="json" code={prettyJson(delivery.payload)} maxHeightClass="max-h-80" />
    </div>
  )
}

interface DeliveryDetailDialogProps {
  deliveryId: string | null
  endpointId: string | null
  onClose: () => void
}

/** Detalhe de uma entrega, com o payload completo (texto escapado, copiável) e o botão de reenviar. */
export function DeliveryDetailDialog({ deliveryId, endpointId, onClose }: DeliveryDetailDialogProps) {
  const query = useWebhookDelivery(deliveryId)
  const redeliver = useRedeliverWebhook(endpointId)
  const delivery = query.data

  return (
    <Dialog open={deliveryId !== null} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="flex max-h-[92dvh] w-[calc(100%-1.5rem)] max-w-2xl flex-col gap-0 overflow-hidden rounded-3xl p-0">
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 sm:p-7">
          <DialogHeader className="mb-0 pr-6">
            <DialogTitle className="text-xl">{delivery ? eventLabel(delivery.event_type) : 'Detalhe da entrega'}</DialogTitle>
            <DialogDescription>O que o DizPara enviou ao seu endpoint e como ele respondeu.</DialogDescription>
          </DialogHeader>
          {query.isLoading && <div role="status" aria-label="Carregando entrega" className="h-40 animate-pulse rounded-2xl bg-muted" />}
          {query.error && <ErrorState message={errorMessage(query.error)} onRetry={() => { void query.refetch() }} isRetrying={query.isFetching} />}
          {delivery && <DetailBody delivery={delivery} />}
        </div>
        <div className="flex items-center justify-end gap-2 border-t bg-muted/30 px-5 py-4 sm:px-7">
          {delivery && canRedeliver(delivery.status) && (
            <Button
              type="button"
              variant="outline"
              disabled={redeliver.isPending}
              onClick={() => redeliver.mutate(delivery.id, { onSuccess: onClose })}
            >
              {redeliver.isPending ? <CircleNotch size={15} className="animate-spin" aria-hidden="true" /> : <ArrowCounterClockwise size={15} aria-hidden="true" />}
              Reenviar
            </Button>
          )}
          <Button type="button" onClick={onClose}>Fechar</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
