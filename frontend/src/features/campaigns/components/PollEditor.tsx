import { Plus, Trash, ChartBar } from '@phosphor-icons/react'
import { INTERACTIVE_LIMITS, type InteractiveMessage, type PollOption } from '@/shared/lib/interactive/types'

function codePointLength(s: string): number {
  return [...s].length
}

let genCounter = 0
function genOptionId(): string {
  genCounter += 1
  return `poll_${Date.now()}_${genCounter}`
}

function emptyPoll(): { question: string; options: PollOption[]; selectableCount: number } {
  return { question: '', options: [{ id: genOptionId(), text: '' }, { id: genOptionId(), text: '' }], selectableCount: 1 }
}

/**
 * Editor de enquete (kind: 'poll') — Fase 13 da feature de interativas.
 * "Envia, não lê": o voto do WhatsApp chega criptografado (achado do probe,
 * Fase 0) e decodificá-lo exige HKDF+AES-GCM — fora de escopo. O clique
 * ainda conta como engajamento (replied_at), só a opção escolhida não é
 * lida pelo produto. Isso é avisado no composer, não aqui (é contexto de
 * onde a enquete está sendo montada, não do editor em si).
 */
export function PollEditor({
  value,
  onChange,
}: {
  value: InteractiveMessage
  onChange: (next: InteractiveMessage) => void
}) {
  const poll = value.poll ?? emptyPoll()
  const limits = INTERACTIVE_LIMITS.poll
  const questionLen = codePointLength(poll.question)

  function update(patch: Partial<typeof poll>) {
    onChange({ ...value, poll: { ...poll, ...patch } })
  }

  function updateOption(idx: number, text: string) {
    update({ options: poll.options.map((o, i) => (i === idx ? { ...o, text } : o)) })
  }

  function addOption() {
    if (poll.options.length >= limits.maxOptions) return
    update({ options: [...poll.options, { id: genOptionId(), text: '' }] })
  }

  function removeOption(idx: number) {
    if (poll.options.length <= limits.minOptions) return
    const options = poll.options.filter((_, i) => i !== idx)
    update({ options, selectableCount: Math.min(poll.selectableCount, options.length) })
  }

  return (
    <div className="space-y-2">
      <p className="text-[11px] text-muted-foreground bg-muted/40 border border-dashed rounded-lg px-2.5 py-1.5">
        O WhatsApp criptografa o voto — o DizPara envia a enquete, mas não sabe qual opção o lead escolheu. Use pra engajamento, não pra qualificação automática.
      </p>

      <div className="flex items-center gap-1.5">
        <p className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1.5 flex-shrink-0">
          <ChartBar size={12} /> Pergunta
        </p>
        <span className="text-[10px] text-muted-foreground flex-shrink-0 ml-auto">{questionLen}/{limits.questionChars}</span>
      </div>
      <input
        type="text"
        value={poll.question}
        onChange={e => update({ question: e.target.value })}
        placeholder="Qual dessas opções te interessa mais?"
        className="w-full border border-input rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
      />

      <div className="space-y-1.5">
        {poll.options.map((opt, idx) => (
          <div key={opt.id} className="flex items-center gap-1.5">
            <input
              type="text"
              value={opt.text}
              onChange={e => updateOption(idx, e.target.value)}
              placeholder={`Opção ${idx + 1}`}
              className="flex-1 border border-input rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
            />
            {poll.options.length > limits.minOptions && (
              <button
                type="button"
                onClick={() => removeOption(idx)}
                className="p-1.5 rounded-lg hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors flex-shrink-0"
                title="Remover opção"
              >
                <Trash size={12} />
              </button>
            )}
          </div>
        ))}
      </div>

      {poll.options.length < limits.maxOptions && (
        <button
          type="button"
          onClick={addOption}
          className="flex items-center gap-1 text-[11px] font-semibold text-brand-blue hover:text-brand-blue/80 transition-colors"
        >
          <Plus size={11} /> Adicionar opção
        </button>
      )}

      <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground pt-1">
        <input
          type="checkbox"
          checked={poll.selectableCount > 1}
          onChange={e => update({ selectableCount: e.target.checked ? Math.min(2, poll.options.length) : 1 })}
          className="rounded border-input"
        />
        Permitir mais de uma escolha
      </label>
    </div>
  )
}
