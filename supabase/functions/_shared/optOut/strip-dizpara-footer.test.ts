// Testes do stripDizparaFooter — remove o rodapé que o próprio DizPara anexa aos envios
// ANTES de o detector analisar a mensagem recebida.
//
// Lição 2026-09-27: cliente respondeu citando o rodapé ("responda PARAR") e o
// detector antigo pausou o envio da própria lead por engano. Agora o rodapé sai
// antes de qualquer análise.
//
// Importador único: _shared/optOut/detect.ts (Task 3).

import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { stripDizparaFooter } from './strip-dizpara-footer.ts'

Deno.test('remove rodapé canônico "Para não receber mais mensagens, responda PARAR"', () => {
  const input = 'Oi!! Veja essa promoção.\n\n_Para não receber mais mensagens, responda PARAR._'
  assertEquals(stripDizparaFooter(input).trim(), 'Oi!! Veja essa promoção.')
})

Deno.test('remove quando a resposta do cliente CITA o rodapé (caso 27/09)', () => {
  const input = 'Oi vi aqui "Para não receber mais mensagens, responda PARAR" quero saber mais'
  const out = stripDizparaFooter(input)
  // o rodapé citado some; o texto do cliente fica.
  assertEquals(out.toLowerCase().includes('responda parar'), false)
  assertEquals(out.includes('quero saber mais'), true)
})

Deno.test('remove variantes (sem acento, maiúsculas, com ou sem itálico/negrito)', () => {
  const variantes = [
    '_Para nao receber mais mensagens, responda PARAR._',
    'PARA NAO RECEBER MAIS MENSAGENS RESPONDA PARAR',
    '*Para não receber mais mensagens, responda PARAR.*',
    'Para não receber mais mensagens responda PARAR',
  ]
  for (const v of variantes) {
    assertEquals(
      stripDizparaFooter('oi\n\n' + v).trim(),
      'oi',
      `variante não removida: ${v}`,
    )
  }
})

Deno.test('remove rodapé de EMAIL (link dizpara.com/descadastrar)', () => {
  const input = 'oi\n\n--\nSe não quiser mais receber: dizpara.com/descadastrar/abc123'
  const out = stripDizparaFooter(input)
  assertEquals(out.toLowerCase().includes('dizpara.com/descadastrar'), false)
})

Deno.test('mensagem sem rodapé devolve igual', () => {
  assertEquals(stripDizparaFooter('mensagem normal'), 'mensagem normal')
})

Deno.test('mensagem vazia devolve vazia', () => {
  assertEquals(stripDizparaFooter(''), '')
  assertEquals(stripDizparaFooter('   ').trim(), '')
})

Deno.test('NUNCA remove uma palavra solta ("parar") que o cliente escreveu de verdade', () => {
  // regressão importante: o strip NÃO pode comer "parar" sozinho, só o rodapé inteiro.
  const input = 'parar'
  assertEquals(stripDizparaFooter(input), 'parar')
})

Deno.test('rodapé no meio da mensagem também sai (cliente que coloca texto depois)', () => {
  const input = 'olha\n_Para não receber mais mensagens, responda PARAR._\nainda tenho dúvida'
  const out = stripDizparaFooter(input)
  assertEquals(out.toLowerCase().includes('responda parar'), false)
  assertEquals(out.includes('ainda tenho dúvida'), true)
})
