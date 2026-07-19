import type { ActionResource } from './types'
import type { NodeRunStatus } from './FlowRunContext'

// ============================================================
// Cor de destaque por categoria/resource de node
// (consolida as constantes ACCENT/RESOURCE_ACCENT hoje duplicadas
// em cada arquivo nodes/*.tsx)
// ============================================================

export const NODE_ACCENT: Record<ActionResource | 'trigger' | 'logic_if' | 'logic_switch' | 'logic_delay' | 'ai_agent', string> = {
  trigger: '#f59e0b',
  lead: '#3b82f6',
  tag: '#3b82f6',
  group: '#3b82f6',
  campaign: '#8b5cf6',
  whatsapp: '#22c55e',
  email: '#0ea5e9',
  http: '#06b6d4',
  ai_agent: '#8b5cf6',
  logic_if: '#7c3aed',
  logic_switch: '#7c3aed',
  logic_delay: '#64748b',
}

// ============================================================
// Cor por estado de execução do node
// ============================================================

export const RUN_STATE_COLOR: Record<NodeRunStatus, string> = {
  running: '#f59e0b',
  success: '#22c55e',
  error: '#ef4444',
  skipped: '#eab308',
  pending: '#3b82f6',
}

// ============================================================
// Dimensões e formas
// ============================================================

export const NODE_RADIUS = 20
export const TRIGGER_RADIUS = '9999px 20px 20px 9999px'
export const SELECTED_RING_ALPHA = '45'
