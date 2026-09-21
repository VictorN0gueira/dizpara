// Helpers puros de leitura do payload da Meta Cloud API -- paralelo a
// whatsapp-webhook/extract.ts (que trata o shape Baileys/Evolution). Shape
// confirmado pela documentação estável da Meta Cloud API (webhooks de
// mensagem): entry[].changes[].value.messages[], cada item com um `type`
// explícito que discrimina o resto do payload -- bem mais simples que o
// shape implícito do Baileys, que exige checar qual campo opcional existe.

export interface MetaTextMessage { body: string }
export interface MetaMediaMessage { id: string; mime_type: string; caption?: string; sha256?: string; filename?: string }
export interface MetaAudioMessage extends MetaMediaMessage { voice?: boolean }
export interface MetaLocationMessage { latitude: number; longitude: number; name?: string; address?: string }
export interface MetaContactMessage { name?: { formatted_name?: string } }
export interface MetaButtonReply { id: string; title: string }
export interface MetaListReply { id: string; title: string; description?: string }
export interface MetaInteractive {
  type: 'button_reply' | 'list_reply'
  button_reply?: MetaButtonReply
  list_reply?: MetaListReply
}
export interface MetaTemplateButtonClick { text?: string; payload?: string }

export type MetaMessageType =
  | 'text' | 'image' | 'video' | 'audio' | 'document' | 'sticker'
  | 'location' | 'contacts' | 'button' | 'interactive' | 'system' | 'unsupported'

export interface MetaMessage {
  from: string
  id: string
  timestamp: string
  type: MetaMessageType
  text?: MetaTextMessage
  image?: MetaMediaMessage
  video?: MetaMediaMessage
  audio?: MetaAudioMessage
  document?: MetaMediaMessage
  sticker?: MetaMediaMessage
  location?: MetaLocationMessage
  contacts?: MetaContactMessage[]
  button?: MetaTemplateButtonClick
  interactive?: MetaInteractive
}

// `pricing` só vem preenchido em status de mensagem que a Meta considera
// faturável (não é todo `status` que traz -- ver Bloco E, Task 3,
// _shared/whatsapp/usage-log.ts, que trata a ausência como "não cobrar").
// `category` chega em minúsculas no payload real ('marketing', 'utility',
// etc.) -- normalizado pra maiúsculas só dentro de usage-log.ts, pra bater
// com o CHECK de whatsapp_conversation_prices.category.
export interface MetaStatusPricing {
  billable?: boolean
  pricing_model?: string
  category?: string
}

export interface MetaStatus {
  id: string
  status: 'sent' | 'delivered' | 'read' | 'failed'
  timestamp: string
  recipient_id: string
  errors?: Array<{ code?: number; title?: string; message?: string }>
  pricing?: MetaStatusPricing
}

/**
 * Extrai o texto legível de uma mensagem recebida, pra gravar em
 * whatsapp_messages.body. Mensagens sem representação textual óbvia (mídia
 * sem legenda, tipo não suportado) retornam string vazia -- o chamador
 * decide o placeholder (mesma divisão de responsabilidade do extractBody
 * da Evolution, que também retorna '' nesses casos).
 */
export function extractMessageBody(msg: MetaMessage): string {
  switch (msg.type) {
    case 'text':
      return msg.text?.body ?? ''
    case 'image':
    case 'video':
    case 'document':
    case 'sticker':
      return msg[msg.type]?.caption ?? ''
    case 'button':
      return msg.button?.text ?? ''
    case 'interactive':
      if (msg.interactive?.type === 'button_reply') return msg.interactive.button_reply?.title ?? ''
      if (msg.interactive?.type === 'list_reply') return msg.interactive.list_reply?.title ?? ''
      return ''
    case 'location': {
      const loc = msg.location
      if (!loc) return ''
      return loc.name ?? `[localização: ${loc.latitude}, ${loc.longitude}]`
    }
    case 'contacts': {
      const names = (msg.contacts ?? [])
        .map(c => c.name?.formatted_name)
        .filter((n): n is string => !!n)
      return names.length ? `[contato: ${names.join(', ')}]` : ''
    }
    default:
      return ''
  }
}

export interface MetaMediaInfo {
  mediaId: string
  mimeType: string
  isAudio: boolean
}

/**
 * Retorna dados de mídia (pra download em 2 passos) ou null se a mensagem
 * não tem mídia. `switch` sobre o discriminante (mesmo padrão de
 * extractMessageBody acima) em vez de um array `.includes()` + cast --
 * `.includes()` não estreita tipo no TypeScript, então o cast anterior
 * silenciava justamente a checagem que pegaria um novo MetaMessageType de
 * mídia esquecido num dos dois lugares (array e cast) no futuro.
 */
export function extractMediaInfo(msg: MetaMessage): MetaMediaInfo | null {
  let media: MetaMediaMessage | undefined
  switch (msg.type) {
    case 'image':
    case 'video':
    case 'document':
    case 'sticker':
      media = msg[msg.type]
      break
    case 'audio':
      media = msg.audio
      break
    default:
      return null
  }
  if (!media) return null
  return { mediaId: media.id, mimeType: media.mime_type, isAudio: msg.type === 'audio' }
}

/** true se a mensagem é um clique estruturado (botão/lista/template) -- nunca deve passar pelo regex de opt-out por texto. */
export function isStructuredReply(msg: MetaMessage): boolean {
  return msg.type === 'button' || msg.type === 'interactive'
}
