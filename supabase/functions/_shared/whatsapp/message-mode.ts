// supabase/functions/_shared/whatsapp/message-mode.ts
//
// message_mode (migration 531, campaigns.message_mode/campaign_steps.message_mode)
// -- NULL significa campanha/passo criado ANTES deste campo existir (legado):
// nesse caso o modo é INFERIDO por ter ou não um whatsapp_template_id
// vinculado, nunca fica indefinido.
export type MessageMode = 'template' | 'free' | 'combined'

export function resolveMessageMode(explicitMode: MessageMode | null | undefined, hasTemplate: boolean): MessageMode {
  if (explicitMode) return explicitMode
  return hasTemplate ? 'template' : 'free'
}
