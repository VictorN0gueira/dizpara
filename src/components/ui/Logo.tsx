// Logo do DizPara — "Signal Meridian" v4.0
// Conceito: pin de localização + balão de mensagem + 3 dots de digitação
// Os 3 pontos = anticipação WhatsApp ("...") + Capturar → Contatar → Converter
// v4: sem fundo, gradiente vertical no ícone, proporções refinadas

import { cn } from '@/lib/utils'

type Variant = 'mark' | 'badge' | 'lockup'

interface LogoProps {
  /**
   * mark    → símbolo com gradiente vertical, sem caixa (transparente)
   * badge   → caixinha gradient com símbolo branco (para favicon/app icon)
   * lockup  → badge + wordmark "DizPara" lado a lado
   */
  variant?: Variant
  /** Altura em px (largura escala proporcional). Default: 32 */
  size?: number
  /** Cor do wordmark — só pra variant='lockup'. Default: brand-navy */
  textColor?: string
  className?: string
}

export function Logo({
  variant = 'badge',
  size = 32,
  textColor = '#0A0A93',
  className,
}: LogoProps) {
  if (variant === 'mark') return <LogoMark size={size} className={className} />
  if (variant === 'badge') return <LogoBadge size={size} className={className} />
  return <LogoLockup size={size} textColor={textColor} className={className} />
}

// ─── SVG PATH v4 ─────────────────────────────────────────────────────────────
// ViewBox 0 0 64 64
// Círculo r=18 centro (32, 23.86) — mais elegante que v3 (r=20)
// Pin: arco de (26.5,41) → (37.5,41) + cauda até (32,58)
// 3 pontos r=2.8 espaçamento simétrico em y=24
const SYMBOL = [
  'M 26.5 41 A 18 18 0 1 1 37.5 41 L 32 58 Z',
  'M 19.6 24 a 2.8 2.8 0 1 0 5.6 0 a 2.8 2.8 0 1 0 -5.6 0',
  'M 29.2 24 a 2.8 2.8 0 1 0 5.6 0 a 2.8 2.8 0 1 0 -5.6 0',
  'M 38.8 24 a 2.8 2.8 0 1 0 5.6 0 a 2.8 2.8 0 1 0 -5.6 0',
].join(' ')

// ─── BADGE (caixinha gradient + símbolo branco) — para favicon e app icons ───
function LogoBadge({ size, className }: { size: number; className?: string }) {
  const radius = Math.round(size * 0.28)
  const sym = Math.round(size * 0.78)
  return (
    <div
      className={cn('flex items-center justify-center flex-shrink-0', className)}
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        background: 'linear-gradient(160deg, #0A0A93 0%, #008BFE 55%, #09C0E0 100%)',
      }}
      aria-label="DizPara"
      role="img"
    >
      <svg
        width={sym}
        height={sym}
        viewBox="0 0 64 64"
        fill="none"
        aria-hidden="true"
      >
        <path d={SYMBOL} fill="#FFFFFF" fillRule="evenodd" />
      </svg>
    </div>
  )
}

// ─── MARK (gradiente vertical no ícone, fundo transparente) ──────────────────
function LogoMark({ size, className }: { size: number; className?: string }) {
  const uid = `dz-g-${size}`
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
        <linearGradient id={uid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%"   stopColor="#0A0A93" />
          <stop offset="50%"  stopColor="#008BFE" />
          <stop offset="100%" stopColor="#09C0E0" />
        </linearGradient>
      </defs>
      <path d={SYMBOL} fill={`url(#${uid})`} fillRule="evenodd" />
    </svg>
  )
}

// ─── LOCKUP (mark transparente + wordmark) ────────────────────────────────────
function LogoLockup({
  size,
  textColor,
  className,
}: {
  size: number
  textColor: string
  className?: string
}) {
  const fontSize = Math.round(size * 0.58)
  return (
    <div className={cn('flex items-center gap-2.5 flex-shrink-0', className)}>
      <LogoMark size={size} />
      <span
        className="font-extrabold tracking-tight"
        style={{ color: textColor, fontSize, letterSpacing: '-0.02em', lineHeight: 1 }}
      >
        DizPara
      </span>
    </div>
  )
}
