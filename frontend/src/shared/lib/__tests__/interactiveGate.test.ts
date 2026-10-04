import { describe, it, expect } from 'vitest'
import { evaluateInteractiveGate, campaignTypeAllowsInteractive } from '../interactiveGate'

// Mesma tabela de casos de supabase/functions/_shared/interactive-gate.test.ts (Deno).

function daysAgo(n: number, now: Date): string {
  return new Date(now.getTime() - n * 86_400_000).toISOString()
}

describe('evaluateInteractiveGate', () => {
  it('sem connectedAt bloqueia', () => {
    const gate = evaluateInteractiveGate(null)
    expect(gate.allowed).toBe(false)
    expect(gate.reason).toBe('no_connection')
  })

  it('dia 10 (ainda em warmup) bloqueia', () => {
    const now = new Date('2026-01-15T12:00:00Z')
    const gate = evaluateInteractiveGate(daysAgo(9, now), now)
    expect(gate.allowed).toBe(false)
    expect(gate.reason).toBe('warmup')
    expect(gate.dayNumber).toBe(10)
  })

  it('dia 11 (maduro) libera', () => {
    const now = new Date('2026-01-15T12:00:00Z')
    const gate = evaluateInteractiveGate(daysAgo(10, now), now)
    expect(gate.allowed).toBe(true)
    expect(gate.reason).toBe('ok')
    expect(gate.dayNumber).toBe(11)
  })

  it('unlocksAt é exatamente connectedAt + 10 dias', () => {
    const now = new Date('2026-01-15T12:00:00Z')
    const connectedAt = daysAgo(2, now)
    const gate = evaluateInteractiveGate(connectedAt, now)
    expect(gate.allowed).toBe(false)
    const expected = new Date(new Date(connectedAt).getTime() + 10 * 86_400_000).toISOString()
    expect(gate.unlocksAt).toBe(expected)
  })
})

describe('campaignTypeAllowsInteractive', () => {
  it('marketing e sequence permitidos, prospecting não', () => {
    expect(campaignTypeAllowsInteractive('marketing')).toBe(true)
    expect(campaignTypeAllowsInteractive('sequence')).toBe(true)
    expect(campaignTypeAllowsInteractive('prospecting')).toBe(false)
  })
})
