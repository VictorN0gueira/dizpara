import { motion, useReducedMotionConfig } from 'framer-motion'
import type { ReactNode, CSSProperties } from 'react'

// Extraído de Landing.tsx (único dono original) pra ser reaproveitado por
// outros componentes decorativos do landing (ex.: PriceAnchorCta) sem
// duplicar a mesma lógica de respeito a prefers-reduced-motion duas vezes.
//
// useReducedMotionConfig() (não useReducedMotion()) -- achado real de
// revisão: useReducedMotion() só lê a media query do SO (nunca o
// MotionConfigContext), então o <MotionConfig reducedMotion="always"> que
// Landing.tsx liga quando o visitante aperta "Pausar animações" não tinha
// EFEITO NENHUM sobre FloatOrb/ScrollReveal -- confirmado ao vivo (os orbs
// continuavam se movendo com o toggle ligado). useReducedMotionConfig() é o
// hook que de fato consulta o contexto (always/never/user), com fallback
// pra o mesmo valor de useReducedMotion() quando o contexto está em "user".

// ─── Floating orb (respeita prefers-reduced-motion) ──────────────────────────
export function FloatOrb({ className, style, yRange = 20, duration = 8, delay = 0 }: {
  className?: string
  style?: CSSProperties
  yRange?: number
  duration?: number
  delay?: number
}) {
  const prefersReduced = useReducedMotionConfig()
  if (prefersReduced) return <div className={className} style={style} />
  return (
    <motion.div
      animate={{ y: [0, -yRange, 0] }}
      transition={{ duration, repeat: Infinity, ease: 'easeInOut', delay }}
      className={className}
      style={style}
    />
  )
}

// ─── Scroll reveal ───────────────────────────────────────────────────────────
export const revealVariants = {
  fadeUp:    { hidden: { opacity: 0, y: 48 },   visible: { opacity: 1, y: 0 } },
  fadeDown:  { hidden: { opacity: 0, y: -48 },  visible: { opacity: 1, y: 0 } },
  fadeLeft:  { hidden: { opacity: 0, x: -64 },  visible: { opacity: 1, x: 0 } },
  fadeRight: { hidden: { opacity: 0, x: 64 },   visible: { opacity: 1, x: 0 } },
  scaleIn:   { hidden: { opacity: 0, scale: 0.82 }, visible: { opacity: 1, scale: 1 } },
  rotateIn:  { hidden: { opacity: 0, scale: 0.9, rotate: -6 }, visible: { opacity: 1, scale: 1, rotate: 0 } },
}
export type RevealVariant = keyof typeof revealVariants

export function ScrollReveal({
  children,
  variant = 'fadeUp',
  delay = 0,
  className,
}: {
  children: ReactNode
  variant?: RevealVariant
  delay?: number
  className?: string
}) {
  const prefersReduced = useReducedMotionConfig()
  const v = revealVariants[variant]
  if (prefersReduced) return <div className={className}>{children}</div>
  return (
    <motion.div
      initial={v.hidden}
      whileInView={v.visible}
      // once: true -- com false, a animação (fade + deslocar 48px) disparava
      // de novo toda vez que o elemento cruzava a borda de visibilidade da
      // tela durante o scroll (inclusive scroll lento/com bounce no mobile),
      // fazendo o conteúdo "tremer" repetidamente perto dessa borda -- achado
      // real reportado pelo usuário no toggle Mensal/Anual da seção de preços.
      viewport={{ once: true, margin: '-40px' }}
      transition={{ duration: 0.6, delay, ease: [0.16, 1, 0.3, 1] }}
      className={className}
    >
      {children}
    </motion.div>
  )
}
