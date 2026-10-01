import { Lock } from '@phosphor-icons/react'
import { INTERACTIVE_KINDS, INTERACTIVE_KIND_ORDER } from '@/shared/lib/interactive/kinds'
import { getPickerKindsForProvider, type WhatsAppProvider } from '@/shared/lib/interactive/providers'
import type { InteractiveKind } from '@/shared/lib/interactive/types'

const ACCENT_CLASSES: Record<string, string> = {
  green: 'bg-green-500/10 text-green-700 dark:text-green-400 border-green-500/30',
  blue: 'bg-blue-500/10 text-blue-700 dark:text-blue-400 border-blue-500/30',
  violet: 'bg-violet-500/10 text-violet-700 dark:text-violet-400 border-violet-500/30',
  amber: 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30',
  teal: 'bg-teal-500/10 text-teal-700 dark:text-teal-400 border-teal-500/30',
  rose: 'bg-rose-500/10 text-rose-700 dark:text-rose-400 border-rose-500/30',
  indigo: 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-400 border-indigo-500/30',
  cyan: 'bg-cyan-500/10 text-cyan-700 dark:text-cyan-400 border-cyan-500/30',
}

/**
 * Rail horizontal de pill-chips pra escolher o tipo de interativa — Fase 10
 * da feature de interativas. Os 8 tipos aparecem desde o primeiro dia (o que
 * é faseado é a ORDEM em que cada editor fica pronto, não a visibilidade do
 * tipo); `reply`/`list` (Fase 7) são clicáveis, os outros 6 (Fase 13) ficam
 * com opacidade reduzida + cadeado, focáveis mas sem ação.
 *
 * `disabled` (ex.: chip em warm-up, ou campaignType='prospecting') desativa
 * o rail inteiro — usado pelo chamador quando NENHUM tipo pode ser escolhido
 * agora, não só os 'soon'.
 *
 * `provider` (default 'evolution', preserva o comportamento de sempre pra
 * quem não passa a prop) filtra quais chips aparecem via
 * getPickerKindsForProvider (providers.ts) -- a Meta nunca aparece com
 * pix/poll (impossíveis) nem location/contact (nunca testados ao vivo,
 * decisão de rollout cauteloso).
 */
export function InteractiveKindPicker({
  selected,
  onSelect,
  disabled,
  provider = 'evolution',
}: {
  selected: InteractiveKind | null
  onSelect: (kind: InteractiveKind | null) => void
  disabled?: boolean
  provider?: WhatsAppProvider
}) {
  const visibleKinds = getPickerKindsForProvider(provider)
  return (
    <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Tipo de mensagem interativa">
      {INTERACTIVE_KIND_ORDER.filter(kind => visibleKinds.includes(kind)).map(kind => {
        const spec = INTERACTIVE_KINDS[kind]
        const isSoon = spec.availability === 'soon'
        const isActive = selected === kind
        const isDisabled = disabled || isSoon
        return (
          <button
            key={kind}
            type="button"
            role="tab"
            aria-selected={isActive}
            disabled={isDisabled}
            title={isSoon ? `${spec.label} — em breve` : spec.tagline}
            onClick={() => !isDisabled && onSelect(isActive ? null : kind)}
            className={[
              'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-all',
              isDisabled
                ? 'opacity-50 cursor-not-allowed border-border bg-muted text-muted-foreground'
                : isActive
                  ? `${ACCENT_CLASSES[spec.accent]} shadow-sm`
                  : 'border-border bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground',
            ].join(' ')}
          >
            <spec.Icon size={13} weight={isActive ? 'fill' : 'regular'} />
            {spec.label}
            {isSoon && <Lock size={10} className="ml-0.5" />}
          </button>
        )
      })}
    </div>
  )
}
