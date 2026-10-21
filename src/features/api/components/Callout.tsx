import type { ReactNode } from 'react'
import { Info, Lightbulb, ShieldWarning, Warning } from '@phosphor-icons/react'
import { cn } from '@/shared/lib/utils'
import type { DocTone } from '../lib/apiDocs.types'

const TONES: Record<DocTone, { box: string; icon: ReactNode }> = {
  info: {
    box: 'border-brand-blue/25 bg-brand-blue/[0.07] text-foreground',
    icon: <Info size={16} weight="fill" className="text-brand-blue" aria-hidden="true" />,
  },
  tip: {
    box: 'border-brand-cyan/30 bg-brand-cyan/[0.08] text-foreground',
    icon: <Lightbulb size={16} weight="fill" className="text-brand-cyan" aria-hidden="true" />,
  },
  warning: {
    box: 'border-amber-500/30 bg-amber-500/10 text-foreground',
    icon: <Warning size={16} weight="fill" className="text-amber-500" aria-hidden="true" />,
  },
  danger: {
    box: 'border-red-500/30 bg-red-500/10 text-foreground',
    icon: <ShieldWarning size={16} weight="fill" className="text-red-500" aria-hidden="true" />,
  },
}

interface CalloutProps {
  tone?: DocTone
  children: ReactNode
  className?: string
  /** Erro dinâmico de resultado de ação (ex.: falha ao enviar um formulário): use "alert" para que leitores de tela anunciem o texto sem depender de onde o foco está. */
  role?: 'alert' | 'status'
}

/** Aviso com cor semântica e ícone. Texto sempre em cor de corpo (contraste nos 2 temas). */
export function Callout({ tone = 'info', children, className, role }: CalloutProps) {
  const { box, icon } = TONES[tone]
  return (
    <div role={role} className={cn('flex gap-3 rounded-xl border p-3.5 text-sm leading-relaxed', box, className)}>
      <span className="mt-0.5 shrink-0">{icon}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}
