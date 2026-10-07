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

// Bloco 7 (Fase 3): `context.id` é o wamid da mensagem ORIGINAL que o lead
// respondeu (reply/quote) -- confirmado na documentação estável da Meta
// Cloud API (campo presente em toda mensagem que é resposta a outra). Não
// existia neste tipo até esta task -- nenhum consumidor lia esse campo
// ainda (Nível 1 da cascata de resolução de origem, meta-whatsapp-webhook/
// index.ts, é o primeiro).
export interface MetaMessageContext { id: string }

export type MetaMessageType =
  | 'text' | 'image' | 'video' | 'audio' | 'document' | 'sticker'
  | 'location' | 'contacts' | 'button' | 'interactive' | 'system' | 'unsupported'

// Mensagem `system` (BSUID, abril/2026): `type = 'user_changed_user_id'` avisa que o
// usuário trocou de número e a Meta gerou um BSUID novo (`user_id`). `wa_id` pode
// vir omitido (usuário com username). `body` carrega o NOME do usuário e os dois
// BSUIDs ("User <nome> changed from <antigo> to <novo>") -- nunca logar.
export interface MetaSystemMessage {
  body?: string
  wa_id?: string
  user_id?: string
  parent_user_id?: string
  type?: string
}

export interface MetaMessage {
  // OPCIONAL desde abril/2026 (BSUID, Meta): `from` some quando o usuário
  // adotou username e não há interação por telefone nos últimos 30 dias nem
  // contato na contact book. `from_user_id` (BSUID) vem sempre.
  // Ver docs/superpowers/specs/2026-10-05-bsuid-adaptacao-design.md.
  from?: string
  from_user_id?: string
  from_parent_user_id?: string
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
  context?: MetaMessageContext
  system?: MetaSystemMessage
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
  // OPCIONAL (BSUID): some quando o envio foi para um BSUID e o telefone não
  // pode ser incluído. `recipient_user_id` vem sempre (exceto `failed`
  // enviado para telefone). Nenhum handler atual lê `recipient_id`.
  recipient_id?: string
  recipient_user_id?: string
  recipient_parent_user_id?: string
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

// ─── Clique estruturado (Bloco 7, Fase 3) -- paralelo a
// whatsapp-webhook/extract.ts:extractInteractiveReply (Evolution), mas sobre
// o shape bem mais simples da Cloud API: discriminado por `type`, sem
// precisar checar qual campo opcional existe.

export interface MetaInteractiveReply {
  kind: 'reply' | 'list'
  id: string
  label: string
}

// Clique em botão de TEMPLATE (type:'button') ou em mensagem interativa
// livre (type:'interactive') -- os únicos 2 tipos de mensagem da Meta que
// representam uma resposta a um botão/lista. `id` de um clique de template
// é o PAYLOAD cru (dzp1.<indice>.<intent>) -- parseDizparaPayload decodifica
// depois, separado, porque nem todo `id` segue esse formato (interativa
// livre usa o id que o PRÓPRIO editor do wizard definiu, nunca dzp1.).
export function extractInteractiveReply(msg: MetaMessage): MetaInteractiveReply | null {
  if (msg.type === 'button' && msg.button) {
    const payload = msg.button.payload
    const text = msg.button.text ?? ''
    return { kind: 'reply', id: payload || text, label: text || payload || '' }
  }
  if (msg.type === 'interactive' && msg.interactive) {
    if (msg.interactive.type === 'button_reply' && msg.interactive.button_reply) {
      const { id, title } = msg.interactive.button_reply
      return { kind: 'reply', id, label: title || id }
    }
    if (msg.interactive.type === 'list_reply' && msg.interactive.list_reply) {
      const { id, title } = msg.interactive.list_reply
      return { kind: 'list', id, label: title || id }
    }
  }
  return null
}

// Decodifica o payload sintético dos botões QUICK_REPLY de TEMPLATE
// (formato `dzp1.<indice>.<intent|->`, gerado em
// _shared/whatsapp/template-send.ts:paramFromButton, Bloco 6a) -- nunca
// lança pra payload de formato diferente (pode ser um botão criado direto
// no WhatsApp Manager, fora do DizPara, ou um id de interativa livre que
// não segue esse formato).
export interface DizparaPayload {
  index: number
  intent: string | null
}

export function parseDizparaPayload(payload: string | null | undefined): DizparaPayload | null {
  if (!payload) return null
  const match = /^dzp1\.(\d+)\.(.+)$/.exec(payload)
  if (!match) return null
  const index = Number(match[1])
  if (!Number.isFinite(index)) return null
  const intentRaw = match[2]
  return { index, intent: intentRaw === '-' ? null : intentRaw }
}
