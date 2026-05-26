// Logo do DizPara — "Pin Mensagem"
// Conceito: fusão de location pin (Google Maps, onde capturamos leads)
// + speech bubble (a conversa que iniciamos com cada lead).
// Os 3 pontos internos = "typing..." + 3 pilares: Capturar → Contatar → Converter.
// Totalmente distinto de uma letra — o símbolo carrega o DNA do produto.

import { cn } from '@/lib/utils'

type Variant = 'mark' | 'badge' | 'lockup'

interface LogoProps {
  /**
   * mark    → símbolo isolado com gradiente, sem caixa
   * badge   → caixinha gradient com símbolo branco (padrão do app)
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

// ─── SVG PATH ───────────────────────────────────────────────────────────────
// ViewBox: 0 0 64 64
// Círculo r=20 centro (32,25) + cauda triangular até (32,60).
// Junctions da cauda na circunferência: (26,44.08) e (38,44.08).
// 3 pontos r=3 em y=25 cortam o shape via fill-rule evenodd → buracos translúcidos.
const SYMBOL = [
  'M 26 44.08 A 20 20 0 1 1 38 44.08 L 32 60 Z',
  'M 22 25 a 3 3 0 1 0 6 0 a 3 3 0 1 0 -6 0',
  'M 29 25 a 3 3 0 1 0 6 0 a 3 3 0 1 0 -6 0',
  'M 36 25 a 3 3 0 1 0 6 0 a 3 3 0 1 0 -6 0',
].join(' ')

// ─── BADGE (caixinha gradient + símbolo branco) ──────────────────────────────
function LogoBadge({ size, className }: { size: number; className?: string }) {
  const radius = Math.round(size * 0.28)
  const sym = Math.round(size * 0.70)
  return (
    <div
      className={cn('flex items-center justify-center flex-shrink-0', className)}
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        background: 'linear-gradient(145deg, #0B0B9E 0%, #0051D5 55%, #09C0E0 100%)',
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

// ─── MARK (símbolo com gradiente, sem caixa) ─────────────────────────────────
function LogoMark({ size, className }: { size: number; className?: string }) {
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
        <linearGradient id="dz-mark-g" x1="12" y1="5" x2="52" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0B0B9E" />
          <stop offset="55%" stopColor="#0069FF" />
          <stop offset="100%" stopColor="#09C0E0" />
        </linearGradient>
      </defs>
      <path d={SYMBOL} fill="url(#dz-mark-g)" fillRule="evenodd" />
    </svg>
  )
}

// ─── LOCKUP (badge + wordmark) ───────────────────────────────────────────────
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
