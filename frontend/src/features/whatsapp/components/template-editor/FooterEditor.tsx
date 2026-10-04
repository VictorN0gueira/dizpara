// src/features/whatsapp/components/template-editor/FooterEditor.tsx
import { TEMPLATE_LIMITS } from '@/shared/lib/whatsappTemplate/limits'

export function FooterEditor({ value, disabled, onChange }: { value: string | null; disabled?: boolean; onChange: (text: string | null) => void }) {
  return (
    <div className="space-y-1">
      <label className="text-xs font-semibold">Rodapé (opcional)</label>
      <div className="flex items-center gap-2">
        <input
          type="text"
          value={value ?? ''}
          onChange={e => onChange(e.target.value || null)}
          maxLength={TEMPLATE_LIMITS.footer.chars}
          placeholder="Ex: Esta é uma mensagem automática"
          disabled={disabled}
          className="flex-1 border rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
        />
        <span className="text-[10px] text-muted-foreground flex-shrink-0">{(value ?? '').length}/{TEMPLATE_LIMITS.footer.chars}</span>
      </div>
    </div>
  )
}
