import {
  ArrowsClockwise, DotsThreeVertical, ListMagnifyingGlass, Pause, PaperPlaneTilt, PencilSimple, Play, Trash, WarningCircle, WebhooksLogo,
} from '@phosphor-icons/react'
import { Button } from '@/shared/ui/button'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/shared/ui/dropdown-menu'
import { cn } from '@/shared/lib/utils'
import type { WebhookEndpoint } from '../../lib/apiSchemas'
import { eventLabel } from '../../lib/apiWebhookEvents'
import { formatAbsolute, formatRelative } from '../../lib/format'
import { WEBHOOK_BLOCKED_REASON, WEBHOOK_STATUS_META } from '../../lib/statusMeta'
import { CopyButton } from '../CopyButton'

export interface WebhookCardActions {
  onOpenDeliveries: (endpoint: WebhookEndpoint) => void
  onPing: (endpoint: WebhookEndpoint) => void
  onEdit: (endpoint: WebhookEndpoint) => void
  onSetStatus: (endpoint: WebhookEndpoint, status: 'active' | 'paused') => void
  onRotate: (endpoint: WebhookEndpoint) => void
  onDelete: (endpoint: WebhookEndpoint) => void
}

function Stat({ label, children, tone }: { label: string; children: React.ReactNode; tone?: 'bad' }) {
  return (
    <div>
      <dt className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">{label}</dt>
      <dd className={cn('mt-0.5 text-xs font-medium', tone === 'bad' && 'text-red-600 dark:text-red-400')}>{children}</dd>
    </div>
  )
}

function DisabledBanner({ endpoint, onReactivate }: { endpoint: WebhookEndpoint; onReactivate: () => void }) {
  return (
    <div role="alert" className="mt-4 flex flex-wrap items-start gap-3 rounded-xl border border-red-500/30 bg-red-500/10 p-3.5">
      <WarningCircle size={18} weight="fill" className="mt-0.5 shrink-0 text-red-500" aria-hidden="true" />
      <div className="min-w-[14rem] flex-1 text-sm">
        <p className="font-semibold">Desativado automaticamente</p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
          {endpoint.disabled_reason ?? 'O sistema desativou este endpoint após muitas falhas seguidas.'}
          {endpoint.disabled_at && <> ({formatRelative(endpoint.disabled_at)})</>} Corrija o problema no seu servidor e reative: nenhum evento é enviado enquanto estiver desativado.
        </p>
      </div>
      <Button type="button" size="sm" onClick={onReactivate}>
        <Play size={13} weight="fill" aria-hidden="true" />
        Reativar
      </Button>
    </div>
  )
}

// Endpoint "Ativo" que a API não entrega (plano, responsável ou permissão): sem este aviso o
// selo verde mentiria e o cliente ficaria esperando eventos que nunca chegam.
function BlockedBanner({ reason }: { reason: string }) {
  return (
    <div role="status" className="mt-4 flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5">
      <WarningCircle size={18} weight="fill" className="mt-0.5 shrink-0 text-amber-500" aria-hidden="true" />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-semibold">Não está entregando eventos</p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
          {WEBHOOK_BLOCKED_REASON[reason] ?? 'O sistema não está entregando os eventos deste endpoint no momento.'}
        </p>
      </div>
    </div>
  )
}

