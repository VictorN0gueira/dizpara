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

// Decisão de ROLLOUT (não limitação técnica, diferente de
// INTERACTIVE_KINDS_BY_PROVIDER acima) -- reply/list/cta/carousel já
// confirmados ao vivo contra a Graph API real da Meta (spikes F1-F5,
// docs/superpowers/specs/2026-09-23-meta-fase3-spikes.md). location/contact
// têm builder pronto nos dois lados (buildMetaInteractiveMessage, ver
// ./meta.ts) mas NUNCA testados ao vivo -- escondidos do SELETOR até um
// spike real confirmar, apesar de não estarem em META_UNSUPPORTED_KINDS
// (que é só pix/poll, genuinamente impossíveis pra Meta em qualquer forma).
// Sem espelho no backend: é puramente sobre o que a UI oferece, não sobre o
// que o backend aceita/valida (validateInteractiveForMeta continua
// validando os 6 kinds de INTERACTIVE_KINDS_BY_PROVIDER.meta_official).
const META_PICKER_LIVE_VERIFIED_KINDS: InteractiveKind[] = ['reply', 'list', 'cta', 'carousel']

/** Tipos a oferecer no seletor (InteractiveKindPicker) pra este provider.
 * Idêntico a INTERACTIVE_KINDS_BY_PROVIDER pra Evolution; mais restritivo
 * pra Meta (rollout cauteloso dos 2 tipos nunca testados ao vivo). */
export function getPickerKindsForProvider(provider: WhatsAppProvider): InteractiveKind[] {
  if (provider !== 'meta_official') return INTERACTIVE_KINDS_BY_PROVIDER[provider]
  return INTERACTIVE_KINDS_BY_PROVIDER.meta_official.filter(k => META_PICKER_LIVE_VERIFIED_KINDS.includes(k))
}
