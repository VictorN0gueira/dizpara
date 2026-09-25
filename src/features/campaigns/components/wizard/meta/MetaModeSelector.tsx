// src/features/campaigns/components/wizard/meta/MetaModeSelector.tsx
//
// 3 modos de envio pro canal oficial da Meta (message_mode, migration 531):
// 'template' (qualquer lead, pago), 'free' (grátis, só quem respondeu nas
// últimas 24h), 'combined' (tenta grátis primeiro, cai pro template fora da
// janela). Só aparece quando um template já foi escolhido -- sem template
// só existe o modo 'free' (não há o que selecionar) -- gate feito pelo
// chamador (CampaignCreateModal.tsx), igual ao TemplateBindingsForm.
//
// Padrão visual/estrutural: cards com ícone+label+descrição igual ao
// seletor de "Objetivo da campanha" (campaignType) já existente neste
// mesmo diretório de features/campaigns -- é o precedente mais próximo do
// shape necessário aqui (label + desc visível, não só ícone+label). O mapa
// ACCENT_CLASSES (string literal completa por acento, nunca montada via
// template literal tipo `border-${accent}`) é o mesmo padrão de
// InteractiveKindPicker.tsx: Tailwind JIT só gera CSS pra classes que
// aparecem como texto literal no arquivo-fonte -- um nome de cor
// interpolado em runtime nunca é detectado pelo scanner e o card ficaria
// sem nenhum destaque visual em produção.
import { FileText, Gift, ArrowsLeftRight, Check } from '@phosphor-icons/react'
import type { MessageMode } from '@/shared/lib/whatsappTemplate/messageMode'

interface Props {
  mode: MessageMode
  onChange: (mode: MessageMode) => void
  disabled?: boolean
}

const ACCENT_CLASSES: Record<string, { border: string; icon: string }> = {
  blue: { border: 'border-brand-blue bg-brand-blue/5 shadow-md shadow-brand-blue/10', icon: 'bg-brand-blue' },
  cyan: { border: 'border-brand-cyan bg-brand-cyan/5 shadow-md shadow-brand-cyan/10', icon: 'bg-brand-cyan' },
  navy: { border: 'border-brand-navy bg-brand-navy/5 shadow-md shadow-brand-navy/10', icon: 'bg-brand-navy' },
}

const MODES: { value: MessageMode; label: string; desc: string; Icon: typeof FileText; accent: keyof typeof ACCENT_CLASSES }[] = [
  { value: 'template', label: 'Só template', desc: 'Alcança qualquer lead, mas cada envio é pago', Icon: FileText, accent: 'blue' },
  { value: 'free', label: 'Só mensagem livre', desc: 'Grátis, mas só chega em quem respondeu nas últimas 24h', Icon: Gift, accent: 'cyan' },
  { value: 'combined', label: 'Combinado', desc: 'Tenta grátis primeiro; quem está fora da janela recebe o template pago', Icon: ArrowsLeftRight, accent: 'navy' },
]

export function MetaModeSelector({ mode, onChange, disabled }: Props) {
  return (
    <div role="radiogroup" aria-label="Modo de envio da mensagem Meta" className="grid grid-cols-3 gap-2.5">
      {MODES.map(({ value, label, desc, Icon, accent }) => {
        const isActive = mode === value
        const classes = ACCENT_CLASSES[accent]
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={isActive}
            disabled={disabled}
            onClick={() => onChange(value)}
            className={[
              'p-3 rounded-2xl border-2 text-left transition-all flex flex-col gap-1.5 relative',
              disabled ? 'opacity-50 cursor-not-allowed' : '',
              isActive ? classes.border : 'border-border hover:border-muted-foreground/30 hover:bg-muted/20',
            ].join(' ')}
          >
            {isActive && (
              <div className={`absolute top-2.5 right-2.5 w-4 h-4 rounded-full flex items-center justify-center ${classes.icon}`}>
                <Check size={9} className="text-white" weight="bold" />
              </div>
            )}
            <div className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${isActive ? classes.icon : 'bg-muted'}`}>
              <Icon size={16} className={isActive ? 'text-white' : 'text-muted-foreground'} weight={isActive ? 'fill' : 'regular'} />
            </div>
            <div>
              <p className="font-bold text-[11px]">{label}</p>
              <p className="text-[10px] text-muted-foreground mt-0.5 leading-snug">{desc}</p>
            </div>
          </button>
        )
      })}
    </div>
  )
}
