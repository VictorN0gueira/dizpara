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
import { extractPhoneNumber } from './wa-duplicate-phone.ts'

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
  ownerJid?: string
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
  // provider='evolution' -- uma instância meta_official nunca aparece no
  // fetchInstances da Evolution (não existe lá), então sem este filtro ela
  // sempre seria tratada como "caiu" e marcada disconnected por engano.
  // Achado ao vivo em 2026-09-19 (mesma classe de bug de check-whatsapp-status
  // e manage-whatsapp-instance).
  let query = supabase.from('whatsapp_instances')
    .select('id, org_id, instance_name, status, phone_number')
    .eq('status', 'connected')
    .eq('provider', 'evolution')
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

  // Achado real (pedido do usuário, 2026-07-31): a checagem de número
  // duplicado (mesma org ou entre orgs) depende de `phone_number` estar
  // preenchido. Se a chamada de fetchInstances falhar transitoriamente no
  // exato momento do connect (best-effort em check-whatsapp-status), o campo
  // fica NULL pra sempre e essa instância nunca é pega como duplicata (nem
  // como duplicada, nem como a original já ocupando o número) — furo na
  // proteção. Esta reconciliação, que já faz a MESMA chamada bulk a cada
  // 10min, é o lugar barato de preencher isso de volta assim que o dado
  // ficar disponível — sem custo de rede extra.
  const evoByName = new Map<string, EvoBulkInstance>()
  for (const item of list) if (item?.name) evoByName.set(item.name, item)
  const staleIds = new Set(stale.map((i) => i.id))
  for (const inst of instances) {
    if (staleIds.has(inst.id)) continue
    if (inst.phone_number) continue
    const evoItem = evoByName.get(inst.instance_name)
    if (!evoItem || String(evoItem.connectionStatus ?? '').toLowerCase() !== 'open') continue
    const phoneNumber = extractPhoneNumber(evoItem as Record<string, unknown>)
    if (!phoneNumber) continue
    await supabase.from('whatsapp_instances').update({ phone_number: phoneNumber }).eq('id', inst.id)
  }

  return {
    checked: instances.length,
    disconnected: stale.map((i) => ({ instance_id: i.id, instance_name: i.instance_name })),
  }
}

// ─── Prune de instâncias fantasma ──────────────────────────────────────────
// Achado real (superadmin, 2026-08-05): uma instância apagada diretamente na
// Evolution API (fora do fluxo "Excluir" do app) nunca é limpa do banco —
// reconcileConnectedInstances (acima) só olha linhas 'connected' e nunca
// deleta nada. Isso deixava o painel do superadmin (admin_whatsapp_health,
// migration 431) mostrando conexões mortas pra sempre, e abria uma janela
// em que uma instância ainda 'connected' localmente (mas já apagada na
// Evolution) podia ser selecionada numa campanha nova.
//
// Só considera instâncias 'disconnected'/'error' — nunca 'connected' (essas
// primeiro precisam passar por reconcileConnectedInstances nesta mesma
// checagem periódica) nem 'qr_pending' (instância recém-criada, aguardando
// o primeiro QR — pode legitimamente ainda não aparecer no fetchInstances
// da Evolution por uma race de poucos segundos).

export interface DbInstanceForPrune {
  id: string
  org_id: string
  instance_name: string
  evolution_not_found_since: string | null
}

// Pura — separada pra ser testável sem mocks de rede/DB (deno test).
export function partitionByEvoPresence(
  dbInstances: DbInstanceForPrune[],
  evoList: EvoBulkInstance[],
): { present: DbInstanceForPrune[]; missing: DbInstanceForPrune[] } {
  const namesInEvo = new Set(evoList.map((item) => item.name).filter((n): n is string => !!n))
  return {
    present: dbInstances.filter((inst) => namesInEvo.has(inst.instance_name)),
    missing: dbInstances.filter((inst) => !namesInEvo.has(inst.instance_name)),
  }
}

// Debounce: só apaga depois de confirmada ausente por 2 checagens seguidas
// do cron de 10min (353_wa_connection_reconcile_cron.sql) — evita apagar por
// engano numa falha transitória da Evolution.
const GHOST_CONFIRM_MS = 15 * 60 * 1000

export interface PruneResult {
  checked: number
  markedMissing: Array<{ instance_id: string; instance_name: string }>
  deleted: Array<{ instance_id: string; instance_name: string }>
  restoredFromMissing: Array<{ instance_id: string; instance_name: string }>
}

export async function pruneGhostInstances(
  supabase: SupabaseLike,
  evoUrl: string,
  evoKey: string,
): Promise<PruneResult> {
  const empty: PruneResult = { checked: 0, markedMissing: [], deleted: [], restoredFromMissing: [] }

  // Mesmo motivo do filtro em reconcileConnectedInstances -- uma instância
  // meta_official nunca aparece no fetchInstances da Evolution, então sem
  // isso ela seria confirmada como "fantasma" e apagada 15min depois.
  const { data: rows, error } = await supabase
    .from('whatsapp_instances')
    .select('id, org_id, instance_name, evolution_not_found_since')
    .in('status', ['disconnected', 'error'])
    .eq('provider', 'evolution')
  if (error) throw error
  const instances = (rows ?? []) as DbInstanceForPrune[]
  if (instances.length === 0) return empty

  const res = await fetch(`${evoUrl}/instance/fetchInstances`, { headers: { apikey: evoKey } })
  if (!res.ok) {
    console.error(`[wa-connection-check] Evolution respondeu ${res.status} — pulando prune de fantasmas`)
    return { ...empty, checked: instances.length }
  }
  const json = await res.json().catch(() => [])
  const list: EvoBulkInstance[] = Array.isArray(json) ? json : []

  const { present, missing } = partitionByEvoPresence(instances, list)

  const restoredFromMissing: PruneResult['restoredFromMissing'] = []
  for (const inst of present) {
    if (inst.evolution_not_found_since === null) continue
    await supabase.from('whatsapp_instances').update({ evolution_not_found_since: null }).eq('id', inst.id)
    restoredFromMissing.push({ instance_id: inst.id, instance_name: inst.instance_name })
  }

  const markedMissing: PruneResult['markedMissing'] = []
  const deleted: PruneResult['deleted'] = []
  const now = Date.now()
  for (const inst of missing) {
    if (inst.evolution_not_found_since === null) {
      await supabase.from('whatsapp_instances').update({ evolution_not_found_since: new Date().toISOString() }).eq('id', inst.id)
      markedMissing.push({ instance_id: inst.id, instance_name: inst.instance_name })
      continue
    }
    const elapsed = now - new Date(inst.evolution_not_found_since).getTime()
    if (elapsed < GHOST_CONFIRM_MS) continue

    // Mesma ordem segura do 'delete' em manage-whatsapp-instance/index.ts:
    // apaga do banco primeiro — se o FK RESTRICT (campanhas/histórico) barrar,
    // a linha simplesmente continua existindo (não é um erro a tratar aqui,
    // é o comportamento correto pra preservar histórico real). Evolution nem
    // precisa ser chamada: a instância já está confirmadamente ausente lá.
    const { error: delErr } = await supabase.from('whatsapp_instances').delete().eq('id', inst.id)
    if (delErr) {
      if (delErr.code === '23503') continue
      throw new Error(delErr.message)
    }
    deleted.push({ instance_id: inst.id, instance_name: inst.instance_name })
  }

  return { checked: instances.length, markedMissing, deleted, restoredFromMissing }
}
