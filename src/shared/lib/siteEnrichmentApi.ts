// Chamadas do navegador às RPCs do enriquecimento pelo site (migration 607). A organização NUNCA vai no pedido: o banco a deriva da sessão
// (`my_org_id()`), checa pagamento, permissão `can_enrich_leads`, cota e limite de pedidos. Aqui só se divide em lotes e se lê a resposta.
import { supabase } from '@/shared/lib/supabase'
import {
  chunkLeadIds,
  mergeSiteEnrichResults,
  parseSiteEnrichResult,
  parseSiteEnrichStatus,
  siteEnrichErrorFromRpc,
  type SiteEnrichRequestResult,
  type SiteEnrichStatus,
} from '@/shared/lib/siteEnrichment'

/** As RPCs novas ainda não estão nos tipos gerados do cliente: mesmo padrão `as never` das demais RPCs recentes do projeto. */
export async function fetchSiteEnrichStatus(): Promise<SiteEnrichStatus> {
  const { data, error } = await supabase.rpc('get_my_site_enrich_status' as never)
  // Falha de consulta = recurso desligado na tela (o botão some); nunca um erro que derrube a página de leads.
  if (error) return { enabled: false, can_enrich: false }
  return parseSiteEnrichStatus(data)
}

/**
 * Pede o enriquecimento em lotes de 200 (teto da RPC). O primeiro erro interrompe (o que já entrou continua na fila e o resultado lembra
 * quantos foram); cota esgotada também interrompe — os lotes seguintes só gastariam pedidos do limite por minuto sem poder enfileirar nada.
 */
export async function requestSiteEnrichment(leadIds: readonly string[]): Promise<SiteEnrichRequestResult> {
  const results: SiteEnrichRequestResult[] = []
  for (const chunk of chunkLeadIds(leadIds)) {
    const { data, error } = await supabase.rpc('request_lead_enrichment' as never, { p_lead_ids: chunk } as never)
    const result = error ? siteEnrichErrorFromRpc(error) : parseSiteEnrichResult(data)
    results.push(result)
    if (!result.ok || result.quota_exhausted) break
  }
  return mergeSiteEnrichResults(results)
}
