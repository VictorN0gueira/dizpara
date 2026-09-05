// Lógica de sincronização de grupos de WhatsApp de uma instância, extraída de
// fetch-whatsapp-groups/index.ts pra ser reusada tanto pelo sync manual (botão
// "Atualizar grupos") quanto pelo cron diário (run-whatsapp-groups-sync).

export const EVO_URL = (Deno.env.get('EVOLUTION_API_URL') ?? 'https://api-evolution-api.d1bqam.easypanel.host').replace(/\/$/, '')
export const EVO_KEY = Deno.env.get('EVOLUTION_API_KEY') ?? ''

const EVO_URL_HOSTNAME = (() => {
  try { return new URL(Deno.env.get('EVOLUTION_API_URL') ?? '').hostname } catch { return '' }
})()

export function validateEvoUrl(url: string): string {
  const parsed = new URL(url)
  if (EVO_URL_HOSTNAME && parsed.hostname !== EVO_URL_HOSTNAME) {
    throw new Error(`Host evolution não autorizado: ${parsed.hostname}`)
  }
  return url.replace(/\/$/, '')
}

// Participante de grupo, conforme retornado por fetchAllGroups com
// getParticipants=true. `admin` costuma ser 'admin' | 'superadmin' | null/undefined.
interface EvoGroupParticipant {
  id?: string
  admin?: string | null
}

// Formato de item de grupo esperado da Evolution API (varia entre versões,
// por isso todos os campos são opcionais e tratados com fallback abaixo).
interface EvoGroupItem {
  id?: string
  subject?: string
  name?: string
  pictureUrl?: string
  profilePicUrl?: string
  size?: number
  participants?: EvoGroupParticipant[]
  announce?: boolean
  isAnnounce?: boolean
  desc?: string
  description?: string
  creation?: number | string
  owner?: string
  subjectOwner?: string
  restrict?: boolean
}

interface GroupAdmin {
  jid: string
  is_super_admin: boolean
}

interface WhatsappGroupUpsertRow {
  org_id: string
  instance_id: string
  group_jid: string
  name: string
  picture_url: string | null
  participant_count: number | null
  is_announce: boolean
  last_synced_at: string
  description: string | null
  group_created_at: string | null
  owner_jid: string | null
  admins: GroupAdmin[]
  is_restricted: boolean
}

// Extrai os campos de um grupo defensivamente — a Evolution API varia o
// formato de campo entre versões (subject vs name, pictureUrl vs profilePicUrl, etc.)
function extractGroup(item: EvoGroupItem, orgId: string, instanceId: string, now: string): WhatsappGroupUpsertRow | null {
  const groupJid = item.id
  if (!groupJid) return null

  const name = item.subject ?? item.name ?? item.id ?? 'Grupo sem nome'
  const pictureUrl = item.pictureUrl ?? item.profilePicUrl ?? null
  const participants = Array.isArray(item.participants) ? item.participants : []
  const participantCount = typeof item.size === 'number' ? item.size : participants.length || null
  const isAnnounce = item.announce ?? item.isAnnounce ?? false
  const description = item.desc ?? item.description ?? null
  // `creation` vem em epoch-segundos, mas algumas versões/serializações da
  // Evolution mandam como string — aceita ambos. Ausente/inválido → null
  // (não quebra a linha).
  const creationNum = typeof item.creation === 'string' ? Number(item.creation) : item.creation
  const groupCreatedAt = typeof creationNum === 'number' && Number.isFinite(creationNum) && creationNum > 0
    ? new Date(creationNum * 1000).toISOString()
    : null
  const ownerJid = item.owner ?? item.subjectOwner ?? null
  const isRestricted = item.restrict ?? false
  const admins: GroupAdmin[] = participants
    .filter((p): p is EvoGroupParticipant & { id: string } => typeof p.id === 'string' && !!p.admin)
    .map(p => ({ jid: p.id, is_super_admin: p.admin === 'superadmin' }))

  return {
    org_id: orgId,
    instance_id: instanceId,
    group_jid: groupJid,
    name,
    picture_url: pictureUrl,
    participant_count: participantCount,
    is_announce: isAnnounce,
    last_synced_at: now,
    description,
    group_created_at: groupCreatedAt,
    owner_jid: ownerJid,
    admins,
    is_restricted: isRestricted,
  }
}

export interface WhatsappGroupsSyncResult {
  synced: number
  removed: number
  error?: string
}

