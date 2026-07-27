// Limpa slots órfãos antes de persistir, e trata retrocompatibilidade na
// leitura. O rascunho em memória do composer pode ter vários slots
// preenchidos ao mesmo tempo (o usuário foi trocando de tipo e cada troca
// deixou algo pra trás, via switchKind/stash) — o que vai pro banco só pode
// ter o slot do `kind` atual, senão um dado de outro tipo fica salvo junto
// sem nunca ser usado, e uma leitura futura pode se confundir sobre qual
// slot é o "de verdade".
//
// Só frontend — o backend recebe sempre o já normalizado.

import type { InteractiveMessage } from './types'

export function normalizeForPersist(msg: InteractiveMessage | null): InteractiveMessage | null {
  if (!msg) return null

  const clean: InteractiveMessage = { v: 1, kind: msg.kind }
  if (msg.title) clean.title = msg.title
  if (msg.footer) clean.footer = msg.footer
  if (msg.fallbackText) clean.fallbackText = msg.fallbackText

  switch (msg.kind) {
    case 'reply':
    case 'cta':
    case 'pix':
      clean.buttons = msg.buttons
      break
    case 'list':
      clean.list = msg.list
      break
    case 'carousel':
      clean.carousel = msg.carousel
      break
    case 'poll':
      clean.poll = msg.poll
      break
    case 'location':
      clean.location = msg.location
      break
    case 'contact':
      clean.contact = msg.contact
      break
  }
  return clean
}

/**
 * Lê um valor vindo do banco (jsonb) com desconfiança: uma variante legada
 * `{body}` de `body_variants` (sem `interactive`), um `kind` desconhecido de
 * uma versão futura revertida, ou lixo — tudo isso degrada pra `null`
 * (= campanha de texto puro) em vez de quebrar a tela.
 */
export function parseStoredInteractive(raw: unknown): InteractiveMessage | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  if (obj.v !== 1) return null
  const knownKinds = ['reply', 'cta', 'pix', 'list', 'carousel', 'poll', 'location', 'contact']
  if (typeof obj.kind !== 'string' || !knownKinds.includes(obj.kind)) return null
  return raw as InteractiveMessage
}
