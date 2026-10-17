import { Info, Lightbulb, Warning, CheckCircle } from '@phosphor-icons/react'

/* ─── helpers de conteudo (Ajuda, tour, etc.) ───────────────────────────── */
/* Extraidos de src/features/legal/Ajuda.tsx pra serem reusados tambem pelo
   conteudo dos passos do tour guiado — corpo byte-identico ao original. */

export function Screenshot({ src, alt, caption }: { src: string; alt: string; caption?: string }) {
  return (
    <figure className="my-6 rounded-2xl overflow-hidden border border-border/60 shadow-md">
      <img src={src} alt={alt} className="w-full" loading="lazy" />
      {caption && (
        <figcaption className="text-xs text-muted-foreground text-center py-2 px-4 bg-muted/30 border-t border-border/40">
          {caption}
        </figcaption>
      )}
    </figure>
  )
}

export function Callout({ type = 'info', children }: { type?: 'info' | 'tip' | 'warning' | 'success'; children: React.ReactNode }) {
  const styles = {
    info: { bg: 'bg-blue-50 border-blue-200', icon: <Info size={16} className="text-blue-500 flex-shrink-0 mt-0.5" weight="fill" />, text: 'text-blue-800' },
    tip: { bg: 'bg-cyan-50 border-cyan-200', icon: <Lightbulb size={16} className="text-cyan-600 flex-shrink-0 mt-0.5" weight="fill" />, text: 'text-cyan-900' },
    warning: { bg: 'bg-amber-50 border-amber-200', icon: <Warning size={16} className="text-amber-600 flex-shrink-0 mt-0.5" weight="fill" />, text: 'text-amber-900' },
    success: { bg: 'bg-green-50 border-green-200', icon: <CheckCircle size={16} className="text-green-600 flex-shrink-0 mt-0.5" weight="fill" />, text: 'text-green-900' },
  }
  const s = styles[type]
  return (
    <div className={`flex gap-3 p-4 rounded-xl border my-4 ${s.bg}`}>
      {s.icon}
      <div className={`text-sm leading-relaxed ${s.text}`}>{children}</div>
    </div>
  )
}

export function Steps({ items }: { items: string[] }) {
  return (
    <ol className="space-y-3 my-4">
      {items.map((item, i) => (
        <li key={i} className="flex gap-3 text-sm text-foreground">
          <span className="flex-shrink-0 w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold text-white" style={{ background: '#09C0E0' }}>
            {i + 1}
          </span>
          <span className="pt-0.5 leading-relaxed">{item}</span>
        </li>
      ))}
    </ol>
  )
}

export function H2({ children }: { children: React.ReactNode }) {
  return <h2 className="text-xl font-bold text-foreground mt-8 mb-3 pb-2 border-b border-border/40">{children}</h2>
}

export function H3({ children }: { children: React.ReactNode }) {
  return <h3 className="text-base font-semibold text-foreground mt-6 mb-2">{children}</h3>
}

export function P({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-muted-foreground leading-relaxed mb-3">{children}</p>
}
