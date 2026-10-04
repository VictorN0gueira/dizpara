import { ArrowCounterClockwise, CircleNotch } from '@phosphor-icons/react'
import { Button } from '@/shared/ui/button'
import { cn } from '@/shared/lib/utils'
import type { WebhookDelivery } from '../../lib/apiSchemas'
import { eventLabel } from '../../lib/apiWebhookEvents'
import { attemptsLabel, formatAbsolute, formatRelative } from '../../lib/format'
import { DELIVERY_STATUS_META, canRedeliver } from '../../lib/statusMeta'

/**
 * Colunas da grade (md+): Evento · Status · Tent. · HTTP · Erro/resposta · Quando · ação.
 * A coluna de ação existe em TODA linha (vazia quando não há "Reenviar") pra as demais
 * colunas ficarem alinhadas entre linhas com e sem o botão.
 */
export const DELIVERY_GRID =
  'md:grid-cols-[minmax(0,1.2fr)_6.5rem_3.5rem_3.5rem_minmax(0,1.8fr)_8rem_2.25rem]'

export function DeliveryHeader() {
  return (
    <div className={cn('hidden gap-3 px-3 pb-1 text-[10px] font-bold uppercase tracking-wider text-muted-foreground md:grid', DELIVERY_GRID)} aria-hidden="true">
      <span>Evento</span>
      <span>Status</span>
      <span>Tent.</span>
      <span>HTTP</span>
      <span>Erro / resposta</span>
      <span>Quando</span>
      <span />
    </div>
  )
}

function httpTone(code: number | null): string {
  if (code === null) return 'text-muted-foreground'
  return code >= 200 && code < 300 ? 'text-green-700 dark:text-green-400' : 'text-red-600 dark:text-red-400'
}

interface DeliveryRowProps {
  delivery: WebhookDelivery
  onOpen: (delivery: WebhookDelivery) => void
  onRedeliver: (delivery: WebhookDelivery) => void
  isRedelivering: boolean
}

/**
 * Uma entrega. A linha inteira abre o detalhe pelo botão do nome do evento
 * ("stretched link": o ::after cobre a linha), e o "Reenviar" fica por cima (z-10),
 * sem botão dentro de botão.
 */
export function DeliveryRow({ delivery, onOpen, onRedeliver, isRedelivering }: DeliveryRowProps) {
  const status = DELIVERY_STATUS_META[delivery.status]
  const detail = delivery.last_error ?? delivery.response_snippet ?? ''
  const next = delivery.status === 'pending' ? formatRelative(delivery.next_retry_at) : null
  const label = eventLabel(delivery.event_type)

  return (
    <li
      className={cn(
        'relative grid grid-cols-2 items-center gap-x-3 gap-y-1.5 rounded-xl border bg-background px-3 py-2.5 transition-colors',
        'hover:border-brand-blue/50 hover:bg-brand-blue/[0.04] focus-within:border-brand-blue/50',
        DELIVERY_GRID,
      )}
    >
      <div className="min-w-0">
        <button
          type="button"
          onClick={() => onOpen(delivery)}
          aria-label={`Ver detalhes da entrega do evento ${label}, ${status.label}`}
          className="block max-w-full truncate rounded text-left text-sm font-semibold after:absolute after:inset-0 after:rounded-xl after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring"
        >
          {label}
        </button>
        <span className="block truncate font-mono text-[10px] text-muted-foreground">{delivery.event_type}</span>
      </div>
      <span className={cn('inline-flex w-fit items-center gap-1.5 justify-self-end rounded-full border px-2 py-0.5 text-[11px] font-bold md:justify-self-start', status.badge)}>
        <span className={cn('h-1.5 w-1.5 rounded-full', status.dot)} aria-hidden="true" />
        {status.label}
      </span>
      <span className="text-xs tabular-nums text-muted-foreground"><span className="md:hidden">Tentativas </span>{attemptsLabel(delivery.attempts, delivery.max_attempts)}</span>
      <span className={cn('text-xs font-bold tabular-nums md:font-semibold', httpTone(delivery.response_code))}>
        <span className="font-normal text-muted-foreground md:hidden">HTTP </span>{delivery.response_code ?? '—'}
      </span>
      <span className="col-span-2 line-clamp-2 min-w-0 break-words text-xs text-muted-foreground md:col-span-1">{detail || '—'}</span>
      <span className="col-span-2 text-xs md:col-span-1" title={formatAbsolute(delivery.created_at)}>
        {formatRelative(delivery.created_at) ?? '—'}
        {next && <span className="block text-[11px] text-amber-700 dark:text-amber-400">Próxima {next}</span>}
      </span>
      <span className="col-span-2 justify-self-end md:col-span-1">
        {canRedeliver(delivery.status) && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isRedelivering}
            onClick={() => onRedeliver(delivery)}
            aria-label={`Reenviar a entrega do evento ${label}`}
            title="Reenviar"
            className="relative z-10 h-8 w-auto px-3 md:w-9 md:px-0"
          >
            {isRedelivering ? <CircleNotch size={14} className="animate-spin" aria-hidden="true" /> : <ArrowCounterClockwise size={14} aria-hidden="true" />}
            <span className="md:hidden">Reenviar</span>
          </Button>
        )}
      </span>
    </li>
  )
}
