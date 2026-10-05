// Regressão com MENSAGENS REAIS que pausaram leads em produção.
//
// Consultadas em 2026-10-05 após o incidente da Erica. 2 grupos:
//   A. FALSOS POSITIVOS que motivaram esta refatoração — detector novo não pode mais pausar.
//      Palavras do dicionário aparecendo DENTRO de outras ("chegada", "bastante", "basta enviar").
//   B. OPT-OUTS REAIS — gente que mandou "PARAR" ou "parar." sozinho. Esses TÊM que descadastrar.
//
// Se algum teste quebrar: o dicionário/detector regrediu.

import { assertEquals, assertStrictEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { detectOptOutSignal } from './detect.ts'

// ─── A. FALSOS POSITIVOS: NÃO PAUSAR ─────────────────────────────────────────

Deno.test('FALSO POSITIVO: "ordem de chegada" (Erica, 05/10 07:47) → null', () => {
  assertStrictEquals(
    detectOptOutSignal(
      'Sua consulta foi agendada para o dia 08/10, a partir das 09H O atendimento será realizado por ordem de chegada. Agradecemos pela preferência! 😊',
    ),
    null,
  )
})

Deno.test('FALSO POSITIVO: "basta enviar uma nova mensagem" → null', () => {
  // Pausou um lead real pela palavra "basta" dentro de "basta enviar".
  assertStrictEquals(
    detectOptOutSignal(
      'Agradecemos seu contato. Para tirar dúvidas ou falar sobre agendamentos, basta enviar uma nova mensagem. Bom dia!',
    ),
    null,
  )
})

Deno.test('FALSO POSITIVO: msg longa com "chega" DENTRO de "chegada" → null', () => {
  // Pausou um lead real: "respondidas por ordem de chegada".
  assertStrictEquals(
    detectOptOutSignal(
      'Olá! Bem-vindo à Oral Unic Ribeirão Preto! Nosso horário de atendimento é de SEGUNDA à SEXTA, das 8h às 12h e das 13:30 às 19h. (As mensagens são respondidas por ordem de chegada!)',
    ),
    null,
  )
})

Deno.test('FALSO POSITIVO: msg de boas-vindas com "chegada" → null', () => {
  assertStrictEquals(
    detectOptOutSignal(
      'Olá! Seja bem-vindo(a) ao atendimento da clínica Dra Juliana Toledo. Sou a secretária, como posso ajudar? Digite o número correspondente: 1 - Tratamento para queda de cabelos e Alopecias',
    ),
    null,
  )
})

Deno.test('FALSO POSITIVO: msg automática com rodapé do DizPara citado → null (caso 27/09)', () => {
  assertStrictEquals(
    detectOptOutSignal(
      'Oi! Isso é um teste real do sistema DizPara, pode ignorar 🙂  _Para não receber mais mensagens, responda PARAR._',
    ),
    null,
  )
})

// ─── B. OPT-OUTS REAIS: CONTINUAM DESCADASTRANDO ────────────────────────────

Deno.test('OPT-OUT REAL: "PARAR." sozinho → descadastra', () => {
  const s = detectOptOutSignal('PARAR.')!
  assertEquals(s.level, 'optout')
  assertEquals(s.phrase, 'parar')
})

Deno.test('OPT-OUT REAL: "parar." em minúsculas → descadastra', () => {
  assertEquals(detectOptOutSignal('parar.')!.level, 'optout')
})

Deno.test('OPT-OUT REAL: "_PARAR._" (itálico WhatsApp) → descadastra', () => {
  assertEquals(detectOptOutSignal('_PARAR._')!.level, 'optout')
})

Deno.test('OPT-OUT REAL: "Olá, bom dia! Tudo bem? PARAR." → descadastra', () => {
  // Lead que mandou cumprimento + opt-out. "PARAR" como palavra isolada é opt-out.
  assertEquals(detectOptOutSignal('Olá, bom dia! Tudo bem? PARAR.')!.level, 'optout')
})

Deno.test('OPT-OUT REAL: "*Bárbara:* PARAR" (prefixo de nome) → descadastra', () => {
  assertEquals(detectOptOutSignal('*Bárbara:* PARAR')!.level, 'optout')
})