function ActionsMenu({ endpoint, isActive, isBusy, actions }: {
  endpoint: WebhookEndpoint
  isActive: boolean
  isBusy: boolean
  actions: WebhookCardActions
}) {
  return (
    // modal=false: o menu abre diálogos (editar, confirmar); no modo modal o Radix pode deixar
    // pointer-events:none preso no body quando um Dialog abre a partir de um item de menu.
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="icon" variant="ghost" disabled={isBusy} aria-label={`Mais ações do endpoint ${endpoint.name}`} className="h-8 w-8">
          <DotsThreeVertical size={18} weight="bold" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem onSelect={() => actions.onOpenDeliveries(endpoint)} className="sm:hidden">
          <ListMagnifyingGlass aria-hidden="true" /> Ver entregas
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!isActive} onSelect={() => actions.onPing(endpoint)}>
          <PaperPlaneTilt aria-hidden="true" /> Enviar teste
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => actions.onEdit(endpoint)}>
          <PencilSimple aria-hidden="true" /> Editar
        </DropdownMenuItem>
        {isActive ? (
          <DropdownMenuItem onSelect={() => actions.onSetStatus(endpoint, 'paused')}>
            <Pause aria-hidden="true" /> Pausar
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onSelect={() => actions.onSetStatus(endpoint, 'active')}>
            <Play aria-hidden="true" /> Reativar
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => actions.onRotate(endpoint)}>
          <ArrowsClockwise aria-hidden="true" /> Girar segredo
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => actions.onDelete(endpoint)} className="text-red-600 focus:bg-red-500/10 focus:text-red-600 dark:text-red-400">
          <Trash aria-hidden="true" /> Excluir
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface WebhookCardProps extends WebhookCardActions {
  endpoint: WebhookEndpoint
  isBusy: boolean
}

export function WebhookCard({ endpoint, isBusy, ...actions }: WebhookCardProps) {
  const status = WEBHOOK_STATUS_META[endpoint.status]
  const isActive = endpoint.status === 'active'
  const failing = endpoint.consecutive_failures > 0

  return (
    <li className={cn('rounded-2xl border bg-card p-4 transition-shadow hover:shadow-md sm:p-5', endpoint.status === 'disabled' && 'border-red-500/30')}>
      <div className="flex items-start gap-3.5">
        <div className={cn('flex h-11 w-11 shrink-0 items-center justify-center rounded-xl', isActive ? 'bg-gradient-brand text-white shadow-sm' : 'bg-muted text-muted-foreground')}>
          <WebhooksLogo size={20} weight="fill" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="truncate text-base font-bold">{endpoint.name}</h4>
            <span className={cn('inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-bold', status.badge)}>
              <span className={cn('h-1.5 w-1.5 rounded-full', status.dot)} aria-hidden="true" />
              {status.label}
            </span>
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1">
            <p className="truncate font-mono text-xs text-muted-foreground" title={endpoint.url}>{endpoint.url}</p>
            <CopyButton value={endpoint.url} label="URL do endpoint" className="h-6 w-6" />
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button type="button" size="sm" variant="outline" onClick={() => actions.onOpenDeliveries(endpoint)} className="hidden sm:inline-flex">
            <ListMagnifyingGlass size={14} aria-hidden="true" />
            Entregas
          </Button>
          <ActionsMenu endpoint={endpoint} isActive={isActive} isBusy={isBusy} actions={actions} />
        </div>
      </div>

      {endpoint.status === 'disabled' && <DisabledBanner endpoint={endpoint} onReactivate={() => actions.onSetStatus(endpoint, 'active')} />}
      {isActive && endpoint.delivery_blocked_reason && <BlockedBanner reason={endpoint.delivery_blocked_reason} />}

      <ul className="mt-3.5 flex flex-wrap gap-1.5" aria-label={`Eventos do endpoint ${endpoint.name}`}>
        {endpoint.events.map((event) => (
          <li key={event} title={event} className="rounded-md border bg-muted/60 px-2 py-0.5 text-[11px] font-semibold text-foreground/80">
            {eventLabel(event)}
          </li>
        ))}
      </ul>

      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-t pt-3.5 sm:grid-cols-4">
        <Stat label="Falhas seguidas" tone={failing ? 'bad' : undefined}>{endpoint.consecutive_failures}</Stat>
        <Stat label="Último sucesso">
          <span title={formatAbsolute(endpoint.last_success_at)}>{formatRelative(endpoint.last_success_at) ?? <span className="font-normal text-muted-foreground">Nunca</span>}</span>
        </Stat>
        <Stat label="Última falha" tone={endpoint.last_failure_at ? 'bad' : undefined}>
          <span title={formatAbsolute(endpoint.last_failure_at)}>{formatRelative(endpoint.last_failure_at) ?? <span className="font-normal text-muted-foreground">Nenhuma</span>}</span>
        </Stat>
        <Stat label="Entregas pendentes">{endpoint.open_deliveries}</Stat>
      </dl>
    </li>
  )
}
