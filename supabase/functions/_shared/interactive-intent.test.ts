// Bloco 7 (Fase 3): testes movidos de whatsapp-webhook/extract.test.ts —
// resolveButtonIntent/getInteractiveOptionLabels/resolveDegradedNumericReply
// são PROVIDER-AGNÓSTICAS (operam só sobre o jsonb `interactive`), agora
// compartilhadas entre os webhooks Evolution e Meta. Casos copiados sem
// alteração, só o import mudou de './extract.ts' pra './interactive-intent.ts'.

import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { resolveButtonIntent, getInteractiveOptionLabels, resolveDegradedNumericReply } from './interactive-intent.ts'

// ─── resolveButtonIntent (Camada 5) ──────────────────────────────────────────

Deno.test('resolveButtonIntent - resolve intent mapeado do botão pelo id', () => {
  const interactive = { kind: 'reply', buttons: [
    { kind: 'reply', id: 'opt_yes', label: 'Sim', intent: 'interessado' },
    { kind: 'reply', id: 'opt_no', label: 'Não', intent: 'sem_interesse' },
  ] }
  assertEquals(resolveButtonIntent(interactive, 'opt_yes'), 'interessado')
  assertEquals(resolveButtonIntent(interactive, 'opt_no'), 'sem_interesse')
})

Deno.test('resolveButtonIntent - botão sem intent retorna null', () => {
  const interactive = { kind: 'reply', buttons: [{ kind: 'reply', id: 'opt_a', label: 'A' }] }
  assertEquals(resolveButtonIntent(interactive, 'opt_a'), null)
})

Deno.test('resolveButtonIntent - id não encontrado retorna null', () => {
  const interactive = { kind: 'reply', buttons: [{ kind: 'reply', id: 'opt_a', label: 'A', intent: 'interessado' }] }
  assertEquals(resolveButtonIntent(interactive, 'opt_outro'), null)
})

Deno.test('resolveButtonIntent - kind list nunca tem intent (só reply tem)', () => {
  const interactive = { kind: 'list', list: { sections: [{ rows: [{ title: 'A', rowId: 'row_a' }] }] } }
  assertEquals(resolveButtonIntent(interactive, 'row_a'), null)
})

Deno.test('resolveButtonIntent - null/undefined/lixo retornam null sem lançar', () => {
  assertEquals(resolveButtonIntent(null, 'x'), null)
  assertEquals(resolveButtonIntent(undefined, 'x'), null)
  assertEquals(resolveButtonIntent('string qualquer', 'x'), null)
})

// ─── getInteractiveOptionLabels (Camada 3) ───────────────────────────────────

Deno.test('getInteractiveOptionLabels - reply retorna os labels dos botões, na ordem', () => {
  const interactive = { kind: 'reply', buttons: [{ label: 'Sim' }, { label: 'Não' }, { label: 'Talvez' }] }
  assertEquals(getInteractiveOptionLabels(interactive), ['Sim', 'Não', 'Talvez'])
})

Deno.test('getInteractiveOptionLabels - list concatena linhas de TODAS as seções, na ordem', () => {
  const interactive = {
    kind: 'list',
    list: { sections: [
      { rows: [{ title: 'A' }, { title: 'B' }] },
      { rows: [{ title: 'C' }] },
    ] },
  }
  assertEquals(getInteractiveOptionLabels(interactive), ['A', 'B', 'C'])
})

Deno.test('getInteractiveOptionLabels - jsonb nulo/lixo retorna array vazio', () => {
  assertEquals(getInteractiveOptionLabels(null), [])
  assertEquals(getInteractiveOptionLabels('lixo'), [])
})

// ─── resolveDegradedNumericReply (Camada 7) ──────────────────────────────────

