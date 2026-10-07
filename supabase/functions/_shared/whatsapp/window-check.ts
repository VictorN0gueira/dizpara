// supabase/functions/_shared/whatsapp/window-check.ts
//
// Janela de 24h da Meta Cloud API (Customer Service Window): mensagem de
// texto/interativa livre só pode ser enviada dentro de 24h da ÚLTIMA
// mensagem que o LEAD mandou pra empresa. Fora da janela, só template
// passa -- texto livre fora da janela é rejeitado pela Meta com o erro
// 131047 (já mapeado como 'outside_24h_window' em
// _shared/whatsapp/meta-errors.ts). Esta checagem roda ANTES do envio
// (proativa) pra nunca desperdiçar uma chamada de rede que a Meta
// rejeitaria de qualquer forma -- índice dedicado criado na migration 521
// (idx_whatsapp_messages_instance_phone_inbound).
//
// Fase 3 (Bloco 2b): `leadId` opcional -- fallback quando a busca por
// telefone não acha nada (formatação de telefone pode divergir entre o
// registro do lead e o que chegou de fato no webhook). Só roda no caminho
// raro em que a busca primária (indexada) já retornou vazio -- sem índice
// dedicado novo, reusa idx_wa_messages_lead(lead_id, sent_at desc) já
// existente (migration 014) e filtra instance_id/direction em memória
// sobre poucas linhas por lead.

const WINDOW_HOURS = 24

// BSUID (Task 19 do plano docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md):
// lead SEM telefone (usuário com username) não tem como ser achado por `phone`.
// O BSUID entra como ÚLTIMO passo e SÓ quando não há telefone -- com telefone, a
// ordem de sempre (telefone -> lead_id) fica exatamente como era.

// deno-lint-ignore no-explicit-any
async function lastInboundAt(supabase: any, filter: { instanceId: string; phone?: string; leadId?: string; bsuid?: string }): Promise<string | null | undefined> {
  let query = supabase
    .from('whatsapp_messages')
    .select('sent_at')
    .eq('instance_id', filter.instanceId)
    .eq('direction', 'inbound')
  query = filter.leadId
    ? query.eq('lead_id', filter.leadId)
    : filter.bsuid
      ? query.eq('contact_bsuid', filter.bsuid)
      : query.eq('phone', filter.phone)
  const { data, error } = await query.order('sent_at', { ascending: false }).limit(1).maybeSingle()
  if (error) {
    console.error('[window-check] falha ao consultar última mensagem inbound (fail-open):', error.message)
    return undefined // undefined = erro (fail-open); null = sem linha; string = achou
  }
  return data?.sent_at ?? null
}

// deno-lint-ignore no-explicit-any
export async function isWithin24hWindow(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  instanceId: string,
  // `null`/`undefined`/'' só para lead sem telefone (BSUID); com telefone, tudo como sempre.
  phone: string | null | undefined,
  leadId?: string,
  bsuid?: string | null,
): Promise<boolean> {
  if (phone) {
    const byPhone = await lastInboundAt(supabase, { instanceId, phone })
    if (byPhone === undefined) return true // fail-open em erro de query (mesma filosofia de sempre)
    if (byPhone) return isRecentEnough(byPhone)
  }

  if (leadId) {
    const byLead = await lastInboundAt(supabase, { instanceId, leadId })
    if (byLead === undefined) return true
    if (byLead) return isRecentEnough(byLead)
  }

  // Último passo, só sem telefone: mensagens do lead gravadas só com BSUID.
  if (!phone && bsuid) {
    const byBsuid = await lastInboundAt(supabase, { instanceId, bsuid })
    if (byBsuid === undefined) return true
    if (byBsuid) return isRecentEnough(byBsuid)
  }

  return false
}

function isRecentEnough(sentAt: string): boolean {
  const lastInboundMs = new Date(sentAt).getTime()
  const cutoffMs = Date.now() - WINDOW_HOURS * 60 * 60 * 1000
  return lastInboundMs >= cutoffMs
}
