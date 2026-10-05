// Testes dos achados dos 2 revisores sêniores em 2026-10-05.
//
// Cada bloco cobre UM achado. Se qualquer teste quebrar, estamos regredindo.

import { assertEquals, assertStrictEquals, assert } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { detectOptOutSignal } from './detect.ts'
import { stripDizparaFooter } from './strip-dizpara-footer.ts'

// ────────────────────────────────────────────────────────────────────────────
// F1 — palavra solta em frase LONGA não pode virar optout irreversível.
// Essas frases foram enumeradas pelo revisor sênior; cada uma causava descadastro
// permanente antes do fix de "isStandaloneInSegment".
// ────────────────────────────────────────────────────────────────────────────

Deno.test('F1 — "cancela minha reunião amanhã" vira PAUSE (reversível), não optout', () => {
  assertEquals(detectOptOutSignal('cancela minha reunião amanhã')!.level, 'pause')
})

Deno.test('F1 — "Posso cancelar quando eu quiser?" vira PAUSE', () => {
  assertEquals(detectOptOutSignal('Posso cancelar quando eu quiser?')!.level, 'pause')
})

Deno.test('F1 — "não vou cancelar" vira PAUSE', () => {
  assertEquals(detectOptOutSignal('não vou cancelar')!.level, 'pause')
})

Deno.test('F1 — "não precisa cancelar nada" vira PAUSE', () => {
  assertEquals(detectOptOutSignal('não precisa cancelar nada')!.level, 'pause')
})

Deno.test('F1 — "Quando o pedido vai sair?" vira PAUSE', () => {
  assertEquals(detectOptOutSignal('Quando o pedido vai sair?')!.level, 'pause')
})

Deno.test('F1 — "Vou sair de férias, depois falamos" vira PAUSE', () => {
  assertEquals(detectOptOutSignal('Vou sair de férias, depois falamos')!.level, 'pause')
})

Deno.test('F1 — "Tem como remover a taxa de adesão?" vira PAUSE', () => {
  assertEquals(detectOptOutSignal('Tem como remover a taxa de adesão?')!.level, 'pause')
})

Deno.test('F1 — "Não vou parar de usar o sistema de vocês" vira PAUSE', () => {
  assertEquals(detectOptOutSignal('Não vou parar de usar o sistema de vocês')!.level, 'pause')
})

Deno.test('F1 — "Quero sair do meu fornecedor atual" vira PAUSE', () => {
  assertEquals(detectOptOutSignal('Quero sair do meu fornecedor atual e contratar vocês')!.level, 'pause')
})

Deno.test('F1 — auto-resposta de advocacia NÃO vira optout', () => {
  assertEquals(detectOptOutSignal('Olá! Você está falando com o escritório do advogado João Silva. Em que posso ajudar?')!.level, 'pause')
})

Deno.test('F1 — "Sou advogado" NÃO vira optout', () => {
  assertEquals(detectOptOutSignal('Sou advogado e tenho interesse no seu sistema')!.level, 'pause')
})

Deno.test('F1 — "estão em conformidade com a LGPD?" NÃO vira optout', () => {
  assertEquals(detectOptOutSignal('Vocês estão em conformidade com a LGPD?')!.level, 'pause')
})

Deno.test('F1 — "Seus dados são tratados conforme a LGPD" NÃO vira optout', () => {
  assertEquals(detectOptOutSignal('Seus dados são tratados conforme a LGPD. Digite 1 para atendimento.')!.level, 'pause')
})

Deno.test('F1 — Opt-outs REAIS continuam descadastrando (regressão da regra isStandalone)', () => {
  for (const msg of ['PARAR', 'PARAR.', 'parar.', '_PARAR._', 'Olá, bom dia! Tudo bem? PARAR.', '*Bárbara:* PARAR']) {
    const s = detectOptOutSignal(msg)
    assertEquals(s?.level, 'optout', `"${msg}" deveria ser optout, ficou ${s?.level}`)
  }
})

// ────────────────────────────────────────────────────────────────────────────
// F2 — substrings sem limite de palavra casando como prefixo.
// Esses casos descadastravam lead legítima: "me tira" dentro de "me tirar",
// "cancela ai" dentro de "cancela ainda", etc.
// ────────────────────────────────────────────────────────────────────────────

Deno.test('F2 — "Pode me tirar uma dúvida?" NÃO dispara optout', () => {
  const s = detectOptOutSignal('Pode me tirar uma dúvida?')
  assertStrictEquals(s, null)
})

Deno.test('F2 — "Pode me retirar um orçamento?" NÃO dispara optout', () => {
  const s = detectOptOutSignal('Pode me retirar um orçamento?')
  assertStrictEquals(s, null)
})

Deno.test('F2 — "Me remove do grupo antigo, quero entrar no novo" NÃO dispara optout', () => {
  const s = detectOptOutSignal('Me remove do grupo antigo, quero entrar no novo')
  assertStrictEquals(s, null)
})

Deno.test('F2 — "Vou processar o pagamento hoje" NÃO vira optout em frase longa', () => {
  const s = detectOptOutSignal('Vou processar o pagamento hoje')
  if (s) assert(s.level !== 'optout', `"${s.phrase}" não pode descadastrar em frase longa`)
})

Deno.test('F2 — "Não quero mais esperar, quero fechar hoje" NÃO vira optout', () => {
  const s = detectOptOutSignal('Não quero mais esperar, quero fechar hoje')
  if (s) assert(s.level !== 'optout', `"nao quero mais" dentro de "esperar hoje" não pode descadastrar`)
})

// ────────────────────────────────────────────────────────────────────────────
// F3 — falsos negativos: pedidos reais que o antigo pegava e o novo perdia.
// ────────────────────────────────────────────────────────────────────────────

