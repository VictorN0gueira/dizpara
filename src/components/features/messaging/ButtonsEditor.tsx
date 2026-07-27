import { Plus, Trash, ChatCircleDots } from '@phosphor-icons/react'
import { INTERACTIVE_LIMITS, type InteractiveMessage, type ReplyButton } from '@/lib/interactive/types'

const INTENT_OPTIONS: { value: NonNullable<ReplyButton['intent']> | ''; label: string }[] = [
  { value: '', label: 'Sem intenção (a IA classifica)' },
  { value: 'interessado', label: 'Interessado — qualifica direto' },
  { value: 'sem_interesse', label: 'Sem interesse — descarta direto' },
  { value: 'talvez', label: 'Talvez — só sinaliza' },
  { value: 'falar_humano', label: 'Falar com humano — notifica a equipe' },
  { value: 'parar', label: 'Parar — descadastra do WhatsApp' },
]

function codePointLength(s: string): number {
  return [...s].length
}

let genCounter = 0
function genButtonId(): string {
  genCounter += 1
  return `opt_${Date.now()}_${genCounter}`
}

/**
 * Editor de botões de resposta rápida (kind: 'reply') — Fase 10 da feature
 * de interativas. Intenção declarada por botão é a Camada 5 do contexto de
 * IA (webhook/trigger-processor já sabem interpretar): marcar 'parar' aqui é
 * o ÚNICO jeito de um botão poder descadastrar o lead — nunca por regex de
 * rótulo (ver Camada 6, whatsapp-webhook/index.ts).
 */
export function ButtonsEditor({
  value,
  onChange,
}: {
  value: InteractiveMessage
  onChange: (next: InteractiveMessage) => void
}) {
  const buttons = (value.buttons ?? []).filter((b): b is ReplyButton => b.kind === 'reply')
  const limits = INTERACTIVE_LIMITS.reply

  function updateButton(idx: number, patch: Partial<ReplyButton>) {
    const next = buttons.map((b, i) => (i === idx ? { ...b, ...patch } : b))
    onChange({ ...value, buttons: next })
  }

  function addButton() {
    if (buttons.length >= limits.maxButtons) return
    onChange({ ...value, buttons: [...buttons, { kind: 'reply', label: 'Opção', id: genButtonId() }] })
  }

  function removeButton(idx: number) {
    if (buttons.length <= limits.minButtons) return
    onChange({ ...value, buttons: buttons.filter((_, i) => i !== idx) })
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1.5">
          <ChatCircleDots size={12} /> Botões ({buttons.length}/{limits.maxButtons})
        </p>
        {buttons.length < limits.maxButtons && (
          <button
            type="button"
            onClick={addButton}
            className="flex items-center gap-1 text-[11px] font-semibold text-brand-blue hover:text-brand-blue/80 transition-colors"
          >
            <Plus size={11} /> Adicionar botão
          </button>
        )}
      </div>

      <div className="space-y-2">
        {buttons.map((btn, idx) => {
          const labelLen = codePointLength(btn.label)
          const overLimit = labelLen > limits.labelChars
          return (
            <div key={btn.id} className="flex items-start gap-2 p-2.5 rounded-xl border bg-muted/20">
              <div className="flex-1 space-y-1.5 min-w-0">
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={btn.label}
                    onChange={e => updateButton(idx, { label: e.target.value })}
                    placeholder="Rótulo do botão"
                    className={`flex-1 border rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 transition-colors ${
                      overLimit ? 'border-destructive focus:ring-destructive/30' : 'border-input focus:ring-brand-blue/30 focus:border-brand-blue'
                    }`}
                  />
                  <span className={`text-[10px] flex-shrink-0 ${overLimit ? 'text-destructive font-semibold' : 'text-muted-foreground'}`}>
                    {labelLen}/{limits.labelChars}
                  </span>
                </div>
                <select
                  value={btn.intent ?? ''}
                  onChange={e => updateButton(idx, { intent: (e.target.value || undefined) as ReplyButton['intent'] })}
                  className="w-full border border-input rounded-lg px-2.5 py-1.5 text-[11px] bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
                >
                  {INTENT_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>
              {buttons.length > limits.minButtons && (
                <button
                  type="button"
                  onClick={() => removeButton(idx)}
                  className="p-1.5 rounded-lg hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors flex-shrink-0"
                  title="Remover botão"
                >
                  <Trash size={13} />
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
