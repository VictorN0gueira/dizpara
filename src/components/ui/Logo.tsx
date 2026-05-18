// Logo do DizPara — componente único com variantes.
// Substitui o antigo PaperPlaneTilt + gradient div usado por todo o app.
// Conceito: letra D com 3 arcos concêntricos (onda de mensagem propagando).
// Ver BRAND.md na raiz e branding/ pra as variantes SVG canônicas.

import { cn } from '@/lib/utils'

type Variant = 'mark' | 'badge' | 'lockup'

interface LogoProps {
  /**
   * mark    → só o símbolo, em gradient navy→cyan, transparente atrás
   * badge   → caixinha gradient com o símbolo em BRANCO dentro
   *           (mantém o estilo atual de "brand box" do app)
   * lockup  → mark + wordmark "DizPara" lado a lado
   */
  variant?: Variant
  /** Altura em px (largura escala proporcional). Default: 32 */
  size?: number
  /** Cor do wordmark "DizPara" — só pra variant='lockup'. Default: brand-navy */
  textColor?: string
  className?: string
}

export function Logo({
  variant = 'badge',
  size = 32,
  textColor = '#0A0A93',
  className,
}: LogoProps) {
  if (variant === 'mark') return <LogoMarkSolid size={size} className={className} />
  if (variant === 'badge') return <LogoBadge size={size} className={className} />
  return <LogoLockup size={size} textColor={textColor} className={className} />
}

// ─── Variante: BADGE (caixinha gradient com símbolo branco) ─────────────────
// Reproduz o "brand box" antigo: rounded square em gradient navy→blue, com o
// novo símbolo D+ondas em branco dentro. Mantém continuidade visual.

function LogoBadge({ size, className }: { size: number; className?: string }) {
  const radius = Math.round(size * 0.28)  // border-radius proporcional
  return (
    <div
      className={cn('flex items-center justify-center flex-shrink-0', className)}
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        background: 'linear-gradient(135deg, #0A0A93 0%, #008BFE 100%)',
      }}
      aria-label="DizPara"
      role="img"
    >
      <LogoSymbolMono size={Math.round(size * 0.62)} color="#FFFFFF" />
    </div>
  )
}

// ─── Variante: MARK (símbolo isolado em gradient — sem caixa) ───────────────
// Pra usar em fundos brancos quando se quer só o ícone destacado.

function LogoMarkSolid({ size, className }: { size: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={cn('flex-shrink-0', className)}
      role="img"
      aria-label="DizPara"
    >
      <defs>
        <linearGradient id="dz-mark-wave" x1="14" y1="14" x2="58" y2="50" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0A0A93" />
          <stop offset="55%" stopColor="#008BFE" />
          <stop offset="100%" stopColor="#09C0E0" />
        </linearGradient>
        <linearGradient id="dz-mark-shell" x1="8" y1="8" x2="44" y2="56" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0A0A93" />
          <stop offset="100%" stopColor="#1818BD" />
        </linearGradient>
      </defs>
      <path
        fill="url(#dz-mark-shell)"
        fillRule="evenodd"
        d="M 10 6 L 32 6 C 47.464 6 60 17.864 60 32 C 60 46.136 47.464 58 32 58 L 10 58 Z M 18 14 L 18 50 L 32 50 C 42.493 50 51 41.941 51 32 C 51 22.059 42.493 14 32 14 Z"
      />
      <g stroke="url(#dz-mark-wave)" strokeLinecap="round" fill="none">
        <path d="M 24 38 A 8 8 0 0 1 32 30" strokeWidth="3.5" />
        <path d="M 24 38 A 14 14 0 0 1 38 24" strokeWidth="3" />
        <path d="M 24 38 A 20 20 0 0 1 44 18" strokeWidth="2.5" strokeOpacity="0.7" />
      </g>
      <circle cx="24" cy="38" r="2.5" fill="#0A0A93" />
    </svg>
  )
}

// ─── Símbolo monocromático (usado dentro do badge) ──────────────────────────
// Single-color version — usa a cor passada por prop. Pra fundos coloridos.

function LogoSymbolMono({ size, color }: { size: number; color: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill={color} aria-hidden="true">
      <path
        fillRule="evenodd"
        d="M 10 6 L 32 6 C 47.464 6 60 17.864 60 32 C 60 46.136 47.464 58 32 58 L 10 58 Z M 18 14 L 18 50 L 32 50 C 42.493 50 51 41.941 51 32 C 51 22.059 42.493 14 32 14 Z"
      />
      <g stroke={color} strokeLinecap="round" fill="none">
        <path d="M 24 38 A 8 8 0 0 1 32 30" strokeWidth="3.5" />
        <path d="M 24 38 A 14 14 0 0 1 38 24" strokeWidth="3" />
        <path d="M 24 38 A 20 20 0 0 1 44 18" strokeWidth="2.5" strokeOpacity="0.65" />
      </g>
      <circle cx="24" cy="38" r="2.5" fill={color} />
    </svg>
  )
}

// ─── Variante: LOCKUP (badge + "DizPara" lado a lado) ───────────────────────
// Pra header de página, landing hero, papelaria. Texto na cor passada.

function LogoLockup({ size, textColor, className }: { size: number; textColor: string; className?: string }) {
  const fontSize = Math.round(size * 0.58)
  return (
    <div className={cn('flex items-center gap-2.5 flex-shrink-0', className)}>
      <LogoBadge size={size} />
      <span
        className="font-extrabold tracking-tight"
        style={{ color: textColor, fontSize, letterSpacing: '-0.02em', lineHeight: 1 }}
      >
        DizPara
      </span>
    </div>
  )
}
