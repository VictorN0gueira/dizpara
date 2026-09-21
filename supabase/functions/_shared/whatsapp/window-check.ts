// supabase/functions/_shared/whatsapp/window-check.ts
//
// Janela de 24h da Meta Cloud API (Customer Service Window): mensagem de
// texto livre só pode ser enviada dentro de 24h da ÚLTIMA mensagem que o
// LEAD mandou pra empresa. Fora da janela, só template passa -- texto
// livre fora da janela é rejeitado pela Meta com o erro 131047
// (já mapeado como 'outside_24h_window' em _shared/whatsapp/meta-errors.ts).
// Esta checagem roda ANTES do envio (proativa) pra nunca desperdiçar uma
// chamada de rede que a Meta rejeitaria de qualquer forma -- índice
// dedicado criado na migration 521
// (idx_whatsapp_messages_instance_phone_inbound).

const WINDOW_HOURS = 24

// deno-lint-ignore no-explicit-any
export async function isWithin24hWindow(supabase: any, instanceId: string, phone: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('whatsapp_messages')
    .select('sent_at')
    .eq('instance_id', instanceId)
    .eq('phone', phone)
    .eq('direction', 'inbound')
    .order('sent_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  // Falha ABERTO em erro de query (mesma filosofia de pode_contatar em
  // send-whatsapp/index.ts) -- achado real de revisão de segurança: um
  // blip transitório de rede/DB não pode virar uma falha PERMANENTE e
  // sem retry (outside_24h_window está em PERMANENT_ERRORS,
  // _shared/retry-policy.ts) pra um envio que a Meta aceitaria de
  // verdade. Deixa a própria Graph API decidir nesse caso -- é
  // exatamente o comportamento de antes desta checagem proativa existir.
  if (error) {
    console.error('[window-check] falha ao consultar última mensagem inbound (fail-open):', error.message)
    return true
  }

  if (!data?.sent_at) return false

  const lastInboundMs = new Date(data.sent_at).getTime()
  const cutoffMs = Date.now() - WINDOW_HOURS * 60 * 60 * 1000
  return lastInboundMs >= cutoffMs
}
