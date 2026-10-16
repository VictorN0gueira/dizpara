// src/shared/lib/prefetchRoutes.test.ts
import { describe, it, expect, vi, afterEach } from 'vitest'
import { shouldSkipPrefetch, prefetchCommonRoutes } from './prefetchRoutes'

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

// Achado ao vivo (segunda rodada, 2026-10-16): o CDP throttling ("Fast 3G" via
// chrome-devtools MCP) NÃO reflete em navigator.connection.effectiveType --
// a Network Information API continuou reportando "4g" mesmo com o throttle
// ativo, provando que shouldSkipPrefetch sozinho não cobre o caso real (nem
// todo navegador/conexão lenta é corretamente detectado). A causa raiz mais
// profunda é o timeout FORÇADO de 3s passado a requestIdleCallback: ele
// obriga o navegador a disparar o prefetch mesmo que a página ainda esteja
// genuinamente ocupada carregando os próprios chunks/dados críticos -- sem
// deadline, só dispara quando o navegador estiver de fato ocioso, nunca
// competindo com um carregamento em andamento.
describe('prefetchCommonRoutes (wiring)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('chama requestIdleCallback SEM timeout forçado', () => {
    const fakeRequestIdleCallback = vi.fn()
    vi.stubGlobal('requestIdleCallback', fakeRequestIdleCallback)
    prefetchCommonRoutes()
    expect(fakeRequestIdleCallback).toHaveBeenCalledTimes(1)
    expect(fakeRequestIdleCallback.mock.calls[0][1]).toBeUndefined()
  })
})
