import { Plus, Trash, Link as LinkIcon, Phone, Copy, ChatCircleDots } from '@phosphor-icons/react'
import { TEMPLATE_LIMITS } from '@/shared/lib/whatsappTemplate/limits'
import type { ParsedButton } from '@/shared/lib/whatsappTemplate/types'

const KIND_META: Record<ParsedButton['kind'], { label: string; icon: typeof ChatCircleDots; max: keyof typeof TEMPLATE_LIMITS.buttons }> = {
  QUICK_REPLY: { label: 'Resposta rápida', icon: ChatCircleDots, max: 'maxQuickReply' },
  URL: { label: 'Link', icon: LinkIcon, max: 'maxUrl' },
  PHONE_NUMBER: { label: 'Telefone', icon: Phone, max: 'maxPhoneNumber' },
  COPY_CODE: { label: 'Copiar código', icon: Copy, max: 'maxCopyCode' },
}

function emptyButton(kind: ParsedButton['kind']): ParsedButton {
  switch (kind) {
    case 'QUICK_REPLY': return { kind, text: 'Opção' }
    case 'URL': return { kind, text: 'Ver mais', url: 'https://', hasVariable: false }
    case 'PHONE_NUMBER': return { kind, text: 'Ligar', phoneNumber: '' }
    case 'COPY_CODE': return { kind, text: 'Copiar código', example: [''] }
  }
}

export function TemplateButtonsEditor({
  buttons, disabled, onAdd, onUpdate, onRemove,
}: {
  buttons: ParsedButton[]
  disabled?: boolean
  onAdd: (button: ParsedButton) => void
  onUpdate: (index: number, button: ParsedButton) => void
  onRemove: (index: number) => void
}) {
  const counts = { QUICK_REPLY: 0, URL: 0, PHONE_NUMBER: 0, COPY_CODE: 0 }
  buttons.forEach(b => counts[b.kind]++)
  const atTotalLimit = buttons.length >= TEMPLATE_LIMITS.buttons.maxTotal
  const availableKinds = (Object.keys(KIND_META) as ParsedButton['kind'][]).filter(k => counts[k] < TEMPLATE_LIMITS.buttons[KIND_META[k].max])

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-[11px] font-semibold text-muted-foreground">Botões ({buttons.length}/{TEMPLATE_LIMITS.buttons.maxTotal})</p>
        {!atTotalLimit && availableKinds.length > 0 && !disabled && (
          <div className="flex gap-1">
            {availableKinds.map(k => (
              <button key={k} type="button" onClick={() => onAdd(emptyButton(k))} className="flex items-center gap-1 text-[10px] font-semibold text-brand-blue hover:text-brand-blue/80 transition-colors px-1.5 py-0.5 rounded-md border border-brand-blue/20">
                <Plus size={9} /> {KIND_META[k].label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="space-y-2">
        {buttons.map((btn, idx) => {
          const meta = KIND_META[btn.kind]
          const Icon = meta.icon
          const labelOverLimit = btn.text.length > TEMPLATE_LIMITS.buttons.textChars
          return (
            <div key={idx} className="flex items-start gap-2 p-2.5 rounded-xl border bg-muted/20">
              <Icon size={14} className="text-muted-foreground mt-1.5 flex-shrink-0" />
              <div className="flex-1 space-y-1.5 min-w-0">
                <div className="flex items-center gap-1.5">
                  <input
                    type="text" value={btn.text} disabled={disabled}
                    onChange={e => onUpdate(idx, { ...btn, text: e.target.value } as ParsedButton)}
                    placeholder="Texto do botão"
                    className={`flex-1 border rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 ${labelOverLimit ? 'border-destructive focus:ring-destructive/30' : 'border-input focus:ring-brand-blue/30'}`}
                  />
                  <span className={`text-[10px] flex-shrink-0 ${labelOverLimit ? 'text-destructive font-semibold' : 'text-muted-foreground'}`}>{btn.text.length}/{TEMPLATE_LIMITS.buttons.textChars}</span>
                </div>
                {btn.kind === 'URL' && (
                  <input
                    type="text" value={btn.url} disabled={disabled}
                    onChange={e => onUpdate(idx, { ...btn, url: e.target.value, hasVariable: /\{\{1\}\}/.test(e.target.value) })}
                    placeholder="https://exemplo.com/{{1}} (variável opcional só no fim)"
                    className="w-full border rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
                  />
                )}
                {btn.kind === 'PHONE_NUMBER' && (
                  <input
                    type="text" value={btn.phoneNumber} disabled={disabled}
                    onChange={e => onUpdate(idx, { ...btn, phoneNumber: e.target.value })}
                    placeholder="+5581999999999"
                    className="w-full border rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
                  />
                )}
                {btn.kind === 'COPY_CODE' && (
                  <input
                    type="text" value={btn.example[0] ?? ''} disabled={disabled} maxLength={TEMPLATE_LIMITS.buttons.copyCodeChars}
                    onChange={e => onUpdate(idx, { ...btn, example: [e.target.value] })}
                    placeholder="Código a copiar, ex: BLACK20"
                    className="w-full border rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
                  />
                )}
              </div>
              {!disabled && (
                <button type="button" onClick={() => onRemove(idx)} className="p-1.5 rounded-lg hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors flex-shrink-0" title="Remover botão">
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
