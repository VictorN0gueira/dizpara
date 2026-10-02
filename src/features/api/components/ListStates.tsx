import type { ReactNode } from 'react'
import { ArrowClockwise, CircleNotch, WarningCircle } from '@phosphor-icons/react'
import { Button } from '@/shared/ui/button'
import { cn } from '@/shared/lib/utils'

/** Esqueleto de lista: mesma silhueta dos cards reais, pra página não "pular" quando carrega. */
export function ListSkeleton({ rows = 3, label = 'Carregando' }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} className="space-y-3">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="animate-pulse rounded-2xl border bg-card p-5">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-muted" />
            <div className="flex-1 space-y-2">
              <div className="h-3.5 w-40 rounded bg-muted" />
              <div className="h-3 w-56 max-w-full rounded bg-muted/70" />
            </div>
          </div>
          <div className="mt-4 flex gap-2">
            <div className="h-5 w-20 rounded-md bg-muted/70" />
            <div className="h-5 w-24 rounded-md bg-muted/70" />
            <div className="h-5 w-16 rounded-md bg-muted/70" />
          </div>
        </div>
      ))}
      <span className="sr-only">{label}...</span>
    </div>
  )
}

interface ErrorStateProps {
  title?: string
  message: string
  onRetry?: () => void
  isRetrying?: boolean
  className?: string
}

export function ErrorState({ title = 'Não foi possível carregar', message, onRetry, isRetrying, className }: ErrorStateProps) {
  return (
    <div role="alert" className={cn('flex flex-col items-center gap-3 rounded-2xl border border-red-500/30 bg-red-500/[0.06] px-6 py-10 text-center', className)}>
      <WarningCircle size={30} weight="fill" className="text-red-500" aria-hidden="true" />
      <div>
        <p className="text-sm font-semibold">{title}</p>
        <p className="mt-1 max-w-md text-sm text-muted-foreground">{message}</p>
      </div>
      {onRetry && (
        <Button type="button" size="sm" variant="outline" onClick={onRetry} disabled={isRetrying}>
          {isRetrying ? <CircleNotch size={14} className="animate-spin" aria-hidden="true" /> : <ArrowClockwise size={14} aria-hidden="true" />}
          Tentar novamente
        </Button>
      )}
    </div>
  )
}

interface EmptyStateProps {
  icon: ReactNode
  title: string
  description: string
  action?: ReactNode
}

export function EmptyState({ icon, title, description, action }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-3xl border-2 border-dashed px-6 py-14 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-blue/10 text-brand-blue">{icon}</div>
      <div>
        <p className="text-base font-bold">{title}</p>
        <p className="mx-auto mt-1 max-w-md text-sm leading-relaxed text-muted-foreground">{description}</p>
      </div>
      {action}
    </div>
  )
}
