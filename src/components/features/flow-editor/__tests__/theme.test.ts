import { describe, it, expect } from 'vitest'
import { NODE_ACCENT, RUN_STATE_COLOR, NODE_RADIUS, TRIGGER_RADIUS } from '../theme'
import { ACTION_RESOURCES } from '../types'
import type { NodeRunStatus } from '../FlowRunContext'

describe('theme — NODE_ACCENT', () => {
  it('tem uma cor para cada resource de ação declarado em ACTION_RESOURCES', () => {
    for (const r of ACTION_RESOURCES) {
      expect(NODE_ACCENT[r.resource]).toMatch(/^#[0-9a-f]{6}$/i)
    }
  })

  it('tem cor para trigger, ai_agent e os três tipos de lógica', () => {
    expect(NODE_ACCENT.trigger).toMatch(/^#[0-9a-f]{6}$/i)
    expect(NODE_ACCENT.ai_agent).toMatch(/^#[0-9a-f]{6}$/i)
    expect(NODE_ACCENT.logic_if).toMatch(/^#[0-9a-f]{6}$/i)
    expect(NODE_ACCENT.logic_switch).toMatch(/^#[0-9a-f]{6}$/i)
    expect(NODE_ACCENT.logic_delay).toMatch(/^#[0-9a-f]{6}$/i)
  })
})

describe('theme — RUN_STATE_COLOR', () => {
  const statuses: NodeRunStatus[] = ['running', 'success', 'error', 'skipped', 'pending']
  it('tem uma cor para cada status de execução possível', () => {
    for (const s of statuses) {
      expect(RUN_STATE_COLOR[s]).toMatch(/^#[0-9a-f]{6}$/i)
    }
  })
})

describe('theme — dimensões', () => {
  it('define o raio padrão e o raio assimétrico de trigger', () => {
    expect(NODE_RADIUS).toBe(20)
    expect(TRIGGER_RADIUS).toBe('9999px 20px 20px 9999px')
  })
})
