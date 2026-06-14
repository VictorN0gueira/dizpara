import { Buildings, Storefront } from '@phosphor-icons/react'
import { NICHE_CATEGORIES } from '@/data/nicheCategories'

const GROUP_ICON = { b2b: Buildings, b2c: Storefront } as const

/**
 * Sugestões de nicho agrupadas por modelo de negócio (B2B / B2C).
 * Reutilizado no buscador de leads e no modal do Radar.
 *
 * - `selected`: nichos já escolhidos (em minúsculas) — ficam ocultos.
 * - `onPick(niche)`: chamado ao clicar num chip.
 */
export function NicheSuggestions({
  selected = [],
  disabled = false,
  onPick,
}: {
  selected?: string[]
  disabled?: boolean
  onPick: (niche: string) => void
}) {
  return (
    <div className="space-y-2.5">
      {NICHE_CATEGORIES.map(group => {
        const Icon = GROUP_ICON[group.key]
        const visible = group.niches.filter(n => !selected.includes(n.toLowerCase()))
        if (visible.length === 0) return null
        return (
          <div key={group.key}>
            <p className="flex items-center gap-1 text-[10px] font-black uppercase tracking-wide text-muted-foreground mb-1.5">
              <Icon size={11} weight="fill" className={group.key === 'b2b' ? 'text-indigo-500' : 'text-brand-cyan'} />
              {group.label}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {visible.map(n => (
                <button
                  key={n}
                  type="button"
                  disabled={disabled}
                  onClick={() => onPick(n)}
                  className="text-[11px] px-2.5 py-1 rounded-full bg-muted hover:bg-brand-cyan/10 hover:text-brand-cyan hover:border-brand-cyan/30 border border-transparent text-muted-foreground transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  + {n}
                </button>
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}
