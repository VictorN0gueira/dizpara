// src/components/features/flow-editor/nodes/NodeCard.tsx
import type { ReactNode, CSSProperties } from 'react'
import { nodeRunRing } from '../FlowRunContext'
import type { NodeRunStatus } from '../FlowRunContext'
import { NODE_RADIUS, SELECTED_RING_ALPHA } from '../theme'

type NodeCardProps = {
  accentColor: string
  selected?: boolean
  runStatus?: NodeRunStatus | null
  shape?: 'default' | 'trigger'
  children: ReactNode
  minWidth?: number
  maxWidth?: number
  style?: CSSProperties
  className?: string
}

export function NodeCard({
  accentColor,
  selected,
  runStatus,
  shape = 'default',
  children,
  minWidth = 180,
  maxWidth = 240,
  style,
  className,
}: NodeCardProps) {
  const isRunning = runStatus === 'running'
  // Para estados que não sejam "running", mantém o anel estático existente;
  // "running" agora usa o anel de gradiente girando de canvas.css (mais fiel
  // ao padrão n8n de feedback de execução no próprio nó).
  const ringClass = runStatus && !isRunning ? nodeRunRing(runStatus) : ''
  const shapeClass = shape === 'trigger' ? 'flow-node-trigger-shape' : ''

  return (
    <div
      className={`
        relative rounded-[20px]
        bg-white/92 dark:bg-slate-900/90
        border border-slate-200/70 dark:border-slate-700/60
        transition-all duration-150
        ${ringClass}
        ${shapeClass}
        ${isRunning ? 'flow-node-running' : ''}
        ${className ?? ''}
      `}
      style={{
        minWidth,
        maxWidth,
        borderRadius: shape === 'trigger' ? undefined : NODE_RADIUS,
        borderLeft: `3px solid ${accentColor}`,
        boxShadow: selected
          ? `0 0 0 2px ${accentColor}${SELECTED_RING_ALPHA}, 0 8px 32px rgba(0,0,0,0.14), inset 0 1px 0 rgba(255,255,255,0.7)`
          : `0 2px 14px rgba(0,0,0,0.07), 0 1px 0 rgba(255,255,255,0.65)`,
        ...(selected ? { filter: `drop-shadow(0 0 8px ${accentColor}28)` } : {}),
        ...style,
      }}
    >
      {children}
    </div>
  )
}
