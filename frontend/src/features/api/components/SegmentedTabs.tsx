import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import { cn } from '@/shared/lib/utils'
import { panelId, tabId } from '../lib/tabIds'

export interface SegmentedTabItem {
  id: string
  label: string
  icon?: ReactNode
}

interface SegmentedTabsProps {
  items: readonly SegmentedTabItem[]
  value: string
  onChange: (id: string) => void
  /** Prefixo dos ids: tab = `${idBase}-tab-${id}`, painel = `${idBase}-panel-${id}`. */
  idBase: string
  ariaLabel: string
  size?: 'md' | 'sm'
  className?: string
}

/**
 * Abas em pílula (mesma linguagem visual de Conexões) com semântica de tablist:
 * setas, Home e End movem o foco e a seleção, só a aba ativa fica no tab order.
 * O chamador renderiza o painel com `role="tabpanel"`, `id={panelId(...)}` e
 * `aria-labelledby={tabId(...)}`.
 */
export function SegmentedTabs({ items, value, onChange, idBase, ariaLabel, size = 'md', className }: SegmentedTabsProps) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({})

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = items.findIndex((item) => item.id === value)
    let next = index
    if (event.key === 'ArrowRight') next = (index + 1) % items.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + items.length) % items.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = items.length - 1
    else return
    event.preventDefault()
    const target = items[next]
    onChange(target.id)
    refs.current[target.id]?.focus()
  }

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      className={cn('flex w-fit max-w-full gap-1 overflow-x-auto rounded-xl border bg-muted/50 p-1', className)}
    >
      {items.map((item) => {
        const selected = item.id === value
        return (
          <button
            key={item.id}
            ref={(el) => { refs.current[item.id] = el }}
            type="button"
            role="tab"
            id={tabId(idBase, item.id)}
            aria-selected={selected}
            // Só a aba ativa tem painel no DOM (os demais não são renderizados).
            aria-controls={selected ? panelId(idBase, item.id) : undefined}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(item.id)}
            className={cn(
              'flex shrink-0 items-center gap-2 rounded-lg font-medium transition-all duration-150',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              size === 'md' ? 'px-2.5 py-2 text-[13px] sm:px-4 sm:text-sm' : 'px-3 py-1.5 text-xs',
              selected
                ? 'border border-border bg-background text-foreground shadow-sm'
                : 'border border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {item.icon && <span className="hidden min-[400px]:inline-flex">{item.icon}</span>}
            {item.label}
          </button>
        )
      })}
    </div>
  )
}
