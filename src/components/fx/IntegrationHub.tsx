import { useEffect, useState } from 'react'
import {
  WhatsappLogo, EnvelopeSimple, MapPin, CreditCard,
  Sparkle, Robot,
} from '@phosphor-icons/react'

/**
 * IntegrationHub — visual hub-and-spoke inspirado no Fluxconversa.
 * DizPara no centro, integracoes orbitando, conexoes pontilhadas + glow
 * rotativo no node ativo.
 *
 * Stack: SVG puro + CSS animations + 1 setInterval pra alternar destaque.
 * Sem dependencia externa (sem react-flow). ~3kb gzipped.
 */

interface Node {
  key: string
  label: string
  icon: React.ElementType
  color: string  // hex pra glow
  angle: number  // em graus (0 = direita, 90 = baixo)
}

const NODES: Node[] = [
  { key: 'whatsapp',  label: 'WhatsApp',   icon: WhatsappLogo,   color: '#25D366', angle: 0 },
  { key: 'gmail',     label: 'Gmail',      icon: EnvelopeSimple, color: '#EA4335', angle: 60 },
  { key: 'smtp',      label: 'SMTP',       icon: EnvelopeSimple, color: '#008BFE', angle: 120 },
  { key: 'maps',      label: 'Google Maps',icon: MapPin,         color: '#4285F4', angle: 180 },
  { key: 'ai',        label: 'IA',         icon: Sparkle,        color: '#BCE34F', angle: 240 },
  { key: 'stripe',    label: 'Stripe',     icon: CreditCard,     color: '#635BFF', angle: 300 },
]

export function IntegrationHub({
  className = '',
  autoplayMs = 2200,
  size = 480,
}: {
  className?: string
  autoplayMs?: number
  size?: number
}) {
  const [activeIdx, setActiveIdx] = useState(0)

  useEffect(() => {
    const rm = window.matchMedia('(prefers-reduced-motion: reduce)')
    if (rm.matches) return // respeita acessibilidade

    const id = setInterval(() => {
      setActiveIdx(prev => (prev + 1) % NODES.length)
    }, autoplayMs)
    return () => clearInterval(id)
  }, [autoplayMs])

  const radius = size * 0.36
  const centerX = size / 2
  const centerY = size / 2

  return (
    <div
      className={`relative ${className}`}
      style={{ width: size, height: size }}
      role="img"
      aria-label="DizPara integra com WhatsApp, Gmail, SMTP, Google Maps, IA e Stripe"
    >
      {/* SVG das linhas conectoras (atrás dos nodes) */}
      <svg
        viewBox={`0 0 ${size} ${size}`}
        className="absolute inset-0 w-full h-full pointer-events-none"
      >
        <defs>
          {/* Gradient pra linha ativa */}
          <linearGradient id="hub-line-active" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#008BFE" stopOpacity="0.9" />
            <stop offset="100%" stopColor="#09C0E0" stopOpacity="0.4" />
          </linearGradient>
        </defs>

        {NODES.map((node, idx) => {
          const rad = (node.angle * Math.PI) / 180
          const x = centerX + Math.cos(rad) * radius
          const y = centerY + Math.sin(rad) * radius
          const isActive = idx === activeIdx
          return (
            <line
              key={`line-${node.key}`}
              x1={centerX}
              y1={centerY}
              x2={x}
              y2={y}
              stroke={isActive ? 'url(#hub-line-active)' : 'rgba(148, 163, 184, 0.25)'}
              strokeWidth={isActive ? 2 : 1}
              strokeDasharray={isActive ? '0' : '4 4'}
              className="transition-all duration-700"
              style={isActive ? { filter: `drop-shadow(0 0 8px ${node.color}aa)` } : undefined}
            />
          )
        })}
      </svg>

      {/* Nodes orbitando */}
      {NODES.map((node, idx) => {
        const rad = (node.angle * Math.PI) / 180
        const x = centerX + Math.cos(rad) * radius
        const y = centerY + Math.sin(rad) * radius
        const isActive = idx === activeIdx
        const Icon = node.icon
        return (
          <div
            key={node.key}
            className="absolute flex flex-col items-center gap-1.5 transition-all duration-700"
            style={{
              left: x,
              top: y,
              transform: 'translate(-50%, -50%)',
              zIndex: isActive ? 10 : 5,
            }}
          >
            <div
              className={`w-14 h-14 rounded-2xl flex items-center justify-center border transition-all duration-700 ${
                isActive
                  ? 'scale-110 shadow-xl'
                  : 'scale-100 bg-zinc-900/60 border-white/10'
              }`}
              style={
                isActive
                  ? {
                      background: `linear-gradient(135deg, ${node.color}33, ${node.color}11)`,
                      borderColor: `${node.color}66`,
                      boxShadow: `0 0 24px ${node.color}55, 0 0 48px ${node.color}33, inset 0 0 12px ${node.color}22`,
                    }
                  : undefined
              }
            >
              <Icon
                size={24}
                weight={isActive ? 'fill' : 'regular'}
                style={{ color: isActive ? node.color : '#a1a1aa' }}
              />
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute inset-0 rounded-2xl animate-ping"
                  style={{
                    background: `${node.color}22`,
                    animationDuration: '2s',
                  }}
                />
              )}
            </div>
            <span
              className={`text-[10px] font-semibold uppercase tracking-wider transition-colors duration-500 whitespace-nowrap ${
                isActive ? 'text-foreground' : 'text-zinc-500'
              }`}
            >
              {node.label}
            </span>
          </div>
        )
      })}

      {/* Centro: DizPara logo */}
      <div
        className="absolute flex flex-col items-center justify-center"
        style={{
          left: centerX,
          top: centerY,
          transform: 'translate(-50%, -50%)',
          width: size * 0.32,
          height: size * 0.32,
          zIndex: 20,
        }}
      >
        <div
          className="relative w-full h-full rounded-3xl flex flex-col items-center justify-center text-white px-4"
          style={{
            background: 'linear-gradient(135deg, #0A0A93 0%, #008BFE 100%)',
            boxShadow: '0 12px 40px rgba(10, 10, 147, 0.55), 0 0 24px rgba(0, 139, 254, 0.3), inset 0 1px 0 rgba(255,255,255,0.18)',
          }}
        >
          {/* Glow halo girando sutilmente */}
          <div
            aria-hidden="true"
            className="absolute -inset-1 rounded-3xl opacity-50 blur-lg -z-10"
            style={{
              background: 'conic-gradient(from 0deg, #008BFE, #09C0E0, #BCE34F, #008BFE)',
              animation: 'spin 8s linear infinite',
            }}
          />
          <Robot size={28} weight="fill" />
          <p className="text-[10px] font-black uppercase tracking-wider mt-1.5 leading-none">DizPara</p>
          <p className="text-[8px] opacity-75 leading-none mt-0.5">Hub central</p>
        </div>
      </div>
    </div>
  )
}
