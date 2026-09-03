import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { interpretQueueRow, backoffMs } from './google-api-queue-client.ts'

Deno.test('interpretQueueRow - row nulo ainda não assentou', () => {
  assertEquals(interpretQueueRow(null), { settled: false })
})

Deno.test('interpretQueueRow - status pending ainda não assentou', () => {
  assertEquals(interpretQueueRow({ status: 'pending', result: null, error: null }), { settled: false })
})

Deno.test('interpretQueueRow - status processing ainda não assentou', () => {
  assertEquals(interpretQueueRow({ status: 'processing', result: null, error: null }), { settled: false })
})

Deno.test('interpretQueueRow - status done retorna sucesso com o result', () => {
  assertEquals(
    interpretQueueRow({ status: 'done', result: { places: [] }, error: null }),
    { settled: true, ok: true, result: { places: [] }, error: null },
  )
})

Deno.test('interpretQueueRow - status failed retorna falha com a mensagem de erro', () => {
  assertEquals(
    interpretQueueRow({ status: 'failed', result: null, error: 'Google fora do ar' }),
    { settled: true, ok: false, result: null, error: 'Google fora do ar' },
  )
})

Deno.test('interpretQueueRow - status failed sem mensagem usa fallback genérico', () => {
  assertEquals(
    interpretQueueRow({ status: 'failed', result: null, error: null }),
    { settled: true, ok: false, result: null, error: 'Pedido falhou na fila' },
  )
})

Deno.test('backoffMs - primeira tentativa usa o piso', () => {
  assertEquals(backoffMs(1), 500)
})

Deno.test('backoffMs - dobra a cada tentativa', () => {
  assertEquals(backoffMs(2), 1000)
  assertEquals(backoffMs(3), 2000)
})

Deno.test('backoffMs - nunca passa do teto de 5000ms', () => {
  assertEquals(backoffMs(10), 5000)
})
