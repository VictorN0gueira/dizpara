import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { chipPersona } from './chip-persona.ts'

Deno.test('chipPersona - determinístico para o mesmo instanceId', () => {
  const a = chipPersona('inst-123')
  const b = chipPersona('inst-123')
  assertEquals(a, b)
})

Deno.test('chipPersona - instancias diferentes geram personas diferentes', () => {
  const cadences = new Set<number>()
  const rests = new Set<number>()
  const typings = new Set<number>()
  for (let i = 0; i < 20; i++) {
    const p = chipPersona(`inst-${i}`)
    cadences.add(p.cadenceMultiplier)
    rests.add(p.restThreshold)
    typings.add(p.typingMsPerChar)
  }
  assertEquals(cadences.size > 1, true)
  assertEquals(rests.size > 1, true)
  assertEquals(typings.size > 1, true)
})

Deno.test('chipPersona - cadenceMultiplier fica em [0.85, 1.15]', () => {
  for (let i = 0; i < 50; i++) {
    const p = chipPersona(`inst-${i}`)
    assertEquals(p.cadenceMultiplier >= 0.85 && p.cadenceMultiplier <= 1.15, true)
  }
})

Deno.test('chipPersona - restThreshold fica em [18, 32]', () => {
  for (let i = 0; i < 50; i++) {
    const p = chipPersona(`inst-${i}`)
    assertEquals(p.restThreshold >= 18 && p.restThreshold <= 32, true)
  }
})

Deno.test('chipPersona - typingMsPerChar fica em [45, 65]', () => {
  for (let i = 0; i < 50; i++) {
    const p = chipPersona(`inst-${i}`)
    assertEquals(p.typingMsPerChar >= 45 && p.typingMsPerChar <= 65, true)
  }
})
