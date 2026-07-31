// Correção pós-plano Anti-ban v3 (2026-07-31, achado em produção): a detecção
// de queda de conexão era 100% reativa — webhook CONNECTION_UPDATE da
// Evolution, ou o cliente abrir "Conexões" (check-whatsapp-status), ou uma
// campanha ativa tentar enviar (pré-check em send-whatsapp). Uma instância
// que cai sem nenhuma dessas três coisas acontecer fica 'connected' no banco
// indefinidamente: achado real (duas instâncias reais caíram — uma há quase
// 24h — sem nenhuma notificação ao cliente, e o painel admin, que lê o mesmo
// campo stale, também mostrou "conectado").
//
// Este módulo é o quarto caminho: reconciliação periódica (cron —
// 353_wa_connection_reconcile_cron.sql) que consulta em massa
// GET /instance/fetchInstances (uma única chamada cobre TODAS as instâncias
// do servidor Evolution, independente de quantas existam) e corrige qualquer
// divergência. Reusa exatamente o mesmo fluxo (marca disconnected, loga na
// linha do tempo, notifica o cliente) já usado em handleConnectionUpdate
// (whatsapp-webhook/index.ts), extraído aqui pra não duplicar uma terceira vez.
//
// Schema real confirmado em produção (Evolution API 2.4.0-rc2) — fetchInstances
// SEM filtro de instanceName retorna um array FLAT (não aninhado em
// `.instance` como o endpoint connectionState): [{ name,
// connectionStatus: 'open'|'close'|'connecting', disconnectionReasonCode,
// disconnectionAt, ... }].
// deno-lint-ignore no-explicit-any
type SupabaseLike = any

export interface ReconcileResult {
  checked: number
  disconnected: Array<{ instance_id: string; instance_name: string }>
}

export async function markInstanceDisconnected(
  supabase: SupabaseLike,
  p: { instanceId: string; orgId: string; instanceName: string; previousStatus: string },
): Promise<void> {
  await supabase.from('whatsapp_instances').update({
    status: 'disconnected', webhook_registered: false, qr_code: null,
  }).eq('id', p.instanceId)

  // Evita duplicar evento/notificação se outro caminho (webhook, pré-check de
  // campanha) já tiver marcado esta instância como desconectada primeiro.
  if (p.previousStatus === 'disconnected') return

  await supabase.rpc('log_wa_instance_event', {
    p_org_id: p.orgId,
    p_instance_id: p.instanceId,
    p_event_type: 'connection_lost',
    p_detail: { from: p.previousStatus, to: 'disconnected', reason: 'reconcile_cron' },
  }).then(() => {}, (e: unknown) => console.error('[wa-connection-check] log_wa_instance_event falhou:', e))

  await supabase.from('notifications').insert({
    org_id: p.orgId,
    title: `WhatsApp "${p.instanceName}" desconectado`,
    body: `A instância "${p.instanceName}" caiu. Reconecte em "Conexões" para continuar enviando mensagens.`,
    type: 'error',
    link: '/connections',
  })
}

export interface EvoBulkInstance {
  name?: string
  connectionStatus?: string
}

// Pura — separada pra ser testável sem mocks de rede/DB (deno test).
export function findStaleConnected(
  dbInstances: Array<{ id: string; org_id: string; instance_name: string; status: string }>,
  evoList: EvoBulkInstance[],
): Array<{ id: string; org_id: string; instance_name: string; status: string }> {
  const statusByName = new Map<string, string>()
  for (const item of evoList) {
    if (item?.name) statusByName.set(item.name, String(item.connectionStatus ?? '').toLowerCase())
  }
  return dbInstances.filter((inst) => statusByName.get(inst.instance_name) !== 'open')
}

export async function reconcileConnectedInstances(
  supabase: SupabaseLike,
  evoUrl: string,
  evoKey: string,
  opts: { instanceIds?: string[] } = {},
): Promise<ReconcileResult> {
  let query = supabase.from('whatsapp_instances')
    .select('id, org_id, instance_name, status')
    .eq('status', 'connected')
  if (opts.instanceIds && opts.instanceIds.length > 0) {
    query = query.in('id', opts.instanceIds)
  }
  const { data: rows, error } = await query
  if (error) throw error
  const instances = rows ?? []
  if (instances.length === 0) return { checked: 0, disconnected: [] }

  const res = await fetch(`${evoUrl}/instance/fetchInstances`, { headers: { apikey: evoKey } })
  if (!res.ok) {
    // Evolution indisponível (401/403/5xx) não é sinal confiável de queda —
    // mesmo motivo já documentado em check-whatsapp-status. Não marca nada.
    console.error(`[wa-connection-check] Evolution respondeu ${res.status} — pulando reconciliação`)
    return { checked: instances.length, disconnected: [] }
  }
  const json = await res.json().catch(() => [])
  const list: EvoBulkInstance[] = Array.isArray(json) ? json : []

  const stale = findStaleConnected(instances, list)
  for (const inst of stale) {
    await markInstanceDisconnected(supabase, {
      instanceId: inst.id, orgId: inst.org_id, instanceName: inst.instance_name, previousStatus: inst.status,
    })
  }
  return {
    checked: instances.length,
    disconnected: stale.map((i) => ({ instance_id: i.id, instance_name: i.instance_name })),
  }
}
