// Edge Function: fetch-whatsapp-group-invite
//
// Busca (sob demanda, lazy) o link de convite de um grupo de WhatsApp já
// sincronizado em `whatsapp_groups`, via Evolution API, e cacheia o
// resultado (`invite_code`/`invite_fetched_at`) na própria linha.
//
// NÃO faz parte da sincronização em massa (fetch-whatsapp-groups) de
// propósito: buscar o link de convite exige uma chamada HTTP por grupo —
// fazer isso pra todos os grupos de uma vez tornaria a sincronização lenta
// sem necessidade, já que o link só é útil quando o usuário abre o detalhe
// de um grupo específico.
//
// Chamada autenticada pelo app (verify_jwt=true), não é webhook.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { hasPermission } from '../_shared/permissions.ts'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'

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

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // ── Auth ──────────────────────────────────────────────────────────────────
  const authHeader = req.headers.get('Authorization')
  if (!authHeader) return json({ error: 'Não autenticado' }, 401)

  const token = authHeader.replace('Bearer ', '')
  const { data: { user }, error: authErr } = await supabase.auth.getUser(token)
  if (authErr || !user) return json({ error: 'Token inválido' }, 401)

  const { data: profile } = await supabase
    .from('profiles')
    .select('org_id, role, permissions')
    .eq('id', user.id)
    .single()
  if (!profile?.org_id) return json({ error: 'Perfil não encontrado' }, 404)
  if (!['owner', 'admin'].includes(profile.role) || !hasPermission(profile, 'can_access_connections')) {
    return json({ error: 'Você não tem permissão para buscar links de convite' }, 403)
  }

  const subGuard = await requireActiveSubscription(supabase, profile.org_id)
  if (subGuard) return subGuard

  // Rate limit: 1 chamada de inviteCode por grupo/org a cada 10s (achado 15.3).
  const { data: rateOk } = await supabase.rpc('check_rate_limit', {
    p_key: `fetch_whatsapp_group_invite:${profile.org_id}`,
    p_max: 5,
    p_window_seconds: 10,
  })
  if (rateOk === false) return json({ error: 'Aguarde alguns segundos antes de tentar novamente.' }, 429)

  // ── Parse body ────────────────────────────────────────────────────────────
  let body: { group_id?: string }
  try { body = await req.json() } catch {
    return json({ error: 'Body JSON inválido' }, 400)
  }

  const { group_id } = body
  if (!group_id) return json({ error: 'group_id é obrigatório' }, 400)

  // ── IDOR guard: grupo pertence à org, carrega a instância dele ────────────
  const { data: group } = await supabase
    .from('whatsapp_groups')
    .select('id, group_jid, instance_id, whatsapp_instances(instance_name, evolution_url, evolution_key, status)')
    .eq('id', group_id)
    .eq('org_id', profile.org_id)
    .single()

  if (!group) return json({ error: 'Grupo não encontrado' }, 404)

  const inst = group.whatsapp_instances as unknown as {
    instance_name: string; evolution_url: string | null; evolution_key: string | null; status: string
  } | null
  if (!inst) return json({ error: 'Instância não encontrada' }, 404)
  if (inst.status !== 'connected') return json({ error: 'Instância não está conectada' }, 400)

  // ── Chamada à Evolution API ───────────────────────────────────────────────
  const evoUrl = validateEvoUrl(inst.evolution_url || EVO_URL)
  const evoKey = inst.evolution_key || EVO_KEY
  const instanceName = inst.instance_name

  let inviteCode: string | null = null
  let available = true

  try {
    // Fase 5 da mega-auditoria (MÉDIO): instanceName sem encodeURIComponent —
    // mesmo padrão de path traversal já corrigido nos arquivos irmãos.
    const endpoint = `${evoUrl}/group/inviteCode/${encodeURIComponent(instanceName)}?groupJid=${encodeURIComponent(group.group_jid)}`
    console.log(`[fetch-whatsapp-group-invite] GET ${endpoint} org=${profile.org_id} group=${group.group_jid}`)

    const evoRes = await fetch(endpoint, {
      method: 'GET',
      headers: { apikey: evoKey },
      signal: AbortSignal.timeout(30_000),
    })

    const rawText = await evoRes.text()

    if (!evoRes.ok) {
      console.warn(`[fetch-whatsapp-group-invite] HTTP ${evoRes.status}: ${rawText.slice(0, 200)}`)
      available = false
    } else {
      try {
        const raw = JSON.parse(rawText)
        // Formato varia entre versões da Evolution: inviteCode | invite_code | code
        inviteCode = raw?.inviteCode ?? raw?.invite_code ?? raw?.code ?? null
        if (!inviteCode) available = false
      } catch {
        console.warn('[fetch-whatsapp-group-invite] JSON inválido:', rawText.slice(0, 200))
        available = false
      }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.warn('[fetch-whatsapp-group-invite] Exceção ao chamar Evolution API:', msg)
    available = false
  }

  // Degradação graciosa: chip pode não ser admin do grupo, ou a versão da
  // Evolution não suportar o endpoint — não é um erro do nosso sistema.
  if (!available || !inviteCode) {
    return json({ error: 'invite_unavailable' })
  }

  const now = new Date().toISOString()
  const inviteUrl = `https://chat.whatsapp.com/${inviteCode}`

  const { error: updateErr } = await supabase
    .from('whatsapp_groups')
    .update({ invite_code: inviteCode, invite_fetched_at: now })
    .eq('id', group_id)

  if (updateErr) {
    // Não impede retornar o link ao usuário — só o cache falhou.
    console.error('[fetch-whatsapp-group-invite] Erro ao cachear invite_code:', updateErr.message)
  }

  return json({ invite_url: inviteUrl })
})
