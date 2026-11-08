import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { shouldSkipRealEffect, dryRunMediaOutput } from './actionDryRun.ts'
import type { MediaDropReason } from '../_shared/media-url-guard.ts'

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

// --- aviso de mídia descartada no "testar nó" ---

Deno.test('dryRunMediaOutput - mídia liberada ou ausente não gera aviso', () => {
  assertEquals(dryRunMediaOutput({ url: 'https://cdn.exemplo.com.br/a.png', blocked: false }), {})
  assertEquals(dryRunMediaOutput({ url: '', blocked: false }), {})
})

Deno.test('dryRunMediaOutput - mídia recusada avisa o motivo e que a mensagem sairia só com o texto', () => {
  const casos: [MediaDropReason, string][] = [
    ['blocked', 'não é uma URL pública'],
    ['protocol', 'não é uma URL http(s) válida'],
    ['unresolved', 'DNS sem resposta'],
  ]
  for (const [reason, trecho] of casos) {
    const saida = dryRunMediaOutput({ url: '', blocked: true, reason })
    assertEquals(saida.media_dropped, true, reason)
    assertEquals(saida.media_drop_reason, reason, reason)
    assertEquals(String(saida.media_aviso).includes(trecho), true, reason)
    assertEquals(String(saida.media_aviso).includes('só com o texto'), true, reason)
  }
})

Deno.test('dryRunMediaOutput - sem `reason` cai em "blocked" e NUNCA devolve a URL (que pode carregar token)', () => {
  const saida = dryRunMediaOutput({ url: 'https://x.exemplo.com/a.png?token=SEGREDO', blocked: true })
  assertEquals(saida.media_drop_reason, 'blocked')
  assertEquals(JSON.stringify(saida).includes('SEGREDO'), false)
  assertEquals(JSON.stringify(saida).includes('x.exemplo.com'), false)
})
