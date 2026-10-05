// Testes do detector novo. 3 pilares:
//   1. normalize sem perdas estranhas
//   2. casos REAIS que motivaram esta refatoração NÃO disparam (Erica 05/10, caso 27/09)
//   3. os 3 níveis + precedência + excerpt
//
// Importador: whatsapp-webhook/index.ts, meta-whatsapp-webhook/index.ts, track/index.ts
// (ou email-inbound-webhook, Task 6).

import { assertEquals, assertStrictEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { detectOptOutSignal, normalize } from './detect.ts'

// ─── normalize ───────────────────────────────────────────────────────────────
Deno.test('normalize: minúsculas, sem acento, sem pontuação, espaços colapsados', () => {
  assertEquals(normalize('Já Falei Que NÃO!!!'), 'ja falei que nao')
  assertEquals(normalize('  OBRIGADO,, mas Não.'), 'obrigado mas nao')
  assertEquals(normalize(''), '')
  assertEquals(normalize('   '), '')
})

// ─── Regressão: casos reais que não podem mais pausar ────────────────────────
Deno.test('CASO ERICA 05/10 07:47: "ordem de chegada" NÃO pausa', () => {
  const msg = 'Sua consulta foi agendada para o dia 08/10, a partir das 09H O atendimento será realizado por ordem de chegada. Agradecemos pela preferência!'
  assertStrictEquals(detectOptOutSignal(msg), null)
})

Deno.test('CASO 27/09: cliente citando rodapé do DizPara NÃO pausa', () => {
  const msg = 'Oi vi essa mensagem "Para não receber mais mensagens, responda PARAR" quero saber mais sobre o produto'
  assertStrictEquals(detectOptOutSignal(msg), null)
})

Deno.test('"preparar" NÃO casa "parar"', () => {
  assertStrictEquals(detectOptOutSignal('vou preparar a documentação'), null)
})

Deno.test('"bastante" NÃO casa "basta"', () => {
  assertStrictEquals(detectOptOutSignal('é bastante interessante o produto'), null)
})

Deno.test('"cancelamos" NÃO casa "cancelar"/"cancela"', () => {
  assertStrictEquals(detectOptOutSignal('já cancelamos o anterior'), null)
})

Deno.test('"saindo" NÃO casa "sair"', () => {
  assertStrictEquals(detectOptOutSignal('estou saindo do trabalho'), null)
})

Deno.test('"removido" NÃO casa "remover" (gerúndio/particípio)', () => {
  assertStrictEquals(detectOptOutSignal('ja foi removido obrigado'), null)
})

// ─── Nível OPTOUT (descadastra) ──────────────────────────────────────────────
Deno.test('OPTOUT: "parar" sozinho → descadastra', () => {
  const s = detectOptOutSignal('PARAR')!
  assertEquals(s.level, 'optout')
  assertEquals(s.phrase, 'parar')
})

Deno.test('OPTOUT: "me descadastra por favor" → descadastra', () => {
  const s = detectOptOutSignal('me descadastra por favor')!
  assertEquals(s.level, 'optout')
  assertEquals(s.category, 'pedido_direto')
})

Deno.test('OPTOUT: "procon" SOZINHO vira optout; mas em frase longa vira PAUSE (não descadastra lead que diz "sou advogado")', () => {
  // palavra solta num segmento curto → optout
  assertEquals(detectOptOutSignal('procon')!.level, 'optout')
  assertEquals(detectOptOutSignal('oi procon.')!.level, 'optout') // 2 tokens no segmento, aceita
  // em frase longa → só pausa (reversível)
  assertEquals(detectOptOutSignal('oi tudo bem procon.')!.level, 'pause') // 4 tokens → não standalone
  assertEquals(detectOptOutSignal('vou chamar o procon se continuar')!.level, 'pause')
  // auto-resposta de advocacia / clínica — NUNCA pode descadastrar
  assertEquals(detectOptOutSignal('Olá! Você está falando com o escritório do advogado João Silva.')!.level, 'pause')
  assertEquals(detectOptOutSignal('Sou advogado e tenho interesse no seu sistema')!.level, 'pause')
  assertEquals(detectOptOutSignal('Vocês estão em conformidade com a LGPD?')!.level, 'pause')
  assertEquals(detectOptOutSignal('Atendemos direito do consumidor e direito civil')!.level, 'pause')
})

Deno.test('"vou denunciar" em frase LONGA vira PAUSE (ambígua), em frase CURTA vira OPTOUT', () => {
  // Em frase longa é rebaixado (ambigüidade: "vou denunciar o problema ao suporte")
  assertEquals(detectOptOutSignal('se continuar vou denunciar vocês')!.level, 'pause')
  // Em frase curta mantém optout (clareza inequívoca)
  assertEquals(detectOptOutSignal('vou denunciar')!.level, 'optout')
})

Deno.test('OPTOUT: as palavras do regex antigo continuam descadastrando', () => {
  for (const w of ['sair', 'stop', 'parar', 'descadastrar', 'cancelar', 'unsubscribe', 'remover']) {
    const s = detectOptOutSignal(w)!
    assertEquals(s.level, 'optout', `"${w}" não descadastra`)
  }
})

// ─── Nível PAUSE (pausa reversível) ──────────────────────────────────────────
Deno.test('PAUSE: "para de me mandar isso" → pausa', () => {
  assertEquals(detectOptOutSignal('para de me mandar isso')!.level, 'pause')
})

Deno.test('PAUSE: "vou bloquear seu numero" → pausa (bloqueio anunciado)', () => {
  const s = detectOptOutSignal('vou bloquear seu numero')!
  assertEquals(s.level, 'pause')
  assertEquals(s.category, 'bloqueio_anunciado')
})

Deno.test('PAUSE: "ja falei que nao" → pausa', () => {
  assertEquals(detectOptOutSignal('ja falei que nao obrigado')!.level, 'pause')
})

// ─── Nível FLAG (só sinaliza) ────────────────────────────────────────────────
Deno.test('"basta" sozinho → null (foi removido do dicionário por falso positivo em frases como "basta enviar")', () => {
  assertStrictEquals(detectOptOutSignal('basta'), null)
})

Deno.test('FLAG: "sem interesse" → só sinaliza', () => {
  assertEquals(detectOptOutSignal('obrigado mas sem interesse')!.level, 'flag')
})

Deno.test('"chega" sozinho → null (foi removido do dicionário por falso positivo em "ordem de chegada")', () => {
  assertStrictEquals(detectOptOutSignal('chega'), null)
})

Deno.test('FLAG: "nao tenho interesse" → só sinaliza', () => {
  assertEquals(detectOptOutSignal('obrigada mas nao tenho interesse')!.level, 'flag')
})

Deno.test('FLAG: "quem te deu meu contato" → só sinaliza (acusação de spam)', () => {
  const s = detectOptOutSignal('quem te deu meu contato??')!
  assertEquals(s.level, 'flag')
  assertEquals(s.category, 'acusacao_spam')
})

// ─── Precedência: nível maior vence ──────────────────────────────────────────
Deno.test('precedência: optout + pause na mesma msg → OPTOUT vence', () => {
  // "para de me mandar" (pause) + "me descadastra" (optout)
  const s = detectOptOutSignal('para de me mandar, me descadastra agora')!
  assertEquals(s.level, 'optout')
})

Deno.test('precedência: pause + flag → PAUSE vence', () => {
  // "sem interesse" (flag) + "para de me mandar" (pause)
  const s = detectOptOutSignal('sem interesse, para de me mandar isso')!
  assertEquals(s.level, 'pause')
})

// ─── Excerpt: trecho da mensagem CRUA, preserva acento, até 100 chars ────────
Deno.test('excerpt: trecho da mensagem CRUA (acentos preservados), <=100 chars', () => {
  const msg = 'Já falei: NÃO quero mais mensagens, por favor me descadastra do seu sistema de envio automático.'
  const s = detectOptOutSignal(msg)!
  assertEquals(s.excerpt.length <= 100, true)
  assertEquals(s.excerpt.includes('mais mensagens'), true)
  // acentos preservados (a msg tem 'á' em "falei"/"automático" e 'Ã' maiúsculo em "NÃO")
  assertEquals(s.excerpt.includes('á'), true)
  assertEquals(s.excerpt.includes('Ã'), true)
})

Deno.test('excerpt: mensagem com rodapé — excerpt vem da msg SEM o rodapé', () => {
  const msg = 'oi!! sem interesse mesmo\n_Para não receber mais mensagens, responda PARAR._'
  const s = detectOptOutSignal(msg)!
  assertEquals(s.excerpt.toLowerCase().includes('responda parar'), false)
  assertEquals(s.excerpt.includes('sem interesse'), true)
})

// ─── Mensagens vazias / rodapé puro ──────────────────────────────────────────
Deno.test('mensagem vazia → null', () => {
  assertStrictEquals(detectOptOutSignal(''), null)
  assertStrictEquals(detectOptOutSignal('   '), null)
})

Deno.test('mensagem que só continha o rodapé do DizPara → null (depois do strip não sobra nada)', () => {
  assertStrictEquals(
    detectOptOutSignal('_Para não receber mais mensagens, responda PARAR._'),
    null,
  )
})
