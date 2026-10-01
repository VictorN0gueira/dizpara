import { useId, useState } from 'react'
import { ArrowCounterClockwise, CircleNotch } from '@phosphor-icons/react'
import { Button } from '@/shared/ui/button'
import { cn } from '@/shared/lib/utils'
import {
  AI_CAPABILITIES,
  AI_STAGE_RULE_INSTRUCTIONS_MAX,
  validateRuleInput,
  type AiCapabilityKey,
  type AiStageRuleInput,
} from './aiStageRules'

type Props = {
  stageLabel: string
  initial: AiStageRuleInput
  isDefault: boolean
  isSaving: boolean
  onSave: (input: AiStageRuleInput) => void
  onReset: () => void
  onCancel: () => void
}

export function AiStageRuleForm({ stageLabel, initial, isDefault, isSaving, onSave, onReset, onCancel }: Props) {
  const [input, setInput] = useState<AiStageRuleInput>(initial)
  const instructionsId = useId()
  const validationError = validateRuleInput(input)
  const charCount = input.instructions.length

  // Cópia explícita em vez de `{ ...prev, [key]: ... }`: chave computada de
  // tipo união faz o TS alargar o literal pra index signature.
  function toggle(key: AiCapabilityKey) {
    setInput(prev => {
      const next = { ...prev }
      next[key] = !prev[key]
      return next
    })
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        {AI_CAPABILITIES.map(cap => {
          const checked = input[cap.key]
          return (
            <div key={cap.key} className="flex items-center gap-3 rounded-lg border border-border bg-background px-3 py-2.5">
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium leading-none">{cap.label}</p>
                <p className="text-xs text-muted-foreground mt-1">{cap.description}</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={checked}
                aria-label={cap.label}
                onClick={() => toggle(cap.key)}
                className={cn(
                  'relative inline-flex h-5 w-9 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2',
                  checked ? 'bg-brand-blue' : 'bg-input',
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    'pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm ring-0 transition-transform duration-200',
                    checked ? 'translate-x-4' : 'translate-x-0',
                  )}
                />
              </button>
            </div>
          )
        })}
      </div>

      <div className="space-y-1.5">
        <label htmlFor={instructionsId} className="text-xs font-medium text-muted-foreground">
          Instrução para a IA no estágio “{stageLabel}” (opcional)
        </label>
        <textarea
          id={instructionsId}
          value={input.instructions}
          onChange={e => setInput(prev => ({ ...prev, instructions: e.target.value }))}
          rows={5}
          maxLength={AI_STAGE_RULE_INSTRUCTIONS_MAX}
          placeholder="Ex.: Se o lead pedir orçamento, mova para “Proposta enviada” e registre uma anotação com o que ele pediu."
          className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span className="text-muted-foreground">
            Em branco = instrução padrão (qualifica interesse claro, descarta rejeição explícita).
          </span>
          <span className={cn('tabular-nums shrink-0', charCount > AI_STAGE_RULE_INSTRUCTIONS_MAX ? 'text-destructive' : 'text-muted-foreground')}>
            {charCount}/{AI_STAGE_RULE_INSTRUCTIONS_MAX}
          </span>
        </div>
        {validationError && <p className="text-xs text-destructive">{validationError}</p>}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        {!isDefault ? (
          <Button type="button" variant="ghost" size="sm" onClick={onReset} disabled={isSaving}>
            <ArrowCounterClockwise size={13} />
            Restaurar padrão
          </Button>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={isSaving}>
            Cancelar
          </Button>
          <Button type="button" size="sm" onClick={() => onSave(input)} disabled={isSaving || validationError !== null}>
            {isSaving && <CircleNotch size={13} className="animate-spin" />}
            Salvar regra
          </Button>
        </div>
      </div>
    </div>
  )
}
