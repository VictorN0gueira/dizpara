// src/shared/lib/whatsappTemplate/messageMode.ts
//
// Espelho frontend de supabase/functions/_shared/whatsapp/message-mode.ts --
// mesma convenção de espelhamento manual já usada no resto deste módulo
// (parse.ts/build.ts/bindings.ts etc.). Nunca editar um sem replicar no outro.
export type MessageMode = 'template' | 'free' | 'combined'

export function resolveMessageMode(explicitMode: MessageMode | null | undefined, hasTemplate: boolean): MessageMode {
  if (explicitMode) return explicitMode
  return hasTemplate ? 'template' : 'free'
}
