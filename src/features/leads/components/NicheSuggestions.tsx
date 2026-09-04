import { useState } from 'react'
import { Buildings, Storefront, CaretDown, Sparkle } from '@phosphor-icons/react'
import { NICHE_CATEGORIES } from '@/shared/data/nicheCategories'

const GROUP_ICON = { b2b: Buildings, b2c: Storefront } as const

/**
 * Sugestões de nicho agrupadas por modelo de negócio (B2B / B2C), num dropdown
 * colapsável (fechado por padrão) para não inflar o modal. Reutilizado no
 * buscador de leads e no modal do Radar.
 *
 * - `selected`: nichos já escolhidos (minúsculas) — ficam ocultos.
 * - `onPick(niche)`: chamado ao clicar num chip.
 * - `closeOnPick`: fecha o dropdown ao escolher (útil quando é seleção única, ex.: Radar).
 */
export function NicheSuggestions({
  selected = [],
  disabled = false,
  closeOnPick = false,
  onPick,
}: {
  selected?: string[]
  disabled?: boolean
  closeOnPick?: boolean
  onPick: (niche: string) => void
}) {
  const [open, setOpen] = useState(false)

  return (
    <div>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(o => !o)}
        className="flex items-center justify-between w-full h-9 px-3 rounded-lg border border-border/60 bg-white dark:bg-card text-xs font-medium text-muted-foreground hover:bg-muted transition-colors disabled:opacity-40"
      >
        <span className="flex items-center gap-1.5">
          <Sparkle size={13} weight="fill" className="text-brand-cyan" />
          Não sabe o que buscar? Escolha pelo tipo de cliente
        </span>
        <CaretDown size={13} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="mt-1.5 p-3 rounded-xl border border-border/60 bg-muted/20 space-y-3 max-h-[220px] overflow-y-auto">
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
                      onClick={() => { onPick(n); if (closeOnPick) setOpen(false) }}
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
      )}
    </div>
  )
}
