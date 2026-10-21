import { useState } from 'react'
import { Lightning, Plugs, Prohibit } from '@phosphor-icons/react'
import { Button } from '@/shared/ui/button'
import { cn } from '@/shared/lib/utils'
import type { McpConnection } from '../../lib/apiSchemas'
import { expiryInfo, formatAbsolute, formatRelative, type ExpiryState } from '../../lib/format'
import { getScopeDef } from '../../lib/apiScopes'
import { TOKEN_STATUS_META, TOKEN_SUSPENDED_HINT } from '../../lib/statusMeta'

const VISIBLE_SCOPES = 5

const EXPIRY_TEXT_CLASS: Record<ExpiryState, string> = {
  never: 'text-muted-foreground',
  ok: 'text-foreground',
  soon: 'text-amber-700 dark:text-amber-400',
  expired: 'text-red-600 dark:text-red-400',
}

const TILE_CLASS: Record<McpConnection['status'], string> = {
  active: 'bg-gradient-brand text-white shadow-sm',
  suspended: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  expired: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  revoked: 'bg-muted text-muted-foreground',
}

function ScopeChip({ id }: { id: string }) {
  const def = getScopeDef(id)
  return (
    <li
      title={def ? `${def.label}: ${def.description}` : id}
      className="inline-flex items-center gap-1 rounded-md border bg-muted/60 px-2 py-0.5 font-mono text-[11px] text-foreground/80"
    >
      {def?.consumesQuota && <Lightning size={10} weight="fill" className="text-amber-500" role="img" aria-label="consome cota do plano" />}
      {id}
    </li>
  )
}

function Meta({ label, children, title }: { label: string; children: React.ReactNode; title?: string }) {
  return (
    <div title={title}>
      <dt className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-xs font-medium">{children}</dd>
    </div>
  )
}

interface McpConnectionCardProps {
  connection: McpConnection
  onRevoke: (connection: McpConnection) => void
  isRevoking: boolean
}

export function McpConnectionCard({ connection, onRevoke, isRevoking }: McpConnectionCardProps) {
  const [expanded, setExpanded] = useState(false)
  const status = TOKEN_STATUS_META[connection.status]
  const expiry = expiryInfo(connection.expires_at)
  const lastUsed = formatRelative(connection.last_used_at)
  const hidden = Math.max(0, connection.scopes.length - VISIBLE_SCOPES)
  const shown = expanded ? connection.scopes : connection.scopes.slice(0, VISIBLE_SCOPES)
  const canRevoke = connection.status !== 'revoked'

  return (
    <li className={cn('rounded-2xl border bg-card p-4 transition-shadow hover:shadow-md sm:p-5', connection.status === 'revoked' && 'opacity-75')}>
      <div className="flex items-start gap-3.5">
        <div className={cn('flex h-11 w-11 shrink-0 items-center justify-center rounded-xl', TILE_CLASS[connection.status])}>
          {connection.status === 'revoked' ? <Prohibit size={20} aria-hidden="true" /> : <Plugs size={20} weight="fill" aria-hidden="true" />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="truncate text-base font-bold">{connection.name}</h4>
            <span className={cn('inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-bold', status.badge)}>
              <span className={cn('h-1.5 w-1.5 rounded-full', status.dot)} aria-hidden="true" />
              {status.label}
            </span>
          </div>
          <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground" title="Prefixo da conexão (o restante nunca é exibido)">
            {connection.token_prefix}…
          </p>
        </div>
        {canRevoke && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isRevoking}
            onClick={() => onRevoke(connection)}
            aria-label={`Revogar conexão ${connection.name}`}
            className="shrink-0 border-red-500/40 text-red-600 hover:bg-red-500/10 hover:text-red-600 dark:text-red-400"
          >
            Revogar
          </Button>
        )}
      </div>

      {connection.status === 'suspended' && (
        <p role="status" className="mt-3.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-relaxed text-muted-foreground">
          <span className="font-semibold text-foreground">Suspensa. </span>
          {TOKEN_SUSPENDED_HINT}
        </p>
      )}

      <ul className="mt-3.5 flex flex-wrap gap-1.5" aria-label={`Escopos da conexão ${connection.name}`}>
        {shown.map((scope) => <ScopeChip key={scope} id={scope} />)}
        {hidden > 0 && (
          <li>
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
              className="rounded-md px-2 py-0.5 text-[11px] font-semibold text-brand-blue hover:bg-brand-blue/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {expanded ? 'Mostrar menos' : `+${hidden} ${hidden === 1 ? 'escopo' : 'escopos'}`}
            </button>
          </li>
        )}
      </ul>

      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-t pt-3.5 sm:grid-cols-4">
        <Meta label="Criada" title={formatAbsolute(connection.created_at)}>
          {formatRelative(connection.created_at) ?? '—'}
        </Meta>
        <Meta label="Último uso" title="Atualizado a cada ~5 minutos">
          {lastUsed ?? <span className="text-muted-foreground">Nunca usada</span>}
        </Meta>
        <Meta label="Validade" title={connection.expires_at ? formatAbsolute(connection.expires_at) : undefined}>
          <span className={EXPIRY_TEXT_CLASS[expiry.state]}>{expiry.label}</span>
        </Meta>
      </dl>
    </li>
  )
}
