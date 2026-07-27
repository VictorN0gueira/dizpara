import { QrCode } from '@phosphor-icons/react'
import { INTERACTIVE_LIMITS, type InteractiveMessage, type PixButton, type PixKeyType } from '@/lib/interactive/types'

const KEY_TYPE_OPTIONS: { value: PixKeyType; label: string }[] = [
  { value: 'random', label: 'Aleatória (EVP)' },
  { value: 'cpf', label: 'CPF' },
  { value: 'cnpj', label: 'CNPJ' },
  { value: 'email', label: 'E-mail' },
  { value: 'phone', label: 'Telefone' },
]

function codePointLength(s: string): number {
  return [...s].length
}

function emptyPixButton(): PixButton {
  return { kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: '', keyType: 'random', key: '' }
}

/**
 * Editor de pagamento PIX (kind: 'pix') — Fase 13 da feature de
 * interativas. Sempre exatamente 1 botão (a Evolution não aceita mais de
 * uma cobrança PIX por mensagem). Chave/favorecido nunca são interpolados
 * (dado financeiro, não template — ver interactive-interpolate.ts).
 */
export function PixEditor({
  value,
  onChange,
}: {
  value: InteractiveMessage
  onChange: (next: InteractiveMessage) => void
}) {
  const btn = (value.buttons ?? []).find((b): b is PixButton => b.kind === 'pix') ?? emptyPixButton()
  const limits = INTERACTIVE_LIMITS.pix
  const labelLen = codePointLength(btn.label)
  const merchantLen = codePointLength(btn.merchantName)

  function update(patch: Partial<PixButton>) {
    onChange({ ...value, buttons: [{ ...btn, ...patch }] })
  }

  return (
    <div className="space-y-2">
      <p className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1.5">
        <QrCode size={12} /> Cobrança PIX
      </p>
      <div className="p-2.5 rounded-xl border bg-muted/20 space-y-2">
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={btn.label}
            onChange={e => update({ label: e.target.value })}
            placeholder="Rótulo do botão — ex. Pagar"
            className="flex-1 border border-input rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
          />
          <span className="text-[10px] text-muted-foreground flex-shrink-0">{labelLen}/{limits.labelChars}</span>
        </div>

        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={btn.merchantName}
            onChange={e => update({ merchantName: e.target.value })}
            placeholder="Nome do favorecido"
            className="flex-1 border border-input rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
          />
          <span className="text-[10px] text-muted-foreground flex-shrink-0">{merchantLen}/{limits.merchantNameChars}</span>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <select
            value={btn.keyType}
            onChange={e => update({ keyType: e.target.value as PixKeyType })}
            className="border border-input rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
          >
            {KEY_TYPE_OPTIONS.map(opt => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
          <input
            type="text"
            value={btn.key}
            onChange={e => update({ key: e.target.value })}
            placeholder="Chave PIX"
            className="border border-input rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
          />
        </div>
      </div>
    </div>
  )
}