Deno.test('resolveDegradedNumericReply - "1" resolve pro primeiro botão', () => {
  const interactive = { kind: 'reply', buttons: [{ label: 'Confirmar' }, { label: 'Cancelar' }] }
  assertEquals(resolveDegradedNumericReply(interactive, '1'), 'Confirmar')
  assertEquals(resolveDegradedNumericReply(interactive, '2'), 'Cancelar')
})

Deno.test('resolveDegradedNumericReply - "0" é inválido (numeração começa em 1, igual buildFallbackText)', () => {
  const interactive = { kind: 'reply', buttons: [{ label: 'A' }] }
  assertEquals(resolveDegradedNumericReply(interactive, '0'), null)
})

Deno.test('resolveDegradedNumericReply - número maior que o total de opções retorna null', () => {
  const interactive = { kind: 'reply', buttons: [{ label: 'A' }, { label: 'B' }] }
  assertEquals(resolveDegradedNumericReply(interactive, '3'), null)
})

Deno.test('resolveDegradedNumericReply - list: numeração contínua entre seções (mesma ordem de buildFallbackText)', () => {
  const interactive = {
    kind: 'list',
    list: { sections: [{ rows: [{ title: 'Opção A' }] }, { rows: [{ title: 'Opção B' }] }] },
  }
  assertEquals(resolveDegradedNumericReply(interactive, '1'), 'Opção A')
  assertEquals(resolveDegradedNumericReply(interactive, '2'), 'Opção B')
})

// Fase 24.4 (ALTO): getInteractiveOptionLabels tinha que casar EXATAMENTE
// com o que buildFallbackText numera — cta/pix NÃO numeram no fallback (o
// resolvedor não deve fingir que uma resposta numérica selecionou um
// botão); poll/carousel NUMERAM (o resolvedor tinha que enxergar as opções).

Deno.test('getInteractiveOptionLabels - cta retorna vazio (fallback não numera botões CTA)', () => {
  const interactive = { kind: 'cta', buttons: [{ label: 'Abrir site' }, { label: 'Copiar código' }] }
  assertEquals(getInteractiveOptionLabels(interactive), [])
})

Deno.test('getInteractiveOptionLabels - pix retorna vazio (fallback mostra a chave em prosa, não numera)', () => {
  const interactive = { kind: 'pix', buttons: [{ label: 'Pagar' }] }
  assertEquals(getInteractiveOptionLabels(interactive), [])
})

Deno.test('getInteractiveOptionLabels - poll retorna os textos das opções, na ordem', () => {
  const interactive = { kind: 'poll', poll: { options: [{ text: 'Manhã' }, { text: 'Tarde' }] } }
  assertEquals(getInteractiveOptionLabels(interactive), ['Manhã', 'Tarde'])
})

Deno.test('getInteractiveOptionLabels - carousel retorna o body de cada card, na ordem', () => {
  const interactive = { kind: 'carousel', carousel: { cards: [{ body: 'Produto A' }, { body: 'Produto B' }] } }
  assertEquals(getInteractiveOptionLabels(interactive), ['Produto A', 'Produto B'])
})

Deno.test('resolveDegradedNumericReply - cta/pix nunca resolvem (nenhum número foi de fato oferecido)', () => {
  const cta = { kind: 'cta', buttons: [{ label: 'Abrir site' }] }
  const pix = { kind: 'pix', buttons: [{ label: 'Pagar' }] }
  assertEquals(resolveDegradedNumericReply(cta, '1'), null)
  assertEquals(resolveDegradedNumericReply(pix, '1'), null)
})

Deno.test('resolveDegradedNumericReply - poll/carousel resolvem pela mesma numeração do fallback', () => {
  const poll = { kind: 'poll', poll: { options: [{ text: 'Manhã' }, { text: 'Tarde' }] } }
  const carousel = { kind: 'carousel', carousel: { cards: [{ body: 'Produto A' }, { body: 'Produto B' }] } }
  assertEquals(resolveDegradedNumericReply(poll, '2'), 'Tarde')
  assertEquals(resolveDegradedNumericReply(carousel, '1'), 'Produto A')
})
