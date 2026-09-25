// src/features/campaigns/lib/buildMetaMessagePayload.ts
//
// Payload único pros 3 pontos de gravação de campanha (UPDATE, INSERT,
// recorrência em campaign_schedules.campaign_template) -- ELIMINA a
// duplicação de ternários quase-idênticos que já causou 3 achados HIGH de
// divergência real entre os 3 pontos (documentado no plano macro da Fase 3).
// Cobre só os 3 campos NOVOS (whatsapp_template_id/message_mode/
// template_bindings) -- os demais campos de cada INSERT/UPDATE (nome,
// corpo de texto livre, mídia solta, etc.) continuam sendo montados pelos
// call sites como já eram, este helper não tenta abarcar tudo.
import type { MetaMessageState } from './useMetaMessageState'

export interface MetaMessagePayloadInput {
  isSequence: boolean
  waProvider: 'evolution' | 'meta_official' | null
  state: MetaMessageState
}

export interface MetaMessagePayload {
  whatsapp_template_id: string | null
  message_mode: MetaMessageState['mode'] | null
  template_bindings: MetaMessageState['bindings'] | null
}

export function buildMetaMessagePayload({ isSequence, waProvider, state }: MetaMessagePayloadInput): MetaMessagePayload {
  if (isSequence || waProvider !== 'meta_official') {
    return { whatsapp_template_id: null, message_mode: null, template_bindings: null }
  }
  return {
    whatsapp_template_id: state.template?.id ?? null,
    message_mode: state.mode,
    template_bindings: state.bindings ?? null,
  }
}
