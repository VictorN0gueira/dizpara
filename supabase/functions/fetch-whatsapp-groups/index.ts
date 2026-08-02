import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { EVO_URL, EVO_KEY, validateEvoUrl, syncWhatsappGroupsForInstance } from '../_shared/whatsapp-groups-sync.ts'
import { hasPermission } from '../_shared/permissions.ts'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  // Fase 20.3: sem try/catch global — validateEvoUrl() abaixo lança
  // exceção síncrona (URL de Evolution não autorizada) sem nenhum catch,
  // derrubando o handler com um 500 cru em vez de uma resposta JSON
  // controlada, e arriscando expor o hostname interno da Evolution.
  try {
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
    .select('org_id, role, permissions')
    .eq('id', user.id)
    .single()
  if (!profile?.org_id) {
    return new Response(JSON.stringify({ error: 'Perfil não encontrado' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  if (!['owner', 'admin'].includes(profile.role) || !hasPermission(profile, 'can_access_connections')) {
    return new Response(JSON.stringify({ error: 'Você não tem permissão para sincronizar grupos' }), {
      status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const subGuard = await requireActiveSubscription(supabase, profile.org_id)
  if (subGuard) return subGuard

  // Rate limit: getParticipants=true é o endpoint mais caro da Evolution —
  // no máximo 1 sincronização manual por org a cada 20s (achado 15.3).
  const { data: rateOk } = await supabase.rpc('check_rate_limit', {
    p_key: `fetch_whatsapp_groups:${profile.org_id}`,
    p_max: 1,
    p_window_seconds: 20,
  })
  if (rateOk === false) {
    return new Response(JSON.stringify({ error: 'Aguarde alguns segundos antes de sincronizar novamente.' }), {
      status: 429, headers: { ...CORS, 'Content-Type': 'application/json' },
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

  // ── Sincronização (lógica compartilhada com o cron diário) ─────────────────
  // Usa || (não ??) para que string vazia também caia no fallback global
  const evoUrl = validateEvoUrl(inst.evolution_url || EVO_URL)
  const evoKey = inst.evolution_key || EVO_KEY
  const instanceName = inst.instance_name

  const result = await syncWhatsappGroupsForInstance(supabase, {
    orgId: profile.org_id,
    instanceId: instance_id,
    instanceName,
    evoUrl,
    evoKey,
  })

  if (result.error === 'persist_failed') {
    return new Response(JSON.stringify({ error: 'Erro ao salvar grupos' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  return new Response(
    JSON.stringify(result),
    { headers: { ...CORS, 'Content-Type': 'application/json' } },
  )
  } catch (err) {
    console.error('[fetch-whatsapp-groups] erro inesperado:', err instanceof Error ? err.message : String(err))
    return new Response(JSON.stringify({ error: 'Erro ao sincronizar grupos' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})
