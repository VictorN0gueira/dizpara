import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { evaluateInteractiveGate, campaignTypeAllowsInteractive } from './interactive-gate.ts'

function daysAgo(n: number, now: Date): string {
  return new Date(now.getTime() - n * 86_400_000).toISOString()
}

Deno.test('evaluateInteractiveGate - sem connectedAt bloqueia', () => {
  const gate = evaluateInteractiveGate(null)
  assertEquals(gate.allowed, false)
  assertEquals(gate.reason, 'no_connection')
})

Deno.test('evaluateInteractiveGate - dia 10 (ainda em warmup) bloqueia', () => {
  const now = new Date('2026-01-15T12:00:00Z')
  // connectedAt 9 dias atrás → dayNumber = floor(9)+1 = 10
  const gate = evaluateInteractiveGate(daysAgo(9, now), now)
  assertEquals(gate.allowed, false)
  assertEquals(gate.reason, 'warmup')
  assertEquals(gate.dayNumber, 10)
})

Deno.test('evaluateInteractiveGate - dia 11 (maduro) libera', () => {
  const now = new Date('2026-01-15T12:00:00Z')
  // connectedAt 10 dias atrás → dayNumber = floor(10)+1 = 11
  const gate = evaluateInteractiveGate(daysAgo(10, now), now)
  assertEquals(gate.allowed, true)
  assertEquals(gate.reason, 'ok')
  assertEquals(gate.dayNumber, 11)
})

Deno.test('evaluateInteractiveGate - unlocksAt é exatamente connectedAt + 10 dias', () => {
  const now = new Date('2026-01-15T12:00:00Z')
  const connectedAt = daysAgo(2, now) // dia 3, ainda em warmup
  const gate = evaluateInteractiveGate(connectedAt, now)
  assertEquals(gate.allowed, false)
  const expected = new Date(new Date(connectedAt).getTime() + 10 * 86_400_000).toISOString()
  assertEquals(gate.unlocksAt, expected)
})

Deno.test('evaluateInteractiveGate - dia 1 (warmup) libera quando unrestricted=true (Modo Livre)', () => {
  const now = new Date('2026-01-15T12:00:00Z')
  const gate = evaluateInteractiveGate(daysAgo(0, now), now, true)
  assertEquals(gate.allowed, true)
  assertEquals(gate.reason, 'ok')
})

Deno.test('evaluateInteractiveGate - unrestricted=false (default) preserva o bloqueio de warmup', () => {
  const now = new Date('2026-01-15T12:00:00Z')
  const gate = evaluateInteractiveGate(daysAgo(0, now), now, false)
  assertEquals(gate.allowed, false)
  assertEquals(gate.reason, 'warmup')
})

Deno.test('campaignTypeAllowsInteractive - marketing e sequence permitidos, prospecting não', () => {
  assertEquals(campaignTypeAllowsInteractive('marketing'), true)
  assertEquals(campaignTypeAllowsInteractive('sequence'), true)
  assertEquals(campaignTypeAllowsInteractive('prospecting'), false)
})
