// src/components/features/flow-editor/nodes/NodeCard.tsx
import type { ReactNode, CSSProperties } from 'react'
import { nodeRunRing } from '../FlowRunContext'
import type { NodeRunStatus } from '../FlowRunContext'

type NodeCardProps = {
  accentColor: string
  selected?: boolean
  runStatus?: NodeRunStatus | null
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
  children,
  minWidth = 180,
  maxWidth = 240,
  style,
  className,
}: NodeCardProps) {
  const ringClass = runStatus ? nodeRunRing(runStatus) : ''

  return (
    <div
      className={`
        relative rounded-xl
        bg-white/92 dark:bg-slate-900/90
        border border-slate-200/70 dark:border-slate-700/60
        transition-all duration-150
        ${ringClass}
        ${className ?? ''}
      `}
      style={{
        minWidth,
        maxWidth,
        borderLeft: `3px solid ${accentColor}`,
        boxShadow: selected
          ? `0 0 0 2px ${accentColor}45, 0 8px 32px rgba(0,0,0,0.14), inset 0 1px 0 rgba(255,255,255,0.7)`
          : `0 2px 14px rgba(0,0,0,0.07), 0 1px 0 rgba(255,255,255,0.65)`,
        ...(selected ? { filter: `drop-shadow(0 0 8px ${accentColor}28)` } : {}),
        ...style,
      }}
    >
      {children}
    </div>
  )
}
