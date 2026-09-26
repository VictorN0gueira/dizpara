// Helpers puros de leitura de payload da Evolution API — movidos pra fora de
// index.ts (que tem Deno.serve no topo) na Fase 6 do plano de "Mensagens
// Interativas do WhatsApp". Movimento + extensão no mesmo commit lógico:
// extractBody ganhou os casos de interativa (Camada 1 do contexto de IA) e
// extractInteractiveReply é novo (clique estruturado, nunca dentro do body).
//
// Shapes confirmados via probe real contra a Evolution 2.4.0-rc2 (ver
// docs/superpowers/specs/2026-07-26-evolution-2.4.0-rc2-probe-findings.md) —
// NÃO são suposições:
//   - Eco de Reply  → message.interactiveMessage.nativeFlowMessage (buttons
//     com buttonParamsJson = string JSON aninhada)
//   - Eco de List   → message.listMessage DIRETO (não envelopado)
//   - Clique Reply  → message.buttonsResponseMessage.{selectedButtonId,selectedDisplayText}
//   - Clique List   → message.listResponseMessage.{title,singleSelectReply.selectedRowId}

export interface EvoMessageKey {
  id: string
  remoteJid: string
  fromMe: boolean
}

export interface EvoAudioMessage {
  url?: string
  mimetype?: string
  seconds?: number
  ptt?: boolean
  base64?: string // presente se webhookBase64=true na instância
}

export interface EvoNativeFlowButton {
  name?: string
  /** JSON aninhado como STRING — precisa de JSON.parse: {"display_text":"...","id":"..."} */
  buttonParamsJson?: string
}

export interface EvoInteractiveMessage {
  body?: { text?: string }
  footer?: { text?: string }
  nativeFlowMessage?: {
    buttons?: EvoNativeFlowButton[]
    messageParamsJson?: string
  }
}

export interface EvoListMessageRow {
  title?: string
  description?: string
  rowId?: string
}

export interface EvoListMessageSection {
  title?: string
  rows?: EvoListMessageRow[]
}

export interface EvoListMessage {
  title?: string
  description?: string
  buttonText?: string
  footerText?: string
  sections?: EvoListMessageSection[]
}

export interface EvoButtonsResponseMessage {
  selectedButtonId?: string
  selectedDisplayText?: string
}

export interface EvoListResponseMessage {
  title?: string
  description?: string
  singleSelectReply?: { selectedRowId?: string }
}

export interface EvoMessage {
  key: EvoMessageKey
  message?: {
    conversation?: string
    extendedTextMessage?: { text: string }
    imageMessage?: { caption?: string }
    videoMessage?: { caption?: string }
    documentMessage?: { title?: string }
    audioMessage?: EvoAudioMessage
    pttMessage?: EvoAudioMessage
    interactiveMessage?: EvoInteractiveMessage
    listMessage?: EvoListMessage
    buttonsResponseMessage?: EvoButtonsResponseMessage
    listResponseMessage?: EvoListResponseMessage
  }
  pushName?: string
  messageTimestamp?: number
}

// Shape confirmado lendo o main.js REAL do container Evolution 2.4.0-rc2 em
// produção (2026-07-30, Fase 2 do plano Anti-ban v3) — não é suposição
// baseada em convenção genérica do Baileys. O campo de correlação com o id
// de mensagem retornado no envio é `keyId` (NÃO `key.id` nem `id` — a
// Evolution achata o payload). `status` vem como string maiúscula do enum
// interno do Baileys: 'ERROR' | 'PENDING' | 'SERVER_ACK' | 'DELIVERY_ACK' |
// 'READ' | 'PLAYED'.
export interface EvoMessageUpdate {
  messageId?: string
  keyId?: string
  remoteJid?: string
  fromMe?: boolean
  status?: string
}

export function normalizePhone(jid: string): string | null {
  if (!jid) return null
  if (jid.endsWith('@g.us')) return null // ignora grupos
  return jid.replace('@s.whatsapp.net', '').replace(/\D/g, '') || null
}

export function isAudioMessage(msg: EvoMessage): boolean {
  return !!(msg.message?.audioMessage || msg.message?.pttMessage)
}

function parseNativeFlowButtons(buttons?: EvoNativeFlowButton[]): { displayText: string; id: string }[] {
  if (!buttons?.length) return []
  return buttons
    .map(b => {
      try {
        const parsed = JSON.parse(b.buttonParamsJson ?? '{}') as { display_text?: string; id?: string }
        return { displayText: parsed.display_text ?? '', id: parsed.id ?? '' }
      } catch {
        return { displayText: '', id: '' }
      }
    })
    .filter(b => b.displayText)
}

