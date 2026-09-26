import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { extractMessageBody, extractMediaInfo, isStructuredReply, extractInteractiveReply, parseDizparaPayload, type MetaMessage } from './extract-meta.ts'

Deno.test('extractMessageBody - texto simples', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'text', text: { body: 'Olá' } }
  assertEquals(extractMessageBody(msg), 'Olá')
})

Deno.test('extractMessageBody - imagem com legenda', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'image', image: { id: 'media1', mime_type: 'image/jpeg', caption: 'Foto da loja' } }
  assertEquals(extractMessageBody(msg), 'Foto da loja')
})

Deno.test('extractMessageBody - imagem sem legenda retorna vazio (placeholder decidido no chamador)', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'image', image: { id: 'media1', mime_type: 'image/jpeg' } }
  assertEquals(extractMessageBody(msg), '')
})

Deno.test('extractMessageBody - clique em botão de resposta rápida (interactive.button_reply)', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'btn_1', title: 'Quero saber mais' } } }
  assertEquals(extractMessageBody(msg), 'Quero saber mais')
})

Deno.test('extractMessageBody - clique em item de lista (interactive.list_reply)', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'row_1', title: 'Plano Pro', description: 'R$ 97/mês' } } }
  assertEquals(extractMessageBody(msg), 'Plano Pro')
})

Deno.test('extractMessageBody - clique em botão de template (type=button)', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'button', button: { text: 'Sim, quero', payload: 'SIM_QUERO' } }
  assertEquals(extractMessageBody(msg), 'Sim, quero')
})

Deno.test('extractMessageBody - localização vira texto descritivo', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'location', location: { latitude: -8.05, longitude: -34.9, name: 'Recife Antigo' } }
  assertEquals(extractMessageBody(msg), 'Recife Antigo')
})

Deno.test('extractMessageBody - localização sem nome usa coordenadas', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'location', location: { latitude: -8.05, longitude: -34.9 } }
  assertEquals(extractMessageBody(msg), '[localização: -8.05, -34.9]')
})

Deno.test('extractMessageBody - tipo não suportado retorna vazio', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'unsupported' }
  assertEquals(extractMessageBody(msg), '')
})

Deno.test('extractMessageBody - contato com vários nomes', () => {
  const msg: MetaMessage = {
    from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'contacts',
    contacts: [{ name: { formatted_name: 'João Silva' } }, { name: { formatted_name: 'Maria Souza' } }],
  }
  assertEquals(extractMessageBody(msg), '[contato: João Silva, Maria Souza]')
})

Deno.test('extractMessageBody - contato sem formatted_name é ignorado, sem quebrar os demais', () => {
  const msg: MetaMessage = {
    from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'contacts',
    contacts: [{ name: {} }, { name: { formatted_name: 'João Silva' } }],
  }
  assertEquals(extractMessageBody(msg), '[contato: João Silva]')
})

Deno.test('extractMessageBody - contatos vazio retorna vazio', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'contacts', contacts: [] }
  assertEquals(extractMessageBody(msg), '')
})

// isAudio significa "esta mídia é do tipo audio" (paralelo a isAudioMessage()
// do módulo Evolution, que também não distingue nota de voz de arquivo de
// áudio comum) -- o campo `voice` do payload da Meta é mantido no tipo por
// fidelidade ao payload real, mas nenhum consumidor planejado (Task 8,
// transcrição) precisa distinguir os dois casos hoje.
Deno.test('extractMediaInfo - áudio (nota de voz) retorna isAudio=true', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'audio', audio: { id: 'media2', mime_type: 'audio/ogg; codecs=opus', voice: true } }
  assertEquals(extractMediaInfo(msg), { mediaId: 'media2', mimeType: 'audio/ogg; codecs=opus', isAudio: true })
})

Deno.test('extractMediaInfo - áudio (arquivo comum, voice ausente) também retorna isAudio=true', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'audio', audio: { id: 'media2b', mime_type: 'audio/mpeg' } }
  assertEquals(extractMediaInfo(msg), { mediaId: 'media2b', mimeType: 'audio/mpeg', isAudio: true })
})

