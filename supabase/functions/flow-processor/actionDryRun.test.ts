import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { shouldSkipRealEffect } from './actionDryRun.ts'

Deno.test('shouldSkipRealEffect - dryRun=true pula lead/tag/group/campaign/whatsapp/email', () => {
  assertEquals(shouldSkipRealEffect('lead', false), true)
  assertEquals(shouldSkipRealEffect('tag', false), true)
  assertEquals(shouldSkipRealEffect('group', false), true)
  assertEquals(shouldSkipRealEffect('campaign', false), true)
  assertEquals(shouldSkipRealEffect('whatsapp', false), true)
  assertEquals(shouldSkipRealEffect('email', false), true)
})

Deno.test('shouldSkipRealEffect - dryRun=true NUNCA pula http', () => {
  assertEquals(shouldSkipRealEffect('http', false), false)
})

Deno.test('shouldSkipRealEffect - dryRun=false (execução real) nunca pula nada', () => {
  assertEquals(shouldSkipRealEffect('lead', true), false)
  assertEquals(shouldSkipRealEffect('whatsapp', true), false)
  assertEquals(shouldSkipRealEffect('http', true), false)
})
