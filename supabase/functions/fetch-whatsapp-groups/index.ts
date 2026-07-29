import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const EVO_URL = (Deno.env.get('EVOLUTION_API_URL') ?? 'https://api-evolution-api.d1bqam.easypanel.host').replace(/\/$/, '')
const EVO_KEY = Deno.env.get('EVOLUTION_API_KEY') ?? ''

const EVO_URL_HOSTNAME = (() => {
  try { return new URL(Deno.env.get('EVOLUTION_API_URL') ?? '').hostname } catch { return '' }
})()

function validateEvoUrl(url: string): string {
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

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // ── Auth ──────────────────────────────────────────────────────────────────
  const authHeader = req.headers.get('Authorization')
  if (!authHeader) {
    return new Response(JSON.stringify({ error: 'Não autenticado' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  const token = authHeader.replace('Bearer ', '')
  const { data: { user }, error: authErr } = await supabase.auth.getUser(token)
  if (authErr || !user) {
    return new Response(JSON.stringify({ error: 'Token inválido' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  const { data: profile } = await supabase
    .from('profiles')
    .select('org_id, role')
    .eq('id', user.id)
    .single()
  if (!profile?.org_id) {
    return new Response(JSON.stringify({ error: 'Perfil não encontrado' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // ── Parse body ────────────────────────────────────────────────────────────
  let body: { instance_id?: string }
  try { body = await req.json() } catch {
    return new Response(JSON.stringify({ error: 'Body JSON inválido' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const { instance_id } = body
  if (!instance_id) {
    return new Response(JSON.stringify({ error: 'instance_id é obrigatório' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // ── IDOR guard: instância pertence à org ──────────────────────────────────
  const { data: inst } = await supabase
    .from('whatsapp_instances')
    .select('instance_name, evolution_url, evolution_key, status')
    .eq('id', instance_id)
    .eq('org_id', profile.org_id)
    .single()
  if (!inst) {
    return new Response(JSON.stringify({ error: 'Instância não encontrada' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  if (inst.status !== 'connected') {
    return new Response(JSON.stringify({ error: 'Instância não está conectada' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // ── Chamada à Evolution API ───────────────────────────────────────────────
  // Usa || (não ??) para que string vazia também caia no fallback global
  const evoUrl = validateEvoUrl(inst.evolution_url || EVO_URL)
  const evoKey = inst.evolution_key || EVO_KEY
  const instanceName = inst.instance_name

  let evoResult: EvoGroupItem[] = []
  let syncAvailable = true
  let debugError = ''

  try {
    // getParticipants=true: precisamos da lista de participantes para extrair
    // os admins do grupo (usados no detalhe do grupo). Custo aceito — é uma
    // única chamada, com o mesmo timeout e degradação graciosa já existentes.
    const endpoint = `${evoUrl}/group/fetchAllGroups/${instanceName}?getParticipants=true`
    console.log(`[fetch-whatsapp-groups] GET ${endpoint} org=${profile.org_id} instance=${instanceName}`)

    const evoRes = await fetch(endpoint, {
      method: 'GET',
      headers: { apikey: evoKey },
      signal: AbortSignal.timeout(30_000),
    })

    const rawText = await evoRes.text()
    console.log(`[fetch-whatsapp-groups] status=${evoRes.status} body=${rawText.slice(0, 500)}`)

    if (!evoRes.ok) {
      debugError = `HTTP ${evoRes.status}: ${rawText.slice(0, 200)}`
      syncAvailable = false
    } else {
      try {
        const raw = JSON.parse(rawText)
        evoResult = Array.isArray(raw) ? raw : []
        if (!Array.isArray(raw)) {
          console.warn('[fetch-whatsapp-groups] Resposta não é array:', rawText.slice(0, 200))
          syncAvailable = false
        }
      } catch {
        console.warn('[fetch-whatsapp-groups] JSON inválido:', rawText.slice(0, 200))
        syncAvailable = false
      }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.warn('[fetch-whatsapp-groups] Exceção ao chamar Evolution API:', msg)
    debugError = msg
    syncAvailable = false
  }

  // Graceful degradation: endpoint não disponível nesta versão da Evolution API
  if (!syncAvailable) {
    console.error('[fetch-whatsapp-groups] Erro interno:', debugError)
    return new Response(
      JSON.stringify({ synced: 0, error: 'sync_unavailable' }),
      { headers: { ...CORS, 'Content-Type': 'application/json' } },
    )
  }

  // ── Extração defensiva + persistência ─────────────────────────────────────
  const now = new Date().toISOString()
  const rows = evoResult
    .map(item => extractGroup(item, profile.org_id, instance_id, now))
    .filter((row): row is WhatsappGroupUpsertRow => row !== null)

  if (rows.length === 0) {
    console.log(`[fetch-whatsapp-groups] org=${profile.org_id} instance=${instanceName} nenhum grupo válido recebido (total_bruto=${evoResult.length})`)
    return new Response(
      JSON.stringify({ synced: 0 }),
      { headers: { ...CORS, 'Content-Type': 'application/json' } },
    )
  }

  // NÃO inclui `is_favorite` no payload: é um campo do usuário, não da
  // sincronização. Como a coluna fica de fora do payload, o upsert do
  // Supabase (INSERT ... ON CONFLICT DO UPDATE) monta a lista de colunas do
  // SET a partir das chaves do objeto — `is_favorite` nunca entra no SET,
  // então um UPDATE preserva o valor atual; num INSERT novo ela recebe o
  // DEFAULT false da coluna. (Alternativa descartada: buscar as linhas
  // existentes antes para reidratar `is_favorite` manualmente — mais uma
  // ida ao banco sem necessidade, já que o comportamento padrão do
  // ON CONFLICT já preserva colunas fora do SET.)
  const { data: upserted, error: upsertErr } = await supabase
    .from('whatsapp_groups')
    .upsert(rows, { onConflict: 'instance_id,group_jid' })
    .select('id')

  if (upsertErr) {
    console.error('[fetch-whatsapp-groups] Erro ao persistir grupos:', upsertErr.message)
    return new Response(JSON.stringify({ error: 'Erro ao salvar grupos' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const syncedCount = upserted?.length ?? rows.length

  // Remove grupos que deixaram de existir (bot removido, grupo excluído) — antes
  // o upsert só inseria/atualizava, nunca detectava ausência: um grupo removido
  // continuava selecionável em campanhas novas até falhar no envio. fetchAllGroups
  // retorna o catálogo completo da instância numa chamada só (sem paginação), então
  // qualquer group_jid existente no banco que não veio nesta resposta realmente
  // não existe mais para esta instância. campaign_recipients guarda group_jid/
  // group_name direto (sem FK pra whatsapp_groups — migration 270), então excluir
  // aqui não afeta histórico de campanhas já disparadas.
  const freshJids = new Set(rows.map(r => r.group_jid))
  const { data: existingGroups } = await supabase
    .from('whatsapp_groups')
    .select('group_jid')
    .eq('instance_id', instance_id)
  const staleJids = (existingGroups ?? [])
    .map(g => g.group_jid as string)
    .filter(jid => !freshJids.has(jid))
  if (staleJids.length > 0) {
    const { error: pruneErr } = await supabase
      .from('whatsapp_groups')
      .delete()
      .eq('instance_id', instance_id)
      .in('group_jid', staleJids)
    if (pruneErr) console.warn('[fetch-whatsapp-groups] falha ao remover grupos obsoletos:', pruneErr.message)
    else console.log(`[fetch-whatsapp-groups] org=${profile.org_id} instance=${instanceName} removidos ${staleJids.length} grupo(s) obsoleto(s)`)
  }

  console.log(`[fetch-whatsapp-groups] org=${profile.org_id} instance=${instanceName} synced=${syncedCount}`)

  return new Response(
    JSON.stringify({ synced: syncedCount, removed: staleJids.length }),
    { headers: { ...CORS, 'Content-Type': 'application/json' } },
  )
})
