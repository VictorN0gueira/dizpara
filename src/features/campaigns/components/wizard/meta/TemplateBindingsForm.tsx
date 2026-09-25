// src/features/campaigns/components/wizard/meta/TemplateBindingsForm.tsx
//
// Formulário gerado DINAMICAMENTE a partir de deriveBindingSlots -- nunca
// hardcoda quais slots existem, o template em si que dita a forma. v1: só
// "campo do lead" ou "valor fixo" pra slots de texto (corpo, cabeçalho de
// texto, sufixo de URL de botão, cupom); mídia de header/carrossel sempre
// reusa a mídia original do template (binding template_default) -- trocar
// mídia por upload avulso fica pra depois (YAGNI, não é o caso de uso
// dominante). "Intenção" de botão QUICK_REPLY (Bloco 7, ainda não
// construído) é um campo de texto livre opcional -- validateBindings
// (bindings.ts) não exige preenchimento desse slot, então não marcamos
// como obrigatório aqui.
//
// Nota de design (decisão tomada nesta task, plano deixou em aberto de
// propósito): o botão "Campo do lead"/"Valor fixo" é um toggle simples
// controlado por nós (não usa CustomSelect/Radix) -- só o dropdown de QUAL
// campo do lead usa CustomSelect. onUpdate sempre recebe o objeto aninhado
// completo (body/header/buttons), porque updateBindings (useMetaMessageState)
// faz merge raso só no nível raiz de TemplateBindings.
import { CAMPAIGN_BODY_VARIABLES } from '@/shared/lib/messageVariables'
import { CustomSelect } from '@/shared/ui/custom-select'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { cn } from '@/shared/lib/utils'
import { Image as ImageIcon } from '@phosphor-icons/react'
import type { BindingSlot, TemplateBindings, BodyBinding, ButtonBinding, LeadBinding } from '@/shared/lib/whatsappTemplate/bindings'

interface Props {
  slots: BindingSlot[]
  bindings: TemplateBindings
  onUpdate: (partial: Partial<TemplateBindings>) => void
  disabled?: boolean
}

// Mesmas 5 variáveis "leadOnly" de messageVariables.ts, sem chaves -- o
// vocabulário de LeadBinding['field'] é EXATAMENTE esse (nome/email/telefone/
// cidade/empresa), então não precisa de mapa de tradução separado.
const LEAD_FIELD_OPTIONS = CAMPAIGN_BODY_VARIABLES.filter(v => v.leadOnly).map(v => ({
  value: v.tag.replace(/[{}]/g, ''),
  label: v.label,
}))

function getBodyBindingForSlot(bindings: TemplateBindings, slot: BindingSlot): BodyBinding | undefined {
  const idx = slot.path.split('.')[1]
  if (slot.kind === 'body_text') return bindings.body?.[idx]
  if (slot.kind === 'header_text') return bindings.header?.text
  if (slot.kind === 'button_url_suffix') return bindings.buttons?.[idx]?.suffix
  if (slot.kind === 'button_coupon') return bindings.buttons?.[idx]?.coupon
  return undefined
}

function setBodyBindingForSlot(
  bindings: TemplateBindings,
  slot: BindingSlot,
  next: BodyBinding,
  onUpdate: Props['onUpdate'],
): void {
  const idx = slot.path.split('.')[1]
  if (slot.kind === 'body_text') {
    onUpdate({ body: { ...bindings.body, [idx]: next } })
  } else if (slot.kind === 'header_text') {
    onUpdate({ header: { ...bindings.header, text: next } })
  } else if (slot.kind === 'button_url_suffix') {
    const current: ButtonBinding = bindings.buttons?.[idx] ?? { type: 'URL' }
    onUpdate({ buttons: { ...bindings.buttons, [idx]: { ...current, type: 'URL', suffix: next } } })
  } else if (slot.kind === 'button_coupon') {
    const current: ButtonBinding = bindings.buttons?.[idx] ?? { type: 'COPY_CODE' }
    onUpdate({ buttons: { ...bindings.buttons, [idx]: { ...current, type: 'COPY_CODE', coupon: next } } })
  }
}

function setIntentForSlot(bindings: TemplateBindings, slot: BindingSlot, value: string, onUpdate: Props['onUpdate']): void {
  const idx = slot.path.split('.')[1]
  const current: ButtonBinding = bindings.buttons?.[idx] ?? { type: 'QUICK_REPLY' }
  onUpdate({ buttons: { ...bindings.buttons, [idx]: { ...current, type: 'QUICK_REPLY', intent: value || undefined } } })
}

