// src/features/automations/lib/whatsappActionPayload.ts
//
// Tipo do payload da ação "Enviar WhatsApp" de automações clássicas
// (trigger-processor). Bloco 8b (Fase 3) acrescenta os 3 campos de template
// Meta (whatsapp_template_id/message_mode/template_bindings) ao payload, que
// nunca foi só string -- mesmo achado já citado no plano macro
// ("WhatsAppActionPayload tipado, sai do Record<string,string>").
//
// Divergência do plano (achado ao vivo lendo Automations.tsx antes de
// editar, Task 1 Passo 1): `actionPayloads` no modal é um ÚNICO mapa
// compartilhado por TODOS os 8 tipos de ação (send_whatsapp, send_email,
// add_tag, change_status, remove_tag, add_note, send_webhook,
// assign_to_group, update_score) -- não só send_whatsapp. Os outros 7 tipos
// têm payloads genuinamente string-only (tag, status, note, url, group_id,
// operation, value, subject, email_config_id) e o código já lê/escreve
// todos eles através do MESMO `const p = getPayload(at)` dentro de um único
// `.map()`. Trocar o tipo do mapa inteiro por WhatsAppActionPayload quebraria
// a tipagem desses outros 7 tipos (fora de escopo deste bloco) -- e nem
// seria estruturalmente honesto, porque `message_mode`/`template_bindings`
// NUNCA foram strings (ver assinatura abaixo), então não cabem no
// Record<string,string> genérico que os outros 7 tipos legitimamente usam.
// Solução adotada: manter o mapa compartilhado como Record<string,string>
// (zero mudança pros outros 7 tipos) e expor este tipo mais rico + um
// adaptador (asWhatsAppActionPayload, abaixo) usado só dentro do bloco
// `at === 'send_whatsapp'` de Automations.tsx -- ver `setWaPayload` lá.
import type { MessageMode } from '@/shared/lib/whatsappTemplate/messageMode'
import type { TemplateBindings } from '@/shared/lib/whatsappTemplate/bindings'

export interface WhatsAppActionPayload {
  instance_id?: string
  message?: string
  target?: 'lead' | 'group'
  group_jid?: string
  group_name?: string
  media_url?: string
  media_type?: string
  mention_all?: string // 'true'|'false' -- mantém string por compatibilidade com o payload já gravado (achado real do trigger-processor: "payload de Automações simples é sempre string")
  whatsapp_template_id?: string
  message_mode?: MessageMode | null
  template_bindings?: TemplateBindings | null
}

/**
 * Lê o slot bruto de `actionPayloads` (compartilhado, tipado
 * Record<string,string> por causa dos outros 7 tipos de ação do modal) como
 * o formato tipado real da ação "Enviar WhatsApp". Cast seguro em runtime:
 * o valor já É um objeto JS livre (vira jsonb em `triggers.action_payload`),
 * só o tipo estático do TS que era uma aproximação solta demais pra cobrir
 * os 2 campos novos que não são string (message_mode/template_bindings).
 */
export function asWhatsAppActionPayload(raw: Record<string, string> | undefined): WhatsAppActionPayload {
  return (raw ?? {}) as WhatsAppActionPayload
}
