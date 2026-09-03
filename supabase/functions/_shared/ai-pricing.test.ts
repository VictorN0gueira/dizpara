import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { calculateAiCost } from './ai-pricing.ts'

Deno.test('calculateAiCost - modelo de chat com input e output', () => {
  const result = calculateAiCost('gpt-4o-mini', { inputTokens: 1_000_000, outputTokens: 1_000_000 })
  assertEquals(result.costKnown, true)
  assertEquals(result.costUsd, 0.15 + 0.60)
})

Deno.test('calculateAiCost - embedding so tem input', () => {
  const result = calculateAiCost('text-embedding-3-small', { inputTokens: 1_000_000 })
  assertEquals(result.costKnown, true)
  assertEquals(result.costUsd, 0.02)
})

Deno.test('calculateAiCost - whisper cobra por segundo de audio, proporcional', () => {
  const result = calculateAiCost('whisper-1', { audioSeconds: 30 })
  assertEquals(result.costKnown, true)
  // 30s = 0.5 min * 0.006 USD/min
  assertEquals(result.costUsd, 0.003)
})

Deno.test('calculateAiCost - audio curto (5s) nao arredonda pra minuto cheio', () => {
  const result = calculateAiCost('whisper-1', { audioSeconds: 5 })
  assertEquals(result.costKnown, true)
  assertEquals(Math.abs(result.costUsd - (5 / 60) * 0.006) < 1e-9, true)
})

Deno.test('calculateAiCost - modelo desconhecido retorna costKnown false e custo zero', () => {
  const result = calculateAiCost('modelo-que-nao-existe', { inputTokens: 1000 })
  assertEquals(result.costKnown, false)
  assertEquals(result.costUsd, 0)
})

Deno.test('calculateAiCost - zero tokens retorna custo zero mas costKnown true', () => {
  const result = calculateAiCost('gpt-4o-mini', {})
  assertEquals(result.costKnown, true)
  assertEquals(result.costUsd, 0)
})
