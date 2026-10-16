// src/shared/lib/prefetchRoutes.test.ts
import { describe, it, expect } from 'vitest'
import { shouldSkipPrefetch } from './prefetchRoutes'

// Achado ao vivo (trace de performance, Fast 3G + CPU 4x no /connections real):
// prefetchCommonRoutes() baixa 4 chunks de página inteira (+ dezenas de
// sub-chunks transitivos) via requestIdleCallback com timeout forçado de 3s --
// em conexão lenta isso compete por banda com o chunk/dados da página que o
// usuário está REALMENTE esperando, estendendo o LCP de ~1s pra 9,4s (quase
// tudo "render delay" de fila de rede, não processamento). shouldSkipPrefetch
// decide se o prefetch agressivo deve ser pulado nesse ciclo.
describe('shouldSkipPrefetch', () => {
  it('sem Network Information API (connection undefined) -> nunca pula (comportamento de sempre)', () => {
    expect(shouldSkipPrefetch(undefined)).toBe(false)
    expect(shouldSkipPrefetch(null)).toBe(false)
  })

  it('saveData true -> pula, independente do effectiveType', () => {
    expect(shouldSkipPrefetch({ saveData: true, effectiveType: '4g' })).toBe(true)
  })

  it('effectiveType 3g/2g/slow-2g -> pula', () => {
    expect(shouldSkipPrefetch({ effectiveType: '3g' })).toBe(true)
    expect(shouldSkipPrefetch({ effectiveType: '2g' })).toBe(true)
    expect(shouldSkipPrefetch({ effectiveType: 'slow-2g' })).toBe(true)
  })

  it('effectiveType 4g (ou ausente) sem saveData -> nao pula', () => {
    expect(shouldSkipPrefetch({ effectiveType: '4g' })).toBe(false)
    expect(shouldSkipPrefetch({})).toBe(false)
  })
})
