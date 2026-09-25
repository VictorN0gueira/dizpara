// src/shared/lib/interactive/providers.ts
//
// Espelho de supabase/functions/_shared/whatsapp/meta-interactive-providers.ts
// -- abstração fina sobre "qual provider suporta qual kind de interativa",
// usada por composers/wizards do frontend pra saber o que mostrar/permitir
// sem espalhar `if (provider === 'meta_official')` pela UI toda.

import type { InteractiveKind, InteractiveMessage } from './types'
import { META_UNSUPPORTED_KINDS } from './meta'
import { INTERACTIVE_KINDS } from './kinds'

export type WhatsAppProvider = 'evolution' | 'meta_official'

const ALL_KINDS: InteractiveKind[] = ['reply', 'cta', 'pix', 'list', 'carousel', 'poll', 'location', 'contact']

export const INTERACTIVE_KINDS_BY_PROVIDER: Record<WhatsAppProvider, InteractiveKind[]> = {
  evolution: ALL_KINDS,
  meta_official: ALL_KINDS.filter(k => !META_UNSUPPORTED_KINDS.includes(k)),
}

export interface CoerceResult {
  message: InteractiveMessage | null
  warning?: string
}

// Nunca deixa uma interativa incompatível "sumir calada" -- se o kind não é
// suportado pelo provider alvo, devolve null + um aviso explícito (quem
// chama decide o que fazer: stash, toast, remover do form).
export function coerceForProvider(msg: InteractiveMessage | null, provider: WhatsAppProvider): CoerceResult {
  if (!msg) return { message: null }
  if (INTERACTIVE_KINDS_BY_PROVIDER[provider].includes(msg.kind)) {
    return { message: msg }
  }
  const label = INTERACTIVE_KINDS[msg.kind]?.label ?? msg.kind
  return {
    message: null,
    warning: `O tipo de mensagem interativa "${label}" não é suportado pelo canal ${provider === 'meta_official' ? 'WhatsApp Oficial (Meta)' : 'WhatsApp via QR Code'} — foi removido ao trocar de conexão.`,
  }
}
