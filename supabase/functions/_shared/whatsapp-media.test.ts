import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { MIME_MAP, composingDelayMs } from './whatsapp-media.ts'

Deno.test('MIME_MAP - resolve extensões comuns de documento', () => {
  assertEquals(MIME_MAP.pdf, 'application/pdf')
  assertEquals(MIME_MAP.docx, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
})

Deno.test('composingDelayMs - texto vazio ou nulo retorna o piso mínimo', () => {
  const a = composingDelayMs('')
  const b = composingDelayMs(null)
  const c = composingDelayMs(undefined)
  assertEquals(a >= 1000 && a <= 1900, true)
  assertEquals(b >= 1000 && b <= 1900, true)
  assertEquals(c >= 1000 && c <= 1900, true)
})

Deno.test('composingDelayMs - nunca retorna menos que 1000ms', () => {
  for (let i = 0; i < 30; i++) {
    assertEquals(composingDelayMs('a') >= 1000, true)
  }
})

Deno.test('composingDelayMs - texto muito longo é limitado ao teto (8000ms base + até 20% jitter)', () => {
  const longText = 'x'.repeat(1000) // base = min(8000, max(1500, 1000*55)) = 8000
  for (let i = 0; i < 30; i++) {
    const d = composingDelayMs(longText)
    assertEquals(d <= 8000 * 1.2, true)
  }
})

Deno.test('composingDelayMs - texto curto usa o piso de 1500ms de base antes do jitter', () => {
  // 10 chars * 55ms = 550ms, abaixo do piso de 1500ms de base
  for (let i = 0; i < 30; i++) {
    const d = composingDelayMs('curtinho!!')
    assertEquals(d >= 1000 && d <= 1500 * 1.2, true)
  }
})