function SrcToggle({ src, onSwitch, disabled }: { src: 'lead' | 'fixed'; onSwitch: (next: 'lead' | 'fixed') => void; disabled?: boolean }) {
  return (
    <div className="flex gap-1.5">
      {(['lead', 'fixed'] as const).map(opt => (
        <button
          key={opt}
          type="button"
          disabled={disabled}
          onClick={() => onSwitch(opt)}
          className={cn(
            'px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors',
            src === opt
              ? 'bg-brand-navy text-white border-brand-navy'
              : 'border-border bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground',
            disabled && 'opacity-50 cursor-not-allowed',
          )}
        >
          {opt === 'lead' ? 'Campo do lead' : 'Valor fixo'}
        </button>
      ))}
    </div>
  )
}

function BodyBindingSlotRow({ slot, bindings, onUpdate, disabled }: { slot: BindingSlot } & Omit<Props, 'slots'>) {
  const current = getBodyBindingForSlot(bindings, slot)
  const src = current?.src ?? 'fixed'
  const leadField = current?.src === 'lead' ? current.field : undefined
  const fallback = current?.src === 'lead' ? current.fallback ?? '' : ''
  const fixedValue = current?.src === 'fixed' ? current.value : ''

  return (
    <div data-slot-path={slot.path} className="rounded-xl border p-3 space-y-2">
      <Label className="text-xs font-semibold">{slot.label}</Label>
      <SrcToggle
        src={src}
        disabled={disabled}
        onSwitch={next => {
          if (next === 'lead') {
            setBodyBindingForSlot(bindings, slot, { src: 'lead', field: 'nome' }, onUpdate)
          } else {
            setBodyBindingForSlot(bindings, slot, { src: 'fixed', value: '' }, onUpdate)
          }
        }}
      />
      {src === 'lead' ? (
        <>
          <CustomSelect
            size="sm"
            value={leadField ?? ''}
            disabled={disabled}
            placeholder="Escolha o campo do lead"
            onValueChange={field =>
              setBodyBindingForSlot(bindings, slot, { src: 'lead', field: field as LeadBinding['field'], fallback: fallback || undefined }, onUpdate)
            }
            options={LEAD_FIELD_OPTIONS}
          />
          <Input
            value={fallback}
            disabled={disabled}
            placeholder="Valor de reserva se o lead não tiver esse dado (opcional)"
            onChange={e =>
              setBodyBindingForSlot(bindings, slot, { src: 'lead', field: leadField ?? 'nome', fallback: e.target.value || undefined }, onUpdate)
            }
          />
        </>
      ) : (
        <Input
          value={fixedValue}
          disabled={disabled}
          placeholder="Digite o valor fixo"
          onChange={e => setBodyBindingForSlot(bindings, slot, { src: 'fixed', value: e.target.value }, onUpdate)}
        />
      )}
    </div>
  )
}

export function TemplateBindingsForm({ slots, bindings, onUpdate, disabled }: Props) {
  if (slots.length === 0) return null

  return (
    <div className="space-y-2.5">
      {slots.map(slot => {
        if (slot.kind === 'header_media') {
          return (
            <div key={slot.path} data-slot-path={slot.path} className="rounded-xl border p-3 flex items-center gap-2 text-xs text-muted-foreground">
              <ImageIcon size={14} className="flex-shrink-0" />
              <span>{slot.label}: usa a mídia original enviada no template.</span>
            </div>
          )
        }
        if (slot.kind === 'button_intent') {
          const idx = slot.path.split('.')[1]
          const current = bindings.buttons?.[idx]?.intent ?? ''
          return (
            <div key={slot.path} data-slot-path={slot.path} className="space-y-1.5">
              <Label className="text-xs font-semibold">
                {slot.label} <span className="text-muted-foreground font-normal">(opcional)</span>
              </Label>
              <Input
                value={current}
                disabled={disabled}
                placeholder="ex.: interesse"
                onChange={e => setIntentForSlot(bindings, slot, e.target.value, onUpdate)}
              />
            </div>
          )
        }
        // body_text | header_text | button_url_suffix | button_coupon
        return <BodyBindingSlotRow key={slot.path} slot={slot} bindings={bindings} onUpdate={onUpdate} disabled={disabled} />
      })}
    </div>
  )
}
