import { Plus, Trash, Link as LinkIcon, Copy } from '@phosphor-icons/react'
import { INTERACTIVE_LIMITS, type InteractiveMessage, type UrlButton, type CopyButton } from '@/shared/lib/interactive/types'

type CtaButton = UrlButton | CopyButton

function codePointLength(s: string): number {
  return [...s].length
}

/**
 * Editor de botões CTA (kind: 'cta') — Fase 13 da feature de interativas.
 * Até 2 botões, cada um 'url' (abre um link) ou 'copy' (copia um código —
 * ex. cupom de desconto). Sem intenção declarada — CTA não qualifica lead
 * como reply faz (ver ButtonsEditor.tsx), é só ação de conversão.
 */
export function CtaEditor({
  value,
  onChange,
}: {
  value: InteractiveMessage
  onChange: (next: InteractiveMessage) => void
}) {
  const buttons = (value.buttons ?? []).filter((b): b is CtaButton => b.kind === 'url' || b.kind === 'copy')
  const limits = INTERACTIVE_LIMITS.cta

  function updateButton(idx: number, patch: Partial<CtaButton>) {
    const next = buttons.map((b, i) => (i === idx ? ({ ...b, ...patch } as CtaButton) : b))
    onChange({ ...value, buttons: next })
  }

  function setButtonType(idx: number, kind: 'url' | 'copy') {
    const current = buttons[idx]
    const next: CtaButton = kind === 'url'
      ? { kind: 'url', label: current.label, url: '' }
      : { kind: 'copy', label: current.label, copyCode: '' }
    onChange({ ...value, buttons: buttons.map((b, i) => (i === idx ? next : b)) })
  }

  function addButton() {
    if (buttons.length >= limits.maxButtons) return
    onChange({ ...value, buttons: [...buttons, { kind: 'url', label: 'Abrir site', url: '' }] })
  }

  function removeButton(idx: number) {
    if (buttons.length <= limits.minButtons) return
    onChange({ ...value, buttons: buttons.filter((_, i) => i !== idx) })
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1.5">
          <LinkIcon size={12} /> Botões CTA ({buttons.length}/{limits.maxButtons})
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
            <div key={idx} className="flex items-start gap-2 p-2.5 rounded-xl border bg-muted/20">
              <div className="flex-1 space-y-1.5 min-w-0">
                <div className="flex items-center gap-1.5">
                  <div className="flex rounded-lg border border-input overflow-hidden flex-shrink-0">
                    <button
                      type="button"
                      onClick={() => setButtonType(idx, 'url')}
                      className={`px-2 py-1.5 text-[10px] font-semibold flex items-center gap-1 transition-colors ${btn.kind === 'url' ? 'bg-brand-blue text-white' : 'bg-background text-muted-foreground hover:bg-muted'}`}
                    >
                      <LinkIcon size={10} /> Link
                    </button>
                    <button
                      type="button"
                      onClick={() => setButtonType(idx, 'copy')}
                      className={`px-2 py-1.5 text-[10px] font-semibold flex items-center gap-1 transition-colors ${btn.kind === 'copy' ? 'bg-brand-blue text-white' : 'bg-background text-muted-foreground hover:bg-muted'}`}
                    >
                      <Copy size={10} /> Copiar
                    </button>
                  </div>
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
                {btn.kind === 'url' ? (
                  <input
                    type="text"
                    value={btn.url}
                    onChange={e => updateButton(idx, { url: e.target.value })}
                    placeholder="https://seusite.com/promocao"
                    className="w-full border border-input rounded-lg px-2.5 py-1.5 text-[11px] bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
                  />
                ) : (
                  <input
                    type="text"
                    value={btn.copyCode}
                    onChange={e => updateButton(idx, { copyCode: e.target.value })}
                    placeholder="Código a copiar — ex. PROMO10"
                    className="w-full border border-input rounded-lg px-2.5 py-1.5 text-[11px] bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
                  />
                )}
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
