import { cn } from '@/shared/lib/utils'
import { CopyButton } from './CopyButton'

interface CodeBlockProps {
  code: string
  /** Rótulo do cabeçalho: "cURL", "Resposta 200", "Node.js"... */
  title?: string
  /** Linguagem só pra leitor de tela e rótulo; não há realce de sintaxe (sem dependência). */
  language?: string
  /** Rótulo do botão de copiar (padrão: título ou "código"). */
  copyLabel?: string
  className?: string
  /** Altura máxima antes de rolar (classe Tailwind). */
  maxHeightClass?: string
}

/**
 * Bloco de código/JSON. O conteúdo entra SEMPRE como texto de um <pre> (React
 * escapa): payloads de webhook e respostas de exemplo nunca viram HTML. Fundo
 * escuro fixo nos dois temas -- contraste constante e leitura de terminal.
 */
export function CodeBlock({
  code,
  title,
  language,
  copyLabel,
  className,
  maxHeightClass = 'max-h-[28rem]',
}: CodeBlockProps) {
  return (
    <figure className={cn('overflow-hidden rounded-2xl border border-slate-800 bg-slate-950 shadow-sm', className)}>
      <figcaption className="flex items-center justify-between gap-2 border-b border-white/10 bg-white/[0.04] py-1 pl-4 pr-1.5">
        <span className="truncate text-[11px] font-bold uppercase tracking-wider text-slate-400">
          {title ?? language ?? 'Código'}
        </span>
        <CopyButton value={code} label={copyLabel ?? title ?? 'código'} variant="text" tone="dark" />
      </figcaption>
      <pre
        className={cn('overflow-auto p-4 font-mono text-xs leading-relaxed text-slate-100', maxHeightClass)}
        // Área rolável precisa ser alcançável por teclado (WCAG 2.1.1).
        tabIndex={0}
        aria-label={title ? `${title}${language ? ` (${language})` : ''}` : undefined}
      >
        <code>{code}</code>
      </pre>
    </figure>
  )
}
