import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { formatCompletionDuration, buildCompletionMessageBody } from './campaign-completion-message.ts'

Deno.test('formatCompletionDuration - minutos', () => {
  assertEquals(formatCompletionDuration(15 * 60_000), '15min')
})

Deno.test('formatCompletionDuration - horas e minutos', () => {
  assertEquals(formatCompletionDuration(90 * 60_000), '1h30min')
})

Deno.test('formatCompletionDuration - horas exatas, sem minutos', () => {
  assertEquals(formatCompletionDuration(120 * 60_000), '2h')
})

Deno.test('formatCompletionDuration - dias e horas', () => {
  assertEquals(formatCompletionDuration((25 * 60 + 30) * 60_000), '1 dia e 1h')
})

Deno.test('formatCompletionDuration - dias exatos, sem horas', () => {
  assertEquals(formatCompletionDuration(48 * 60 * 60_000), '2 dias')
})

Deno.test('formatCompletionDuration - zero ou negativo retorna —', () => {
  assertEquals(formatCompletionDuration(0), '—')
  assertEquals(formatCompletionDuration(-1000), '—')
})

Deno.test('buildCompletionMessageBody - caso completo (sucesso, com dispatcher, com duração)', () => {
  const startedAt = new Date(Date.now() - 90 * 60_000).toISOString()
  const body = buildCompletionMessageBody({
    sent: 100, total: 100, failed: 0, startedAt, dispatcherName: 'Ana', unit: 'mensagens enviadas',
  })
  assertEquals(body, '100 de 100 mensagens enviadas com sucesso · disparada por Ana · duração 1h30min · 100% de entrega.')
})

Deno.test('buildCompletionMessageBody - com falhas', () => {
  const startedAt = new Date(Date.now() - 60 * 60_000).toISOString()
  const body = buildCompletionMessageBody({
    sent: 80, total: 100, failed: 20, startedAt, dispatcherName: null, unit: 'e-mails enviados',
  })
  assertEquals(body, '80 de 100 e-mails enviados · 20 falhas · duração 1h · 80% de entrega.')
})

Deno.test('buildCompletionMessageBody - 1 falha usa singular', () => {
  const body = buildCompletionMessageBody({
    sent: 9, total: 10, failed: 1, startedAt: null, dispatcherName: null, unit: 'mensagens enviadas',
  })
  assertEquals(body, '9 de 10 mensagens enviadas · 1 falha · 90% de entrega.')
})

Deno.test('buildCompletionMessageBody - sem startedAt omite a duração', () => {
  const body = buildCompletionMessageBody({
    sent: 5, total: 5, failed: 0, startedAt: null, dispatcherName: null, unit: 'mensagens enviadas',
  })
  assertEquals(body, '5 de 5 mensagens enviadas com sucesso · 100% de entrega.')
})

Deno.test('buildCompletionMessageBody - total 0 não divide por zero', () => {
  const body = buildCompletionMessageBody({
    sent: 0, total: 0, failed: 0, startedAt: null, dispatcherName: null, unit: 'mensagens enviadas',
  })
  assertEquals(body, '0 de 0 mensagens enviadas com sucesso · 0% de entrega.')
})

Deno.test('buildCompletionMessageBody - prefix (sequência)', () => {
  const body = buildCompletionMessageBody({
    sent: 3, total: 3, failed: 0, startedAt: null, dispatcherName: null, unit: 'envios', prefix: 'Sequência concluída',
  })
  assertEquals(body, 'Sequência concluída: 3 de 3 envios com sucesso · 100% de entrega.')
})

Deno.test('buildCompletionMessageBody - startedAt no futuro (duração <= 0) omite a nota de duração', () => {
  const startedAt = new Date(Date.now() + 60_000).toISOString()
  const body = buildCompletionMessageBody({
    sent: 5, total: 5, failed: 0, startedAt, dispatcherName: null, unit: 'mensagens enviadas',
  })
  assertEquals(body, '5 de 5 mensagens enviadas com sucesso · 100% de entrega.')
})
