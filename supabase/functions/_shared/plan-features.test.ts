// Bloco E, Task 4: cobertura pro espelho server-side de canUseOfficialWhatsApp
// (ver comentário em plan-features.ts sobre por que é uma cópia, não um
// import direto de src/shared/lib/planFeatures.ts).
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { canUseOfficialWhatsApp } from './plan-features.ts'

Deno.test('canUseOfficialWhatsApp - false para básico e inicial', () => {
  assertEquals(canUseOfficialWhatsApp('basico'), false)
  assertEquals(canUseOfficialWhatsApp('inicial'), false)
})

Deno.test('canUseOfficialWhatsApp - true só para pro e business', () => {
  assertEquals(canUseOfficialWhatsApp('pro'), true)
  assertEquals(canUseOfficialWhatsApp('business'), true)
})

Deno.test('canUseOfficialWhatsApp - null/undefined/string desconhecida retorna false, não quebra', () => {
  assertEquals(canUseOfficialWhatsApp(null), false)
  assertEquals(canUseOfficialWhatsApp(undefined), false)
  assertEquals(canUseOfficialWhatsApp('algum_plano_futuro'), false)
})
