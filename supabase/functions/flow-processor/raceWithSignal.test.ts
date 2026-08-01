import { assertEquals, assertRejects } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { raceWithSignal } from './ai-agent-handler.ts'

// Fase 25.1 (Ultimate Code Review — ALTO): raceWithSignal é o que impede
// executeHttpTool/executeMcpTool/executeKnowledgeBaseTool (cada um com seu
// próprio timeout/retry interno) de manter o nó ai_agent inteiro esperando
// além do timeout_sec configurado.

Deno.test('raceWithSignal - resolve normalmente quando o signal nunca aborta', async () => {
  const controller = new AbortController()
  const result = await raceWithSignal(Promise.resolve('ok'), controller.signal)
  assertEquals(result, 'ok')
})

Deno.test('raceWithSignal - rejeita com AbortError se o signal aborta antes da promise resolver', async () => {
  const controller = new AbortController()
  const slowPromise = new Promise<string>((resolve) => setTimeout(() => resolve('tarde demais'), 200))
  const racePromise = raceWithSignal(slowPromise, controller.signal)
  setTimeout(() => controller.abort(), 10)
  const err = await assertRejects(() => racePromise)
  assertEquals((err as Error).name, 'AbortError')
})

Deno.test('raceWithSignal - rejeita imediatamente se o signal já estava abortado', async () => {
  const controller = new AbortController()
  controller.abort()
  const err = await assertRejects(() => raceWithSignal(Promise.resolve('nunca chega'), controller.signal))
  assertEquals((err as Error).name, 'AbortError')
})

Deno.test('raceWithSignal - propaga rejeição normal da promise quando o signal não aborta', async () => {
  const controller = new AbortController()
  const err = await assertRejects(() => raceWithSignal(Promise.reject(new Error('falha real da tool')), controller.signal))
  assertEquals((err as Error).message, 'falha real da tool')
})
