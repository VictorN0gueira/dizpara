// supabase/functions/_shared/whatsapp/usage-log.ts
//
// Metering de custo do canal WhatsApp oficial (Bloco E). A Meta migrou de
// cobrança por CONVERSA (modelo CBP) pra cobrança por MENSAGEM ENTREGUE
// (modelo PMP) em jul/2025 -- o `pricing_model` que chega hoje no webhook de
// status é "PMP", não mais "CBP" (ver migration 522 e o cabeçalho do plano
// do Bloco E). O payload de status nunca traz o valor em dinheiro, só
// billable/category; o preço vem da nossa própria tabela de referência
// (whatsapp_conversation_prices, hoje só com linhas pra 'BR' -- 100% do
// público do DizPara é brasileiro, YAGNI resolver outro país agora).
//
// Dedup: whatsapp_official_usage_log tem índice único parcial em `wamid`
// (migration 522) -- a Meta documenta entrega de webhook "at least once",
// então um retry da mesma entrega gera a mesma wamid e cai em unique
// violation, tratado abaixo como não-erro (não é falha real, é o
// mecanismo de dedup funcionando).

export interface MetaStatusPricing {
  billable?: boolean
  pricing_model?: string
  category?: string
}

interface LogUsageParams {
  // deno-lint-ignore no-explicit-any
  supabase: any
  orgId: string
  instanceId: string
  wamid: string
  pricing: MetaStatusPricing | undefined
  campaignId?: string | null
}

const DEFAULT_COUNTRY = 'BR'

// Grava 1 linha de custo por mensagem faturável. Silenciosamente não faz
// nada se `pricing` não vier ou não indicar `billable: true` -- nem toda
// entrega de status é cobrada (ex.: 'sent'/'read' de mensagens dentro da
// janela de serviço gratuita não trazem pricing, ou trazem billable=false).
export async function logOfficialWhatsAppUsage(params: LogUsageParams): Promise<void> {
  const { supabase, orgId, instanceId, wamid, pricing, campaignId } = params
  if (!pricing || pricing.billable !== true || !pricing.category) return

  const category = pricing.category.toUpperCase()
  const priceUsd = await resolvePriceUsd(supabase, DEFAULT_COUNTRY, category)

  const { error } = await supabase.from('whatsapp_official_usage_log').insert({
    org_id: orgId,
    instance_id: instanceId,
    wamid,
    category,
    country: DEFAULT_COUNTRY,
    cost_usd: priceUsd ?? 0,
    billable: true,
    campaign_id: campaignId ?? null,
  })

  // Unique violation em wamid = reentrega de webhook, não é erro real (ver
  // comentário de dedup no topo do arquivo).
  if (error && !String(error.message ?? '').includes('duplicate key')) {
    console.error('[usage-log] falha ao gravar uso do WhatsApp oficial:', error.message)
  }
}

// Resolve o preço vigente (mais recente `effective_from` <= hoje) pra uma
// categoria/país -- permite reajustar preço no futuro inserindo uma nova
// linha com `effective_from` futuro, sem apagar o histórico usado por
// linhas já gravadas em whatsapp_official_usage_log.
// deno-lint-ignore no-explicit-any
async function resolvePriceUsd(supabase: any, country: string, category: string): Promise<number | null> {
  const { data, error } = await supabase
    .from('whatsapp_conversation_prices')
    .select('price_usd')
    .eq('country', country)
    .eq('category', category)
    // Dia em UTC DE PROPÓSITO: `effective_from` é a vigência do tarifário da Meta (rate card), não uma data que o cliente lê, e o
    // frontend (whatsappConversationPrice.ts) usa o mesmo critério. A regra "horário de Brasília" vale para o que o cliente vê.
    .lte('effective_from', new Date().toISOString().slice(0, 10))
    .order('effective_from', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (error) {
    console.error('[usage-log] falha ao resolver preço de referência:', error.message)
    return null
  }

  // Achado silent-failure-hunter 2026-09-30: maybeSingle() sem erro mas
  // sem linha (data: null) significa "não existe preço cadastrado pra essa
  // categoria/país" -- diferente de uma falha real de consulta (tratada
  // acima). Sem este log, uma mensagem GENUINAMENTE faturável (billable:true
  // confirmado pela Meta) é gravada com cost_usd=0 silenciosamente, sem
  // nenhum jeito de distinguir "categoria sem preço cadastrado" de "é
  // realmente grátis" -- sub-relata o consumo real nos painéis de custo
  // (admin_waba_health / consumo por WABA) sem deixar rastro.
  if (data?.price_usd === undefined || data?.price_usd === null) {
    console.warn(`[usage-log] sem preço cadastrado pra categoria=${category} país=${country} -- gravando custo 0, pode estar sub-relatando consumo real`)
  }

  return data?.price_usd ?? null
}
