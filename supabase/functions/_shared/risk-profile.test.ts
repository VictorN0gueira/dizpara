import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { getHealthThrottle, isRiskProfile, isUnrestricted } from './risk-profile.ts'

Deno.test('isRiskProfile - aceita os 4 valores válidos', () => {
  assertEquals(isRiskProfile('conservador'), true)
  assertEquals(isRiskProfile('equilibrado'), true)
  assertEquals(isRiskProfile('agressivo'), true)
  assertEquals(isRiskProfile('livre'), true)
})

Deno.test('isRiskProfile - rejeita valores inválidos', () => {
  assertEquals(isRiskProfile('agressivissimo'), false)
  assertEquals(isRiskProfile(null), false)
  assertEquals(isRiskProfile(undefined), false)
  assertEquals(isRiskProfile(42), false)
})

Deno.test('isUnrestricted - só livre é true', () => {
  assertEquals(isUnrestricted('livre'), true)
  assertEquals(isUnrestricted('conservador'), false)
  assertEquals(isUnrestricted('equilibrado'), false)
  assertEquals(isUnrestricted('agressivo'), false)
})

Deno.test('getHealthThrottle - livre nunca dispara, mesmo com score 0', () => {
  assertEquals(getHealthThrottle('livre', 0), null)
})

Deno.test('getHealthThrottle - score saudável não dispara em nenhum perfil', () => {
  assertEquals(getHealthThrottle('conservador', 100), null)
  assertEquals(getHealthThrottle('equilibrado', 100), null)
  assertEquals(getHealthThrottle('agressivo', 100), null)
})

Deno.test('getHealthThrottle - conservador dispara mais cedo que equilibrado e agressivo', () => {
  // score 60: conservador já freia, equilibrado e agressivo ainda não
  assertEquals(getHealthThrottle('conservador', 60)?.speedStepDown, 1)
  assertEquals(getHealthThrottle('equilibrado', 60), null)
  assertEquals(getHealthThrottle('agressivo', 60), null)
})

Deno.test('getHealthThrottle - equilibrado dispara antes de agressivo', () => {
  assertEquals(getHealthThrottle('equilibrado', 40)?.speedStepDown, 1)
  assertEquals(getHealthThrottle('agressivo', 40), null)
})

Deno.test('getHealthThrottle - escolhe o patamar mais severo quando o score é bem baixo', () => {
  const t = getHealthThrottle('equilibrado', 10)
  assertEquals(t?.speedStepDown, 2)
  assertEquals(t?.capMultiplier, 0.5)
})

Deno.test('getHealthThrottle - agressivo só freia em score muito baixo', () => {
  assertEquals(getHealthThrottle('agressivo', 29)?.speedStepDown, 1)
  assertEquals(getHealthThrottle('agressivo', 14)?.speedStepDown, 2)
})
