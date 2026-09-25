// supabase/functions/_shared/whatsapp/record-outbound.ts
//
// Grava a mensagem OUTBOUND enviada via Meta em whatsapp_messages -- mesmo
// INSERT que já existia duplicado nos 2 loops de send-whatsapp/index.ts
// (linhas ~1739-1744 multi, ~2719-2724 legado: org_id, instance_id, lead_id,
// phone, direction, body, external_id, status, sent_at), agora
// compartilhado. Corrige o achado real do plano macro: `body` grava aqui o
// texto REAL enviado (renderedText de dispatchMetaMessage), nunca o
// body_text genérico da campanha -- pra um template "Olá {{1}}, ..." o
// histórico/IA passa a mostrar "Olá Maria, ..." de verdade, não o template
// cru com placeholder. Também é a primeira vez que interactive_sent (jsonb,
// migration 307) é gravada de fato -- só quando a mensagem livre usou uma
// interativa (nunca pra template, que não suporta interativa).
//
// Nunca lança -- mesmo padrão de tolerância a falha de log já usado no
// INSERT original (erro só é logado via console.error, o envio em si já
// aconteceu e não deve ser desfeito por uma falha de gravação de histórico).

export interface RecordOutboundParams {
  // deno-lint-ignore no-explicit-any
  supabase: any
  orgId: string
  instanceId: string
  leadId: string
  phone: string
  renderedText: string
  waMessageId: string | null
  variant: 'template' | 'free'
  hasInteractive: boolean // true quando a chamada livre carregava uma InteractiveMessage de fato enviada
}

export async function recordOutbound(params: RecordOutboundParams): Promise<void> {
  const payload: Record<string, unknown> = {
    org_id: params.orgId,
    instance_id: params.instanceId,
    lead_id: params.leadId,
    phone: params.phone,
    direction: 'outbound',
    body: params.renderedText || '[mídia]',
    external_id: params.waMessageId,
    status: 'delivered',
    sent_at: new Date().toISOString(),
  }
  // interactive_sent só é preenchido no caso real (free + interativa) --
  // omitir a chave nos demais casos preserva o comportamento de sempre
  // (coluna fica NULL, nunca grava `false` explícito por engano).
  if (params.variant === 'free' && params.hasInteractive) {
    payload.interactive_sent = true
  }
  const { error } = await params.supabase.from('whatsapp_messages').insert(payload)
  if (error) console.error('[record-outbound] falha ao gravar outbound em whatsapp_messages:', error)
}
