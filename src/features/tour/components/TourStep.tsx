import { Button } from '@/shared/ui/button'
import { X, ArrowLeft, ArrowRight, Check } from '@phosphor-icons/react'
import type { TourStep as TourStepType } from '../tour-steps'

interface Props {
  step: TourStepType
  index: number
  total: number
  onNext: () => void
  onPrev: () => void
  onSkip: () => void
  isLast: boolean
  /** id do título, para o `aria-labelledby` do diálogo que envolve a bolha (quem envolve decide o id). */
  titleId?: string
}

/** Bolha do tour — só apresentação; quem posiciona é o TourSpotlight. */
export function TourStepBubble({ step, index, total, onNext, onPrev, onSkip, isLast, titleId }: Props) {
  const Icon = step.icon
  return (
    <div className="w-[min(380px,90vw)] rounded-2xl shadow-2xl overflow-hidden bg-background border border-border/40 animate-scale-in">
      <div className="px-5 py-4 text-white" style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Icon size={20} weight="fill" />
            <span className="text-xs font-medium opacity-80">Passo {index + 1} de {total}</span>
          </div>
          <button type="button" onClick={onSkip} aria-label="Pular tour" className="opacity-70 hover:opacity-100 transition-opacity">
            <X size={18} />
          </button>
        </div>
        <h3 id={titleId} className="text-base font-bold mt-2">{step.title}</h3>
      </div>
      <div className="px-5 py-4">{step.body}</div>
      <div className="px-5 py-3 border-t border-border/40 flex items-center justify-between">
        <Button variant="ghost" size="sm" onClick={onSkip}>Pular tour</Button>
        <div className="flex gap-2">
          {index > 0 && <Button variant="outline" size="sm" onClick={onPrev}><ArrowLeft size={14} /> Voltar</Button>}
          {/* autoFocus: quem navega pelo teclado avança com Enter, passo a passo, sem caçar o botão. */}
          <Button size="sm" onClick={onNext} autoFocus className="bg-brand-cyan hover:bg-brand-cyan/90">
            {isLast ? <>Finalizar <Check size={14} /></> : <>Próximo <ArrowRight size={14} /></>}
          </Button>
        </div>
      </div>
    </div>
  )
}
