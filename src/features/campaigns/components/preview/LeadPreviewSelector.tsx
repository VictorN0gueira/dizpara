// src/features/campaigns/components/preview/LeadPreviewSelector.tsx
import type { SampleLeadOption } from './useSampleLead'

interface Props {
  options: SampleLeadOption[]
  selectedId: string
  onChange: (id: string) => void
}

// Escondido quando só existe o exemplo padrão (options.length <= 1) -- só
// aparece quando algum chamador futuro passar leads reais pro
// useSampleLead. Garante 0 mudança visual nos 2 call sites migrados nesta
// bloc, que não passam leads reais.
export function LeadPreviewSelector({ options, selectedId, onChange }: Props) {
  if (options.length <= 1) return null
  return (
    <label className="flex items-center gap-1.5 text-[10px] text-muted-foreground mb-2">
      Ver com:
      <select
        value={selectedId}
        onChange={e => onChange(e.target.value)}
        className="text-[10px] border rounded px-1 py-0.5 bg-background"
      >
        {options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
    </label>
  )
}
