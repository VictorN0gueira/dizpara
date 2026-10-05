import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { brtDateKey, formatBrtDateTime } from './brt-time.ts'

// O sistema segue o horário de Brasília (America/Sao_Paulo, UTC-3): nada que o cliente lê pode sair em UTC. As Edge Functions
// rodam em UTC, então o que importa é a VIRADA DO DIA: 00:00 UTC = 21:00 do dia anterior em Brasília.

Deno.test('formatBrtDateTime: converte UTC para Brasília no formato dd/mm/aaaa hh:mm', () => {
  assertEquals(formatBrtDateTime(new Date('2026-10-05T15:55:00.000Z')), '05/10/2026 12:55')
})

Deno.test('formatBrtDateTime: 02:30 UTC ainda é o dia ANTERIOR em Brasília (23:30)', () => {
  assertEquals(formatBrtDateTime(new Date('2026-10-05T02:30:00.000Z')), '04/10/2026 23:30')
})

Deno.test('formatBrtDateTime: 03:00 UTC é a meia-noite de Brasília e usa 00:00, não 24:00', () => {
  assertEquals(formatBrtDateTime(new Date('2026-10-05T03:00:00.000Z')), '05/10/2026 00:00')
})

Deno.test('formatBrtDateTime: vira o ano e o mês junto com o dia', () => {
  assertEquals(formatBrtDateTime(new Date('2027-01-01T01:15:00.000Z')), '31/12/2026 22:15')
  assertEquals(formatBrtDateTime(new Date('2026-11-01T00:05:00.000Z')), '31/10/2026 21:05')
})

Deno.test('formatBrtDateTime: sem rótulo de fuso no texto (quem chama escreve "horário de Brasília" se quiser)', () => {
  const out = formatBrtDateTime(new Date('2026-10-05T12:00:00.000Z'))
  assertEquals(/UTC|GMT|Z$/.test(out), false)
})

Deno.test('brtDateKey: a chave do dia é a data de BRASÍLIA (aaaa-mm-dd), não a de UTC', () => {
  assertEquals(brtDateKey(new Date('2026-10-05T02:59:59.000Z')), '2026-10-04')
  assertEquals(brtDateKey(new Date('2026-10-05T03:00:00.000Z')), '2026-10-05')
  assertEquals(brtDateKey(new Date('2026-12-31T23:30:00.000Z')), '2026-12-31')
  assertEquals(brtDateKey(new Date('2027-01-01T02:00:00.000Z')), '2026-12-31')
})