export async function syncWhatsappGroupsForInstance(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  params: { orgId: string; instanceId: string; instanceName: string; evoUrl: string; evoKey: string },
): Promise<WhatsappGroupsSyncResult> {
  const { orgId, instanceId, instanceName, evoUrl, evoKey } = params

  let evoResult: EvoGroupItem[] = []
  let syncAvailable = true
  let debugError = ''

  try {
    // getParticipants=true: precisamos da lista de participantes para extrair
    // os admins do grupo (usados no detalhe do grupo). Custo aceito — é uma
    // única chamada, com o mesmo timeout e degradação graciosa já existentes.
    // Fase 5 da mega-auditoria (CRÍTICO): instanceName é texto livre sem
    // validação de formato no banco (só UNIQUE) — sem encodeURIComponent,
    // um instance_name tipo "../fetchAllGroups/<instancia-de-outra-org>"
    // fazia esta chamada buscar (e depois gravar sob o org_id do atacante)
    // os grupos de QUALQUER outra organização. Mesmo bug já corrigido em
    // check-whatsapp-status (Fase 2.3) mas nunca propagado pra este arquivo.
    const endpoint = `${evoUrl}/group/fetchAllGroups/${encodeURIComponent(instanceName)}?getParticipants=true`
    console.log(`[whatsapp-groups-sync] GET ${endpoint} org=${orgId} instance=${instanceName}`)

    const evoRes = await fetch(endpoint, {
      method: 'GET',
      headers: { apikey: evoKey },
      signal: AbortSignal.timeout(30_000),
    })

    const rawText = await evoRes.text()
    console.log(`[whatsapp-groups-sync] status=${evoRes.status} body=${rawText.slice(0, 500)}`)

    if (!evoRes.ok) {
      debugError = `HTTP ${evoRes.status}: ${rawText.slice(0, 200)}`
      syncAvailable = false
    } else {
      try {
        const raw = JSON.parse(rawText)
        evoResult = Array.isArray(raw) ? raw : []
        if (!Array.isArray(raw)) {
          console.warn('[whatsapp-groups-sync] Resposta não é array:', rawText.slice(0, 200))
          syncAvailable = false
        }
      } catch {
        console.warn('[whatsapp-groups-sync] JSON inválido:', rawText.slice(0, 200))
        syncAvailable = false
      }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.warn('[whatsapp-groups-sync] Exceção ao chamar Evolution API:', msg)
    debugError = msg
    syncAvailable = false
  }

  // Graceful degradation: endpoint não disponível nesta versão da Evolution API
  if (!syncAvailable) {
    console.error('[whatsapp-groups-sync] Erro interno:', debugError)
    return { synced: 0, removed: 0, error: 'sync_unavailable' }
  }

  // ── Extração defensiva + persistência ─────────────────────────────────────
  const now = new Date().toISOString()
  const rows = evoResult
    .map(item => extractGroup(item, orgId, instanceId, now))
    .filter((row): row is WhatsappGroupUpsertRow => row !== null)

  if (rows.length === 0) {
    console.log(`[whatsapp-groups-sync] org=${orgId} instance=${instanceName} nenhum grupo válido recebido (total_bruto=${evoResult.length})`)
    return { synced: 0, removed: 0 }
  }

  // NÃO inclui `is_favorite` no payload: é um campo do usuário, não da
  // sincronização. Como a coluna fica de fora do payload, o upsert do
  // Supabase (INSERT ... ON CONFLICT DO UPDATE) monta a lista de colunas do
  // SET a partir das chaves do objeto — `is_favorite` nunca entra no SET,
  // então um UPDATE preserva o valor atual; num INSERT novo ela recebe o
  // DEFAULT false da coluna.
  const { data: upserted, error: upsertErr } = await supabase
    .from('whatsapp_groups')
    .upsert(rows, { onConflict: 'instance_id,group_jid' })
    .select('id')

  if (upsertErr) {
    console.error('[whatsapp-groups-sync] Erro ao persistir grupos:', upsertErr.message)
    return { synced: 0, removed: 0, error: 'persist_failed' }
  }

  const syncedCount = upserted?.length ?? rows.length

  // Remove grupos que deixaram de existir (bot removido, grupo excluído).
  // fetchAllGroups DEVERIA retornar o catálogo completo da instância numa
  // chamada só — mas o store do Baileys (por trás da Evolution API) hidrata
  // INCREMENTALMENTE depois de uma reconexão. Um sync disparado ~30s após
  // reconectar pode trazer 12 de 80 grupos reais — sem essa proteção, os 68
  // "faltantes" (que ainda existem de verdade) eram tratados como removidos
  // e apagados em cascata, destruindo is_favorite/invite_code/admins/
  // description permanentemente (achado 15.1 da auditoria).
  const freshJids = new Set(rows.map(r => r.group_jid))
  const { data: existingGroups } = await supabase
    .from('whatsapp_groups')
    .select('group_jid')
    .eq('instance_id', instanceId)
  const existingCount = existingGroups?.length ?? 0

  // Sinal de sync parcial: a resposta trouxe menos da metade do que já
  // tínhamos persistido. Não é confiável tratar a diferença como "removida"
  // — pula a limpeza desta rodada inteira (os grupos recém-recebidos ainda
  // são upsertados normalmente acima; só a REMOÇÃO fica suspensa).
  const PARTIAL_SYNC_RATIO = 0.5
  if (existingCount > 0 && rows.length < existingCount * PARTIAL_SYNC_RATIO) {
    console.warn(`[whatsapp-groups-sync] org=${orgId} instance=${instanceName} resposta com ${rows.length} grupo(s) contra ${existingCount} já persistido(s) — suspeita de sync parcial do Baileys, pulando remoção de obsoletos nesta rodada`)
    return { synced: syncedCount, removed: 0 }
  }

  const staleJids = (existingGroups ?? [])
    .map((g: { group_jid: string }) => g.group_jid)
    .filter((jid: string) => !freshJids.has(jid))
  if (staleJids.length > 0) {
    const { error: pruneErr } = await supabase
      .from('whatsapp_groups')
      .delete()
      .eq('instance_id', instanceId)
      .in('group_jid', staleJids)
    if (pruneErr) console.warn('[whatsapp-groups-sync] falha ao remover grupos obsoletos:', pruneErr.message)
    else console.log(`[whatsapp-groups-sync] org=${orgId} instance=${instanceName} removidos ${staleJids.length} grupo(s) obsoleto(s)`)
  }

  console.log(`[whatsapp-groups-sync] org=${orgId} instance=${instanceName} synced=${syncedCount}`)

  return { synced: syncedCount, removed: staleJids.length }
}
