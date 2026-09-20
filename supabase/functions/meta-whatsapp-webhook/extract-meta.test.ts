import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { extractMessageBody, extractMediaInfo, type MetaMessage } from './extract-meta.ts'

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

Deno.test('extractMediaInfo - áudio retorna id/mime_type/isVoiceNote', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'audio', audio: { id: 'media2', mime_type: 'audio/ogg; codecs=opus', voice: true } }
  assertEquals(extractMediaInfo(msg), { mediaId: 'media2', mimeType: 'audio/ogg; codecs=opus', isAudio: true })
})

Deno.test('extractMediaInfo - imagem retorna mediaId mas isAudio false', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'image', image: { id: 'media3', mime_type: 'image/png' } }
  assertEquals(extractMediaInfo(msg), { mediaId: 'media3', mimeType: 'image/png', isAudio: false })
})

Deno.test('extractMediaInfo - mensagem de texto retorna null (sem mídia)', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'text', text: { body: 'oi' } }
  assertEquals(extractMediaInfo(msg), null)
})
