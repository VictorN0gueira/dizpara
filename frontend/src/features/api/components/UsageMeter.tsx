import { Link } from 'react-router-dom'
import { cn } from '@/shared/lib/utils'

interface UsageMeterProps {
  used: number
  limit: number
  /** Texto depois do número, no plural: "tokens ativos", "endpoints". */
  noun: string
  /** Mostra o aviso e o atalho "Ver planos" quando atinge o limite. */
  showUpgradeAtLimit?: boolean
  /** Quando o usuário só enxerga parte do total (membro vê só os próprios tokens). */
  partialNote?: string
}

/** Barra de consumo do limite do plano ("2 de 5 tokens ativos"). */
export function UsageMeter({ used, limit, noun, showUpgradeAtLimit = true, partialNote }: UsageMeterProps) {
  const percent = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 100
  const atLimit = used >= limit
  const nearLimit = !atLimit && percent >= 80
  return (
    <div className="min-w-[12rem] max-w-xs flex-1 space-y-1.5">
      <p className="text-sm font-semibold tabular-nums">
        <span className={cn(atLimit && 'text-red-600 dark:text-red-400')}>{used}</span>
        <span className="text-muted-foreground"> de {limit} {noun}</span>
      </p>
      <div
        role="progressbar"
        aria-label={`${used} de ${limit} ${noun}`}
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={Math.min(used, limit)}
        className="h-1.5 overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn('h-full rounded-full transition-all', atLimit ? 'bg-red-500' : nearLimit ? 'bg-amber-500' : 'bg-brand-cyan')}
          style={{ width: `${percent}%` }}
        />
      </div>
      {partialNote && <p className="text-[11px] text-muted-foreground">{partialNote}</p>}
      {atLimit && showUpgradeAtLimit && (
        <p className="text-xs text-muted-foreground">
          Limite do plano atingido.{' '}
          <Link to="/billing" className="font-semibold text-brand-blue underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            Ver planos
          </Link>
        </p>
      )}
    </div>
  )
}