Deno.test('extractMediaInfo - imagem retorna mediaId mas isAudio false', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'image', image: { id: 'media3', mime_type: 'image/png' } }
  assertEquals(extractMediaInfo(msg), { mediaId: 'media3', mimeType: 'image/png', isAudio: false })
})

Deno.test('extractMediaInfo - mensagem de texto retorna null (sem mídia)', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'text', text: { body: 'oi' } }
  assertEquals(extractMediaInfo(msg), null)
})

// isStructuredReply guarda um invariante sensível (comentário no código:
// "nunca deve passar pelo regex de opt-out por texto") -- mesma classe de
// invariante que já existe no módulo irmão Evolution pra evitar opt-out por
// rótulo de botão. Testado explicitamente por isso, não só por completude.
Deno.test('isStructuredReply - true pra clique em botão de template (type=button)', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'button', button: { text: 'Sim', payload: 'SIM' } }
  assertEquals(isStructuredReply(msg), true)
})

Deno.test('isStructuredReply - true pra clique interativo (botão/lista)', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'btn_1', title: 'Ok' } } }
  assertEquals(isStructuredReply(msg), true)
})

Deno.test('isStructuredReply - false pra texto livre', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'text', text: { body: 'pare' } }
  assertEquals(isStructuredReply(msg), false)
})

Deno.test('isStructuredReply - false pra mídia', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'image', image: { id: 'm1', mime_type: 'image/jpeg' } }
  assertEquals(isStructuredReply(msg), false)
})

// ─── extractInteractiveReply (Bloco 7, Fase 3) ──────────────────────────────
// Extração do clique estruturado do lado Meta -- paralelo a
// whatsapp-webhook/extract.ts:extractInteractiveReply (Evolution), mas sobre
// o shape da Cloud API (bem mais simples: discriminado por `type`).

Deno.test('extractInteractiveReply - clique de botão de TEMPLATE (type=button) retorna {kind:reply, id=payload cru, label=text}', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'button', button: { text: 'Tenho interesse', payload: 'dzp1.0.interessado' } }
  assertEquals(extractInteractiveReply(msg), { kind: 'reply', id: 'dzp1.0.interessado', label: 'Tenho interesse' })
})

Deno.test('extractInteractiveReply - clique em interativa livre, botão (interactive.button_reply)', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'btn1', title: 'Sim' } } }
  assertEquals(extractInteractiveReply(msg), { kind: 'reply', id: 'btn1', label: 'Sim' })
})

Deno.test('extractInteractiveReply - clique em interativa livre, lista (interactive.list_reply)', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'row1', title: 'Opção A', description: 'desc' } } }
  assertEquals(extractInteractiveReply(msg), { kind: 'list', id: 'row1', label: 'Opção A' })
})

Deno.test('extractInteractiveReply - mensagem de texto comum (sem clique) retorna null', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'text', text: { body: 'oi' } }
  assertEquals(extractInteractiveReply(msg), null)
})

Deno.test('extractInteractiveReply - botão de template sem payload usa o texto como id (fallback gracioso)', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'button', button: { text: 'Sim, quero' } }
  assertEquals(extractInteractiveReply(msg), { kind: 'reply', id: 'Sim, quero', label: 'Sim, quero' })
})

// ─── parseDizparaPayload ─────────────────────────────────────────────────────
// Decodifica o payload sintético `dzp1.<indice>.<intent|->` gerado por
// paramFromButton (_shared/whatsapp/template-send.ts:43) -- confirmado no
// código real, não suposição.

Deno.test('parseDizparaPayload - payload valido com intent mapeado', () => {
  assertEquals(parseDizparaPayload('dzp1.0.interessado'), { index: 0, intent: 'interessado' })
})

Deno.test('parseDizparaPayload - sentinela "-" vira intent null (nenhum intent vinculado ao botão)', () => {
  assertEquals(parseDizparaPayload('dzp1.3.-'), { index: 3, intent: null })
})

Deno.test('parseDizparaPayload - payload que nao segue o formato DizPara retorna null', () => {
  assertEquals(parseDizparaPayload('algo que não é do DizPara'), null)
  assertEquals(parseDizparaPayload(''), null)
})

Deno.test('parseDizparaPayload - undefined/null retornam null sem lançar', () => {
  assertEquals(parseDizparaPayload(undefined), null)
  assertEquals(parseDizparaPayload(null), null)
})
