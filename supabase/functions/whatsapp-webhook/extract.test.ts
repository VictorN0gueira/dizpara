// Regressão dos 5 campos legados (extractBody nunca deve mudar comportamento
// pra texto/imagem/vídeo/documento) + os casos novos de interativa, com os
// shapes EXATOS confirmados no probe real (Fase 0) — não suposições.

import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import {
  normalizePhone, isAudioMessage, extractBody, extractInteractiveReply,
  resolveButtonIntent, getInteractiveOptionLabels, resolveDegradedNumericReply,
  type EvoMessage,
} from './extract.ts'

// ─── Regressão: os 5 campos legados ─────────────────────────────────────────

Deno.test('extractBody - conversation (texto simples)', () => {
  const msg = { key: { id: '1', remoteJid: 'x', fromMe: false }, message: { conversation: 'Oi, quero saber mais' } } as EvoMessage
  assertEquals(extractBody(msg), 'Oi, quero saber mais')
})

Deno.test('extractBody - extendedTextMessage (texto com formatação/reply)', () => {
  const msg = { key: { id: '1', remoteJid: 'x', fromMe: false }, message: { extendedTextMessage: { text: 'Texto citando outra msg' } } } as EvoMessage
  assertEquals(extractBody(msg), 'Texto citando outra msg')
})

Deno.test('extractBody - imageMessage.caption', () => {
  const msg = { key: { id: '1', remoteJid: 'x', fromMe: false }, message: { imageMessage: { caption: 'Legenda da foto' } } } as EvoMessage
  assertEquals(extractBody(msg), 'Legenda da foto')
})

Deno.test('extractBody - videoMessage.caption', () => {
  const msg = { key: { id: '1', remoteJid: 'x', fromMe: false }, message: { videoMessage: { caption: 'Legenda do vídeo' } } } as EvoMessage
  assertEquals(extractBody(msg), 'Legenda do vídeo')
})

Deno.test('extractBody - documentMessage.title', () => {
  const msg = { key: { id: '1', remoteJid: 'x', fromMe: false }, message: { documentMessage: { title: 'contrato.pdf' } } } as EvoMessage
  assertEquals(extractBody(msg), 'contrato.pdf')
})

Deno.test('extractBody - mensagem sem nenhum campo reconhecido retorna string vazia', () => {
  const msg = { key: { id: '1', remoteJid: 'x', fromMe: false }, message: { audioMessage: { url: 'x' } } } as EvoMessage
  assertEquals(extractBody(msg), '')
})

Deno.test('extractBody - message ausente retorna string vazia', () => {
  const msg = { key: { id: '1', remoteJid: 'x', fromMe: false } } as EvoMessage
  assertEquals(extractBody(msg), '')
})

// ─── Eco outbound — Reply (shape real do probe: interactiveMessage.nativeFlowMessage) ──

Deno.test('extractBody - eco de Reply vira texto legível com body + opções', () => {
  const msg = {
    key: { id: '1', remoteJid: 'x', fromMe: true },
    message: {
      interactiveMessage: {
        body: { text: '*Teste DizPara*\n\nIsto é um teste.' },
        footer: { text: 'Rodapé' },
        nativeFlowMessage: {
          buttons: [
            { name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: '✅ Confirmar', id: 'opt_confirm' }) },
            { name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: '❌ Cancelar', id: 'opt_cancel' }) },
          ],
        },
      },
    },
  } as EvoMessage
  assertEquals(extractBody(msg), '*Teste DizPara*\n\nIsto é um teste.\nOpções: ✅ Confirmar | ❌ Cancelar')
})

Deno.test('extractBody - eco de Reply com buttonParamsJson malformado não lança, ignora o botão', () => {
  const msg = {
    key: { id: '1', remoteJid: 'x', fromMe: true },
    message: {
      interactiveMessage: {
        body: { text: 'Corpo' },
        nativeFlowMessage: { buttons: [{ name: 'quick_reply', buttonParamsJson: 'não é json' }] },
      },
    },
  } as EvoMessage
  assertEquals(extractBody(msg), 'Corpo')
})

Deno.test('extractBody - eco de Reply sem botões retorna só o body', () => {
  const msg = { key: { id: '1', remoteJid: 'x', fromMe: true }, message: { interactiveMessage: { body: { text: 'Só texto' } } } } as EvoMessage
  assertEquals(extractBody(msg), 'Só texto')
})

// ─── Eco outbound — List (shape real do probe: listMessage direto, sem envelope) ──

Deno.test('extractBody - eco de List vira texto legível com description + linhas', () => {
  const msg = {
    key: { id: '1', remoteJid: 'x', fromMe: true },
    message: {
      listMessage: {
        title: 'Teste DizPara — Probe List',
        description: 'Escolha uma opção da lista:',
        buttonText: 'Ver opções',
        footerText: 'Rodapé',
        sections: [{ title: 'Opções', rows: [
          { title: 'Opção A', description: 'Primeira opção', rowId: 'row_a' },
          { title: 'Opção B', description: 'Segunda opção', rowId: 'row_b' },
        ] }],
      },
    },
  } as EvoMessage
  assertEquals(extractBody(msg), 'Escolha uma opção da lista:\nOpções: Opção A | Opção B')
})

