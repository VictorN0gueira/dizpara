// src/components/features/campaigns/RecurrenceEditor.tsx
//
// Sub-formulário de recorrência do Step 3 (Agendamento). Progressivo: o caso
// comum (recorrência derivada 100% da data-âncora escolhida no calendário)
// não pede nenhum campo extra. "Personalizar repetição" revela intervalo,
// dia explícito e condição de encerramento.

import { useState, useMemo } from 'react'
import { Repeat } from '@phosphor-icons/react'
import { Input } from '@/components/ui/input'
import { CustomCalendar } from '@/components/ui/custom-calendar'
import {
  type RecurrenceRule,
  type RecurrenceFreq,
  defaultsFromAnchor,
  describeRecurrence,
  nextOccurrences,
} from '@/lib/recurrence'

interface RecurrenceEditorProps {
  anchor: Date
  value: RecurrenceRule
  onChange: (rule: RecurrenceRule) => void
  endsAt: string | null
  onEndsAtChange: (v: string | null) => void
  maxOccurrences: number | null
  onMaxOccurrencesChange: (v: number | null) => void
}

const FREQ_OPTIONS: Array<{ value: RecurrenceFreq; label: string }> = [
  { value: 'daily', label: 'Diária' },
  { value: 'weekly', label: 'Semanal' },
  { value: 'monthly', label: 'Mensal' },
]

const WEEKDAY_OPTIONS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map((label, value) => ({ value, label }))

export function RecurrenceEditor({
  anchor, value, onChange, endsAt, onEndsAtChange, maxOccurrences, onMaxOccurrencesChange,
}: RecurrenceEditorProps) {
  const [customizing, setCustomizing] = useState(false)
  const [endMode, setEndMode] = useState<'never' | 'until' | 'count'>(
    endsAt ? 'until' : maxOccurrences ? 'count' : 'never'
  )

  const preview = useMemo(() => nextOccurrences(value, new Date(), 3), [value])

  function setFreq(freq: RecurrenceFreq) {
    onChange(defaultsFromAnchor(freq, anchor))
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2">
        {FREQ_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            onClick={() => setFreq(opt.value)}
            className={`rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
              value.freq === opt.value
                ? 'border-violet-500 bg-violet-500/10 text-violet-700 dark:text-violet-300'
                : 'border-border hover:bg-muted/50'
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>

      <div className="rounded-xl border border-violet-500/30 bg-violet-500/5 px-3.5 py-3 text-sm">
        <p className="font-medium text-violet-700 dark:text-violet-300 flex items-center gap-1.5">
          <Repeat size={16} weight="fill" className="shrink-0" />
          {describeRecurrence(value)}
        </p>
        <p className="mt-1 text-muted-foreground">
          Próximos disparos: {preview.map((d) => d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })).join(' · ')}
        </p>
      </div>

      <button
        type="button"
        onClick={() => setCustomizing((c) => !c)}
        className="text-sm text-muted-foreground hover:text-foreground underline underline-offset-2"
      >
        {customizing ? '▾' : '▸'} Personalizar repetição
      </button>

      {customizing && (
        <div className="space-y-3 rounded-xl border border-border bg-muted/20 p-3">
          <div className="flex items-center gap-2 text-sm">
            <span>A cada</span>
            <Input
              type="number"
              min={1}
              max={30}
              value={value.intervalN}
              onChange={(e) => onChange({ ...value, intervalN: Math.max(1, Number(e.target.value) || 1) })}
              className="w-16"
            />
            <span>{value.freq === 'daily' ? 'dia(s)' : value.freq === 'weekly' ? 'semana(s)' : 'mês(es)'}</span>

            {value.freq === 'monthly' && (
              <>
                <span>· no dia</span>
                <Input
                  type="number"
                  min={1}
                  max={31}
                  value={value.byMonthday ?? 1}
                  onChange={(e) => onChange({ ...value, byMonthday: Math.min(31, Math.max(1, Number(e.target.value) || 1)) })}
                  className="w-16"
                />
              </>
            )}
          </div>

          {value.freq === 'monthly' && (value.byMonthday ?? 1) > 28 && (
            <p className="text-xs text-muted-foreground">
              ⓘ Meses com menos dias usam o último dia (31 → 28/29/30).
            </p>
          )}

          {value.freq === 'weekly' && (
            <div className="flex gap-1.5">
              {WEEKDAY_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onChange({ ...value, byWeekday: opt.value })}
                  className={`rounded-md border px-2.5 py-1 text-xs ${
                    value.byWeekday === opt.value
                      ? 'border-violet-500 bg-violet-500/10 text-violet-700 dark:text-violet-300'
                      : 'border-border'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
          {value.freq === 'weekly' && (
            <p className="text-xs text-muted-foreground">
              ⓘ Para enviar em mais de um dia da semana, crie uma recorrência para cada dia.
            </p>
          )}

          <div className="space-y-1.5 border-t border-border pt-2.5">
            <p className="text-xs font-medium text-muted-foreground">Encerramento</p>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" checked={endMode === 'never'} onChange={() => { setEndMode('never'); onEndsAtChange(null); onMaxOccurrencesChange(null) }} />
              Sem data de fim
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" checked={endMode === 'until'} onChange={() => { setEndMode('until'); onMaxOccurrencesChange(null) }} />
              Até
              {endMode === 'until' && (
                <CustomCalendar
                  value={endsAt ?? ''}
                  onChange={onEndsAtChange}
                  minDate={new Date()}
                  placeholder="Selecionar data..."
                  className="w-48"
                />
              )}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" checked={endMode === 'count'} onChange={() => { setEndMode('count'); onEndsAtChange(null) }} />
              Após
              {endMode === 'count' && (
                <Input
                  type="number"
                  min={1}
                  value={maxOccurrences ?? 1}
                  onChange={(e) => onMaxOccurrencesChange(Math.max(1, Number(e.target.value) || 1))}
                  className="w-20"
                />
              )}
              disparos
            </label>
          </div>
        </div>
      )}
    </div>
  )
}
