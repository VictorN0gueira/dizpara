import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { applyVolumeRange, stepDownSpeed } from './warmup.ts'

Deno.test('stepDownSpeed - 0 passos não muda nada', () => {
  assertEquals(stepDownSpeed('rapido', 0), 'rapido')
})

Deno.test('stepDownSpeed - 1 passo desce um degrau', () => {
  assertEquals(stepDownSpeed('rapido', 1), 'medio')
  assertEquals(stepDownSpeed('medio', 1), 'lento')
  assertEquals(stepDownSpeed('lento', 1), 'muito_lento')
})

Deno.test('stepDownSpeed - 2 passos desce dois degraus', () => {
  assertEquals(stepDownSpeed('rapido', 2), 'lento')
})

Deno.test('stepDownSpeed - nunca desce abaixo de muito_lento', () => {
  assertEquals(stepDownSpeed('muito_lento', 1), 'muito_lento')
  assertEquals(stepDownSpeed('rapido', 10), 'muito_lento')
})

Deno.test('applyVolumeRange - chip novo (nunca enviou, sem amostra de resposta) mantém o teto', () => {
  const result = applyVolumeRange({ ceiling: 15, replyRatePct: null, daysSinceLastSend: null, activeDays7d: 0 })
  assertEquals(result, 15)
})

Deno.test('applyVolumeRange - resposta boa e uso diario continuo mantem o teto (nao quebra nada)', () => {
  const result = applyVolumeRange({ ceiling: 1000, replyRatePct: 8, daysSinceLastSend: 0.2, activeDays7d: 7 })
  assertEquals(result, 1000)
})

Deno.test('applyVolumeRange - resposta muito ruim derruba pro piso (metade do teto)', () => {
  const result = applyVolumeRange({ ceiling: 1000, replyRatePct: 1, daysSinceLastSend: 0.2, activeDays7d: 7 })
  assertEquals(result, 500)
})

Deno.test('applyVolumeRange - resposta entre 2% e 5% interpola entre piso e teto', () => {
  const result = applyVolumeRange({ ceiling: 1000, replyRatePct: 3.5, daysSinceLastSend: 0.2, activeDays7d: 7 })
  assertEquals(result > 500 && result < 1000, true)
})

Deno.test('applyVolumeRange - chip parado 3 semanas nao dispara direto no teto', () => {
  const result = applyVolumeRange({ ceiling: 1000, replyRatePct: null, daysSinceLastSend: 21, activeDays7d: 0 })
  assertEquals(result, 500) // satura no piso bem antes dos 21 dias (saturação em 14)
})

Deno.test('applyVolumeRange - chip que acabou de voltar (1 dia ativo em 7) recupera pouco, nao tudo de uma vez', () => {
  const result = applyVolumeRange({ ceiling: 1000, replyRatePct: null, daysSinceLastSend: 0.5, activeDays7d: 1 })
  assertEquals(result < 700, true)
  assertEquals(result >= 500, true)
})

Deno.test('applyVolumeRange - nunca ultrapassa o teto recebido', () => {
  for (const replyRatePct of [null, 0, 3, 5, 10, 50]) {
    for (const daysSinceLastSend of [null, 0, 1, 5, 30]) {
      for (const activeDays7d of [0, 3, 7]) {
        const result = applyVolumeRange({ ceiling: 250, replyRatePct, daysSinceLastSend, activeDays7d })
        assertEquals(result <= 250, true)
        assertEquals(result >= 125, true)
      }
    }
  }
})

Deno.test('applyVolumeRange - teto infinito (nao deveria ocorrer hoje, mas nao quebra) passa intacto', () => {
  assertEquals(applyVolumeRange({ ceiling: Infinity, replyRatePct: 1, daysSinceLastSend: 30, activeDays7d: 0 }), Infinity)
})