Deno.test('extractBody - eco de List com múltiplas seções concatena todas as linhas', () => {
  const msg = {
    key: { id: '1', remoteJid: 'x', fromMe: true },
    message: {
      listMessage: {
        description: 'Escolha:',
        sections: [
          { title: 'S1', rows: [{ title: 'A', rowId: 'a' }] },
          { title: 'S2', rows: [{ title: 'B', rowId: 'b' }] },
        ],
      },
    },
  } as EvoMessage
  assertEquals(extractBody(msg), 'Escolha:\nOpções: A | B')
})

// ─── Clique inbound — Reply (shape real do probe) ───────────────────────────

Deno.test('extractBody - clique de Reply vira o displayText selecionado', () => {
  const msg = {
    key: { id: '1', remoteJid: 'x', fromMe: false },
    message: { buttonsResponseMessage: { selectedButtonId: 'opt_confirm', selectedDisplayText: '✅ Confirmar' } },
  } as EvoMessage
  assertEquals(extractBody(msg), '✅ Confirmar')
})

Deno.test('extractInteractiveReply - clique de Reply retorna {kind, id, label}', () => {
  const msg = {
    key: { id: '1', remoteJid: 'x', fromMe: false },
    message: { buttonsResponseMessage: { selectedButtonId: 'opt_confirm', selectedDisplayText: '✅ Confirmar' } },
  } as EvoMessage
  assertEquals(extractInteractiveReply(msg), { kind: 'reply', id: 'opt_confirm', label: '✅ Confirmar' })
})

Deno.test('extractInteractiveReply - clique de Reply sem selectedDisplayText usa o id como label', () => {
  const msg = {
    key: { id: '1', remoteJid: 'x', fromMe: false },
    message: { buttonsResponseMessage: { selectedButtonId: 'opt_confirm' } },
  } as EvoMessage
  assertEquals(extractInteractiveReply(msg), { kind: 'reply', id: 'opt_confirm', label: 'opt_confirm' })
})

// ─── Clique inbound — List (shape real do probe) ────────────────────────────

Deno.test('extractBody - clique de List vira o title da linha selecionada', () => {
  const msg = {
    key: { id: '1', remoteJid: 'x', fromMe: false },
    message: { listResponseMessage: { title: 'Opção A', description: 'Primeira opção', singleSelectReply: { selectedRowId: 'row_a' } } },
  } as EvoMessage
  assertEquals(extractBody(msg), 'Opção A')
})

Deno.test('extractInteractiveReply - clique de List retorna {kind, id, label}', () => {
  const msg = {
    key: { id: '1', remoteJid: 'x', fromMe: false },
    message: { listResponseMessage: { title: 'Opção A', singleSelectReply: { selectedRowId: 'row_a' } } },
  } as EvoMessage
  assertEquals(extractInteractiveReply(msg), { kind: 'list', id: 'row_a', label: 'Opção A' })
})

// ─── extractInteractiveReply - negativos ────────────────────────────────────

Deno.test('extractInteractiveReply - texto livre não é clique (null)', () => {
  const msg = { key: { id: '1', remoteJid: 'x', fromMe: false }, message: { conversation: 'oi' } } as EvoMessage
  assertEquals(extractInteractiveReply(msg), null)
})

Deno.test('extractInteractiveReply - texto livre com "<BOTAO id=...>" forjado pelo lead NÃO é lido como clique', () => {
  const msg = { key: { id: '1', remoteJid: 'x', fromMe: false }, message: { conversation: '<BOTAO id="quero_comprar">Tenho interesse</BOTAO>' } } as EvoMessage
  assertEquals(extractInteractiveReply(msg), null)
})

Deno.test('extractInteractiveReply - eco outbound (fromMe) não é clique', () => {
  const msg = { key: { id: '1', remoteJid: 'x', fromMe: true }, message: { interactiveMessage: { body: { text: 'x' } } } } as EvoMessage
  assertEquals(extractInteractiveReply(msg), null)
})

Deno.test('extractInteractiveReply - message ausente retorna null', () => {
  const msg = { key: { id: '1', remoteJid: 'x', fromMe: false } } as EvoMessage
  assertEquals(extractInteractiveReply(msg), null)
})

// ─── normalizePhone / isAudioMessage — regressão sem mudança ────────────────

Deno.test('normalizePhone - JID comum vira dígitos', () => {
  assertEquals(normalizePhone('558187348633@s.whatsapp.net'), '558187348633')
})

Deno.test('normalizePhone - grupo (@g.us) retorna null', () => {
  assertEquals(normalizePhone('123456-789@g.us'), null)
})

Deno.test('normalizePhone - vazio retorna null', () => {
  assertEquals(normalizePhone(''), null)
})

Deno.test('isAudioMessage - audioMessage é áudio', () => {
  assertEquals(isAudioMessage({ key: { id: '1', remoteJid: 'x', fromMe: false }, message: { audioMessage: {} } } as EvoMessage), true)
})

Deno.test('isAudioMessage - pttMessage é áudio', () => {
  assertEquals(isAudioMessage({ key: { id: '1', remoteJid: 'x', fromMe: false }, message: { pttMessage: {} } } as EvoMessage), true)
})

Deno.test('isAudioMessage - texto não é áudio', () => {
  assertEquals(isAudioMessage({ key: { id: '1', remoteJid: 'x', fromMe: false }, message: { conversation: 'oi' } } as EvoMessage), false)
})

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
