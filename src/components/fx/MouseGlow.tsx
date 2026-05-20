import { useEffect, useRef } from 'react'

/**
 * Mouse-tracking radial glow — inspirado no efeito que o Fluxconversa usa
 * pra dar sensacao premium. Renderiza um div fixed que segue o cursor
 * via CSS custom properties (--mx, --my), sem re-render React.
 *
 * Performance:
 * - Listener com passive: true, sem requestAnimationFrame (CSS handle smoothing)
 * - Desliga em telas <= md (mobile nao tem hover) e em prefers-reduced-motion
 * - Apenas atualiza CSS vars, GPU compositor faz o resto
 *
 * Uso: <MouseGlow color="brand-blue" size={700} intensity={0.08} />
 */
export function MouseGlow({
  color = 'rgba(0, 139, 254, 0.10)', // brand-blue 10%
  size = 720,
  intensity = 1,
  className = '',
}: {
  color?: string
  size?: number
  intensity?: number
  className?: string
}) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    // Respeita preferencia de movimento reduzido + skip em mobile
    const mm = window.matchMedia('(max-width: 1024px)')
    const rm = window.matchMedia('(prefers-reduced-motion: reduce)')
    if (mm.matches || rm.matches) return

    let raf = 0
    let pendingX = 0
    let pendingY = 0
    let needsUpdate = false

    function handleMove(e: MouseEvent) {
      pendingX = e.clientX
      pendingY = e.clientY
      if (!needsUpdate) {
        needsUpdate = true
        raf = requestAnimationFrame(applyUpdate)
      }
    }

    function applyUpdate() {
      needsUpdate = false
      if (!ref.current) return
      ref.current.style.setProperty('--mx', `${pendingX}px`)
      ref.current.style.setProperty('--my', `${pendingY}px`)
      ref.current.style.opacity = String(intensity)
    }

    function handleLeave() {
      if (ref.current) ref.current.style.opacity = '0'
    }

    window.addEventListener('mousemove', handleMove, { passive: true })
    window.addEventListener('mouseleave', handleLeave, { passive: true })

    return () => {
      window.removeEventListener('mousemove', handleMove)
      window.removeEventListener('mouseleave', handleLeave)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [intensity])

  return (
    <div
      ref={ref}
      aria-hidden="true"
      className={`fixed inset-0 pointer-events-none z-[60] transition-opacity duration-500 ${className}`}
      style={{
        opacity: 0,
        background: `radial-gradient(${size}px circle at var(--mx, 50%) var(--my, 50%), ${color}, transparent 70%)`,
        willChange: 'background',
        mixBlendMode: 'screen',
      }}
    />
  )
}
