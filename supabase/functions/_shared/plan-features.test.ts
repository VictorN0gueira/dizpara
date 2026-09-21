// Bloco E, Task 4: cobertura pro espelho server-side de canUseOfficialWhatsApp
// (ver comentário em plan-features.ts sobre por que é uma cópia, não um
// import direto de src/shared/lib/planFeatures.ts).
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { canUseOfficialWhatsApp } from './plan-features.ts'

Deno.test('canUseOfficialWhatsApp - false só para básico', () => {
  assertEquals(canUseOfficialWhatsApp('basico'), false)
})

Deno.test('canUseOfficialWhatsApp - true para inicial, pro e business', () => {
  // Fase 2 Bloco 1 (Task 2/3, 2026-09-21) liberou o Starter no canal
  // oficial -- espelho do mesmo teste em
  // src/shared/lib/__tests__/planFeatures.test.ts (agora só bloqueia
  // Básico, igual ao padrão de canUseAiQualify).
  assertEquals(canUseOfficialWhatsApp('inicial'), true)
  assertEquals(canUseOfficialWhatsApp('pro'), true)
  assertEquals(canUseOfficialWhatsApp('business'), true)
})

Deno.test('canUseOfficialWhatsApp - null/undefined/string desconhecida retorna false, não quebra', () => {
  assertEquals(canUseOfficialWhatsApp(null), false)
  assertEquals(canUseOfficialWhatsApp(undefined), false)
  assertEquals(canUseOfficialWhatsApp('algum_plano_futuro'), false)
})
