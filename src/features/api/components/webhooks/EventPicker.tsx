import { useId } from 'react'
import { cn } from '@/shared/lib/utils'
import { API_WEBHOOK_EVENT_DEFS, API_WEBHOOK_EVENT_IDS } from '../../lib/apiWebhookEvents'
import { InlineText } from '../reference/DocBlocks'

interface EventPickerProps {
  value: readonly string[]
  onChange: (next: string[]) => void
  disabled?: boolean
}

/** Eventos em checkboxes, cada um com descrição. "Selecionar todos" alterna o conjunto inteiro. */
export function EventPicker({ value, onChange, disabled = false }: EventPickerProps) {
  const baseId = useId()
  const allSelected = API_WEBHOOK_EVENT_IDS.every((id) => value.includes(id))

  function toggle(id: string) {
    onChange(value.includes(id) ? value.filter((item) => item !== id) : [...value, id])
  }

  return (
    <fieldset className="space-y-2">
      <legend className="sr-only">Eventos que serão enviados</legend>
      <div className="flex justify-end">
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChange(allSelected ? [] : [...API_WEBHOOK_EVENT_IDS])}
          className="rounded-md px-2 py-1 text-xs font-semibold text-brand-blue hover:bg-brand-blue/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          {allSelected ? 'Desmarcar todos' : 'Selecionar todos'}
        </button>
      </div>
      {API_WEBHOOK_EVENT_DEFS.map((event) => {
        const checked = value.includes(event.id)
        const inputId = `${baseId}-${event.id}`
        return (
          <div
            key={event.id}
            className={cn('flex items-start gap-3 rounded-xl border p-3 transition-colors', checked ? 'border-brand-blue/50 bg-brand-blue/[0.06]' : 'bg-background hover:border-muted-foreground/30')}
          >
            <input
              id={inputId}
              type="checkbox"
              checked={checked}
              disabled={disabled}
              onChange={() => toggle(event.id)}
              aria-describedby={`${inputId}-desc`}
              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded accent-[hsl(var(--primary))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <div className="min-w-0 flex-1 space-y-0.5">
              <label htmlFor={inputId} className="flex cursor-pointer flex-wrap items-center gap-x-2 text-sm font-semibold">
                {event.label}
                <code className="rounded bg-muted px-1.5 py-px font-mono text-[11px] font-medium text-muted-foreground">{event.id}</code>
              </label>
              <p id={`${inputId}-desc`} className="text-xs leading-relaxed text-muted-foreground"><InlineText text={event.description} /></p>
            </div>
          </div>
        )
      })}
    </fieldset>
  )
}
