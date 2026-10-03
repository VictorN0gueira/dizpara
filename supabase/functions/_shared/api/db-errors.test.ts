// Testes da tradução de erro do banco para ApiError (mapRpcError).
// QA ao vivo de 2026-10-03: (1) o 429 do limite manual de ping/redeliver saía sem Retry-After;
// (2) a perdedora de uma corrida de pause/resume recebia 400 invalid_request em vez do 409 conflict
// que o caminho sequencial devolve para o mesmo estado.

import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { mapRpcError } from './db-errors.ts'

Deno.test('54000 com dica de espera: 429 com Retry-After, details e cabeçalhos X-RateLimit do limite manual', () => {
  const e = mapRpcError({ code: '54000', message: 'Muitas tentativas. Aguarde um minuto.', hint: 'retry_after_seconds:37' })
  assertEquals(e.status, 429)
  assertEquals(e.code, 'rate_limited')
  assertEquals(e.details, { limited_by: 'webhook_manual_actions', retry_after_seconds: 37 })
  assertEquals(e.headers?.['Retry-After'], '37')
  assertEquals(e.headers?.['X-RateLimit-Limit'], '20')
  assertEquals(e.headers?.['X-RateLimit-Remaining'], '0')
  assertEquals(e.headers?.['X-RateLimit-Reset'], '37')
})

Deno.test('54000 sem dica (outro uso do código) continua 429 simples, sem inventar espera', () => {
  const e = mapRpcError({ code: '54000', message: 'Máximo de 500 leads por grupo' })
  assertEquals(e.status, 429)
  assertEquals(e.details, undefined)
  assertEquals(e.headers, undefined)
  // dica malformada nunca vira cabeçalho
  for (const hint of ['retry_after_seconds:abc', 'retry_after_seconds:', 'retry_after_seconds:-5', 'retry_after_seconds:0', 'qualquer coisa']) {
    const bad = mapRpcError({ code: '54000', message: 'x', hint })
    assertEquals(bad.headers, undefined, hint)
  }
})

Deno.test('corrida de estado (pausar/retomar/reiniciar): P0001 de estado vira 409 conflict, igual ao caminho sequencial', () => {
  for (const message of [
    'Só é possível pausar campanhas em envio ou agendadas (atual: pausada)',
    'Campanha não está pausada (status atual: enviando)',
    'Pause a campanha antes de reiniciar',
  ]) {
    const e = mapRpcError({ code: 'P0001', message })
    assertEquals(e.status, 409, message)
    assertEquals(e.code, 'conflict', message)
    assertEquals(e.message, message)
  }
})

Deno.test('os outros P0001 não regridem: validação continua 400 e "não encontrado" continua 404', () => {
  const validation = mapRpcError({ code: 'P0001', message: 'Nome do endpoint deve ter entre 1 e 100 caracteres' })
  assertEquals([validation.status, validation.code], [400, 'invalid_request'])
  const missing = mapRpcError({ code: 'P0001', message: 'Campanha não encontrada' })
  assertEquals([missing.status, missing.code], [404, 'not_found'])
  // o texto do 409 é ANCORADO no começo: uma mensagem que só contém a frase continua 400
  const embedded = mapRpcError({ code: 'P0001', message: 'Erro: Pause a campanha antes de reiniciar' })
  assertEquals(embedded.status, 400)
})

// ─── revisão independente 2026-10-03 ──────────────────────────────────────────────────────────────

Deno.test('classe 22 inteira (data exception) vira 400, não 500: 22008, 22009, 22P05, 22001, 22003...', () => {
  for (const code of ['22008', '22009', '22P05', '22001', '22003', '22007', '22P02', '22021']) {
    const err = mapRpcError({ code, message: 'date/time field value out of range: "0000-01-01"' })
    assertEquals([err.status, err.code], [400, 'invalid_request'], code)
    assert(!err.message.includes('0000-01-01'), 'a mensagem do banco não pode vazar')
  }
  assertEquals(mapRpcError({ code: '23505', message: 'x' }).status, 409) // fora da classe 22: segue como era
})

Deno.test('42501 e 54000 do PRÓPRIO Postgres não vazam texto interno (só a mensagem escrita por nós sai)', () => {
  const nativeForbidden = mapRpcError({ code: '42501', message: 'permission denied for function api_secret_fn' })
  assertEquals(nativeForbidden.status, 403)
  assert(!nativeForbidden.message.includes('api_secret_fn'))
  const nativeRls = mapRpcError({ code: '42501', message: 'new row violates row-level security policy for table "leads"' })
  assert(!nativeRls.message.includes('leads'))
  assertEquals(mapRpcError({ code: '42501', message: 'Você não tem permissão para exportar leads.' }).message, 'Você não tem permissão para exportar leads.')

  // 54000 nativo ("index row size ... exceeds") não é limite de uso: 500 genérico, sem o nome do índice
  const nativeLimit = mapRpcError({ code: '54000', message: 'index row size 3000 exceeds btree version 4 maximum for index "leads_name_idx"' })
  assertEquals(nativeLimit.status, 500)
  assert(!nativeLimit.message.includes('leads_name_idx'))
  // as nossas continuam 429 (com e sem dica de espera)
  assertEquals(mapRpcError({ code: '54000', message: 'Muitas tentativas. Aguarde um minuto.' }).status, 429)
  assertEquals(mapRpcError({ code: '54000', message: 'x', hint: 'retry_after_seconds:12' }).status, 429)
})

Deno.test('reenvio de entrega de lead excluído (P0001) é conflito de estado: 409, não 400', () => {
  const err = mapRpcError({ code: 'P0001', message: 'O lead deste evento foi excluído: o evento não pode ser reenviado' })
  assertEquals([err.status, err.code], [409, 'conflict'])
})

Deno.test('o resto do mapeamento segue igual (limite de plano, permissão, erro desconhecido sem vazar detalhe)', () => {
  assertEquals(mapRpcError({ code: '23514', message: 'x', hint: 'plan_limit_exceeded:api_tokens' }).status, 402)
  assertEquals(mapRpcError({ code: '42501', message: 'sem permissão' }).status, 403)
  const unknown = mapRpcError({ code: 'XX000', message: 'relation "leads" does not exist' })
  assertEquals(unknown.status, 500)
  assert(!unknown.message.includes('leads'))
})
