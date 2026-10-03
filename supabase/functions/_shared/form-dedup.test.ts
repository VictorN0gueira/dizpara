// Testes da chave de dedup e da detecção de corrida do envio de formulário (submit-capture-form).
// QA ao vivo de 2026-10-03: 5 envios paralelos do MESMO e-mail davam 502 em 1-3 deles e o mesmo
// e-mail em outra caixa criava um 2º lead.

import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { formDedupKey, isLeadInsertRace } from './form-dedup.ts'

Deno.test('formDedupKey: e-mail em outra caixa e com espaços vira a MESMA chave', () => {
  const a = formDedupKey({ email: 'Pessoa@Exemplo.COM', phone: null, fieldsHash: 'h' })
  const b = formDedupKey({ email: '  pessoa@exemplo.com ', phone: null, fieldsHash: 'h' })
  assertEquals(a, 'pessoa@exemplo.com')
  assertEquals(a, b)
})

Deno.test('formDedupKey: sem e-mail usa o telefone; sem os dois usa o hash dos campos', () => {
  assertEquals(formDedupKey({ email: null, phone: '5581984451243', fieldsHash: 'abc' }), '5581984451243')
  assertEquals(formDedupKey({ email: '', phone: '', fieldsHash: 'abc' }), 'abc')
  assertEquals(formDedupKey({ email: null, phone: null, fieldsHash: 'abc' }), 'abc')
})

Deno.test('formDedupKey: e-mail tem prioridade sobre o telefone', () => {
  assertEquals(formDedupKey({ email: 'a@b.co', phone: '5581984451243', fieldsHash: 'h' }), 'a@b.co')
})

Deno.test('isLeadInsertRace: 23505 (índice único) e PGRST116 (trigger devolveu NULL) são corrida; o resto não', () => {
  assertEquals(isLeadInsertRace('23505'), true)
  assertEquals(isLeadInsertRace('PGRST116'), true)
  for (const other of ['42501', '23502', '23514', 'PGRST102', '', null, undefined]) {
    assertEquals(isLeadInsertRace(other), false, `não deveria tratar ${String(other)} como corrida`)
  }
})