/**
 * Extrai o texto legível de uma mensagem — usado tanto para o eco outbound
 * (Camada 1: sem isto a IA recebia "[mídia]" para toda campanha interativa)
 * quanto para o clique inbound (mesma razão: sem isto o histórico/auditoria
 * mostrava "[mídia]" em vez de "✅ Confirmar").
 *
 * ⚠️ Tornar o clique legível aqui é o que ARMA o risco do opt-out por rótulo
 * (ver Camada 6 em whatsapp-webhook/index.ts) — nunca usar o retorno desta
 * função para decidir opt-out sem primeiro checar extractInteractiveReply()
 * e pular o regex quando houver clique.
 */
export function extractBody(msg: EvoMessage): string {
  const m = msg.message
  if (!m) return ''

  // Formas legadas — inalteradas byte a byte em relação ao extractBody original.
  const legacy = m.conversation
    ?? m.extendedTextMessage?.text
    ?? m.imageMessage?.caption
    ?? m.videoMessage?.caption
    ?? m.documentMessage?.title
  if (legacy) return legacy

  // Eco outbound — Reply/CTA/PIX (interactiveMessage.nativeFlowMessage).
  if (m.interactiveMessage) {
    const bodyText = m.interactiveMessage.body?.text ?? ''
    const buttons = parseNativeFlowButtons(m.interactiveMessage.nativeFlowMessage?.buttons)
    const buttonsLine = buttons.length ? `\nOpções: ${buttons.map(b => b.displayText).join(' | ')}` : ''
    return `${bodyText}${buttonsLine}`.trim()
  }

  // Eco outbound — List (listMessage direto, NÃO envelopado em interactiveMessage).
  if (m.listMessage) {
    const lm = m.listMessage
    const rows = (lm.sections ?? []).flatMap(s => s.rows ?? [])
    const rowsLine = rows.length ? `\nOpções: ${rows.map(r => r.title).filter(Boolean).join(' | ')}` : ''
    return `${lm.description ?? ''}${rowsLine}`.trim()
  }

  // Clique inbound — Reply.
  if (m.buttonsResponseMessage?.selectedDisplayText) {
    return m.buttonsResponseMessage.selectedDisplayText
  }

  // Clique inbound — List (o `title` da resposta é o título da LINHA escolhida).
  if (m.listResponseMessage?.title) {
    return m.listResponseMessage.title
  }

  return ''
}

export interface InteractiveReply {
  kind: 'reply' | 'list'
  /** id técnico do botão/linha — casa com ReplyButton.id / ListRow.rowId salvos em campaigns.interactive. */
  id: string
  /** rótulo legível — pro compact-line e pro campaign_button_events.button_label. */
  label: string
}

/**
 * Clique estruturado — NUNCA dentro do body (Camada 2 do contexto de IA).
 * Retorna null pra qualquer mensagem que não seja resposta a um botão/lista,
 * incluindo texto livre que por acaso contenha algo como "<BOTAO id=...>" —
 * essa tag só é montada no prompt, do lado do servidor, depois do texto do
 * lead já ter passado por sanitizeMsg; nunca é lida de volta do body do lead.
 */
export function extractInteractiveReply(msg: EvoMessage): InteractiveReply | null {
  const m = msg.message
  if (!m) return null

  if (m.buttonsResponseMessage?.selectedButtonId) {
    const id = m.buttonsResponseMessage.selectedButtonId
    return {
      kind: 'reply',
      id,
      label: m.buttonsResponseMessage.selectedDisplayText || id,
    }
  }

  const selectedRowId = m.listResponseMessage?.singleSelectReply?.selectedRowId
  if (selectedRowId) {
    return {
      kind: 'list',
      id: selectedRowId,
      label: m.listResponseMessage?.title || selectedRowId,
    }
  }

  return null
}

// resolveButtonIntent / getInteractiveOptionLabels / resolveDegradedNumericReply
// movidos pra ../_shared/interactive-intent.ts (Bloco 7, Fase 3) -- são
// PROVIDER-AGNÓSTICAS (operam só sobre o jsonb `interactive`, nunca sobre o
// formato cru Baileys), agora compartilhadas com o webhook Meta.
