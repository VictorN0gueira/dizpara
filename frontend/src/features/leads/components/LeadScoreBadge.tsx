import { scoreTier, TIER_META } from '@/shared/lib/leadScoring'
import { cn } from '@/shared/lib/utils'

interface LeadScoreBadgeProps {
  score: number | null | undefined
  size?: 'sm' | 'md' | 'lg'
  /** mostra o rótulo (Quente/Morno/Frio) além do número */
  showLabel?: boolean
  className?: string
}

/**
 * Badge visual do score do lead. Cor + emoji por tier (quente/morno/frio).
 * Lead sem score (null) mostra um traço discreto.
 */
export function LeadScoreBadge({ score, size = 'sm', showLabel = false, className }: LeadScoreBadgeProps) {
  const tier = scoreTier(score)
  const meta = TIER_META[tier]

  const sizeClasses = {
    sm: 'text-[10px] px-1.5 py-0.5 gap-0.5',
    md: 'text-xs px-2 py-1 gap-1',
    lg: 'text-sm px-3 py-1.5 gap-1.5',
  }[size]

  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full font-bold border tabular-nums',
        meta.bg, meta.text, meta.border,
        sizeClasses,
        className,
      )}
      title={score == null ? 'Lead ainda sem score' : `Score ${score}/100 — ${meta.label}`}
    >
      <span aria-hidden="true">{meta.emoji}</span>
      {score == null ? '—' : score}
      {showLabel && score != null && <span className="font-semibold">{meta.label}</span>}
    </span>
  )
}