Deno.test('F3 — "Para de mandar mensagem" (sem "me") agora pausa', () => {
  assertEquals(detectOptOutSignal('Para de mandar mensagem')!.level, 'pause')
})

Deno.test('F3 — "Parem de me mandar mensagens" agora pausa', () => {
  assertEquals(detectOptOutSignal('Parem de me mandar mensagens')!.level, 'pause')
})

Deno.test('F3 — "Me tire da lista por favor" agora descadastra', () => {
  assertEquals(detectOptOutSignal('Me tire da lista por favor')!.level, 'optout')
})

Deno.test('F3 — "Remova meu número da lista" agora descadastra', () => {
  assertEquals(detectOptOutSignal('Remova meu número da lista')!.level, 'optout')
})

Deno.test('F3 — "Retire meu número" agora descadastra', () => {
  assertEquals(detectOptOutSignal('Retire meu número')!.level, 'optout')
})

Deno.test('F3 — "Exclua meu contato" agora descadastra', () => {
  assertEquals(detectOptOutSignal('Exclua meu contato')!.level, 'optout')
})

Deno.test('F3 — "Apague meu número" agora descadastra', () => {
  assertEquals(detectOptOutSignal('Apague meu número')!.level, 'optout')
})

Deno.test('F3 — "Não me mande mais mensagem" agora pausa', () => {
  assertEquals(detectOptOutSignal('Não me mande mais mensagem')!.level, 'pause')
})

Deno.test('F3 — "Não me envie mais nada" agora pausa', () => {
  assertEquals(detectOptOutSignal('Não me envie mais nada')!.level, 'pause')
})

Deno.test('F3 — "Chega de mensagem!!!" agora pausa', () => {
  assertEquals(detectOptOutSignal('Chega de mensagem!!!')!.level, 'pause')
})

Deno.test('F3 — "Nao quero" sozinho descadastra (substitui a Camada 1 do webhook)', () => {
  assertEquals(detectOptOutSignal('Nao quero')!.level, 'optout')
})

Deno.test('F3 — "Descadastrem meu número" agora descadastra', () => {
  assertEquals(detectOptOutSignal('Descadastrem meu número')!.level, 'optout')
})

Deno.test('F3 — "Número errado" (contato indevido) descadastra', () => {
  assertEquals(detectOptOutSignal('Número errado, favor remover')!.level, 'optout')
})

// ────────────────────────────────────────────────────────────────────────────
// F4 — DoS por regex quadrático no strip. 65k chars de "_" tem que terminar rápido.
// ────────────────────────────────────────────────────────────────────────────

Deno.test('F4 — mensagem com 65k chars de "_" não trava: executa em < 500ms', () => {
  const payload = '_'.repeat(65_536)
  const t0 = Date.now()
  const s = detectOptOutSignal(payload)
  const dt = Date.now() - t0
  assertStrictEquals(s, null)
  assert(dt < 500, `demorou ${dt} ms, teto 500`)
})

Deno.test('F4 — mensagem com 65k chars de "*" não trava', () => {
  const payload = '*'.repeat(65_536)
  const t0 = Date.now()
  detectOptOutSignal(payload)
  const dt = Date.now() - t0
  assert(dt < 500, `demorou ${dt} ms, teto 500`)
})

Deno.test('F4 — stripDizparaFooter sozinho também não trava com 65k chars de "_"', () => {
  const payload = '_'.repeat(65_536)
  const t0 = Date.now()
  stripDizparaFooter(payload)
  const dt = Date.now() - t0
  assert(dt < 500, `strip demorou ${dt} ms, teto 500`)
})

// ────────────────────────────────────────────────────────────────────────────
// Excerpt — não pode conter surrogate solto (lição CLAUDE.md: derruba insert).
// ────────────────────────────────────────────────────────────────────────────

Deno.test('excerpt não corta emoji ao meio nem produz surrogate solto', () => {
  const msg = 'me descadastra por favor obrigada pela atencao ate mais com um emoji na posicao 💚 PARAR final'
  const s = detectOptOutSignal(msg)!
  assertEquals(typeof s.excerpt, 'string')
  // Contar code units de surrogate half soltos
  let highHalves = 0, lowHalves = 0
  for (let i = 0; i < s.excerpt.length; i++) {
    const c = s.excerpt.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = s.excerpt.charCodeAt(i + 1)
      if (!(n >= 0xdc00 && n <= 0xdfff)) highHalves++
      else i++ // pulou o par válido
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      lowHalves++
    }
  }
  assert(highHalves === 0 && lowHalves === 0, `excerpt tem surrogate solto: high=${highHalves} low=${lowHalves}`)
})

// ────────────────────────────────────────────────────────────────────────────
// Rodapé REAL do DizPara em e-mail: "Descadastrar-me desta lista" / "/track/u/..."
// ────────────────────────────────────────────────────────────────────────────

Deno.test('rodapé e-mail REAL: "Descadastrar-me desta lista" é removido antes do detector', () => {
  const msg = 'ola queria saber mais sobre o produto, vi "Descadastrar-me desta lista" na sua mensagem anterior'
  const s = detectOptOutSignal(msg)
  if (s) assertEquals(s.level === 'optout', false, 'cliente citando rodapé não pode descadastrar')
})

Deno.test('rodapé e-mail REAL: "Não quer mais receber nossos e-mails?" é removido', () => {
  const msg = 'oi\n\nNão quer mais receber nossos e-mails?\nDescadastrar-me desta lista'
  const s = detectOptOutSignal(msg)
  if (s) assertEquals(s.level === 'optout', false, 'rodapé citado inteiro não pode descadastrar')
})
