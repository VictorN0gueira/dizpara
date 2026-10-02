import { useEffect, useRef, useState } from 'react'
import { Check, Copy } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { cn } from '@/shared/lib/utils'
import { copyText } from '../lib/clipboard'

const FEEDBACK_MS = 2000

interface CopyButtonProps {
  /** Texto copiado. Nunca é exibido pelo botão (o chamador decide o que mostrar). */
  value: string
  /** Nome do que está sendo copiado, usado no aria-label ("Copiar URL base"). */
  label: string
  /** icon = só o ícone; text = ícone + "Copiar"/"Copiado". */
  variant?: 'icon' | 'text'
  /** dark = para superfícies azul-marinho (card "Dados para integrar", blocos de código). */
  tone?: 'default' | 'dark'
  className?: string
}

export function CopyButton({ value, label, variant = 'icon', tone = 'default', className }: CopyButtonProps) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(timer.current), [])

  async function handleCopy() {
    const ok = await copyText(value)
    if (!ok) {
      toast.error('Não foi possível copiar. Selecione o texto e copie manualmente.')
      return
    }
    setCopied(true)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopied(false), FEEDBACK_MS)
  }

  const Icon = copied ? Check : Copy
  return (
    <>
    <button
      type="button"
      onClick={handleCopy}
      aria-label={copied ? `${label} copiado` : `Copiar ${label}`}
      title={copied ? 'Copiado!' : `Copiar ${label}`}
      className={cn(
        'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-all',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 active:scale-95',
        variant === 'icon' ? 'h-8 w-8' : 'h-8 px-2.5',
        tone === 'dark'
          ? 'text-white/70 hover:bg-white/10 hover:text-white focus-visible:ring-brand-cyan focus-visible:ring-offset-transparent'
          : 'text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring focus-visible:ring-offset-background',
        copied && (tone === 'dark' ? 'text-brand-lime hover:text-brand-lime' : 'text-green-600 hover:text-green-600 dark:text-green-400'),
        className,
      )}
    >
      <Icon size={15} weight={copied ? 'bold' : 'regular'} aria-hidden="true" />
      {variant === 'text' && <span>{copied ? 'Copiado' : 'Copiar'}</span>}
    </button>
    {/* Região viva ao lado do botão (não dentro dele): leitor de tela confirma a cópia do segredo. */}
    <span className="sr-only" role="status" aria-live="polite">{copied ? `${label} copiado` : ''}</span>
    </>
  )
}
