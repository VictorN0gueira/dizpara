import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const EVO_URL = (Deno.env.get('EVOLUTION_API_URL') ?? 'https://evo.vnone.com.br').replace(/\/$/, '')
const EVO_KEY = Deno.env.get('EVOLUTION_API_KEY') ?? ''

// Normaliza telefone para formato 55XXXXXXXXXXX (mesmo algoritmo do send-whatsapp)
function normalizePhone(raw: string): string | null {
  let phone = raw.replace(/\D/g, '')
  if (!phone.startsWith('55')) phone = `55${phone}`
  if (!/^\d{12,13}$/.test(phone)) return null
  return phone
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
  let body: { instance_id?: string; lead_ids?: string[] }
  try { body = await req.json() } catch {
    return new Response(JSON.stringify({ error: 'Body JSON inválido' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const { instance_id, lead_ids } = body
  if (!instance_id || !Array.isArray(lead_ids) || lead_ids.length === 0) {
    return new Response(JSON.stringify({ error: 'instance_id e lead_ids[] são obrigatórios' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  if (lead_ids.length > 100) {
    return new Response(JSON.stringify({ error: 'Máximo 100 leads por chamada' }), {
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

  // ── IDOR guard: leads pertencem à org ─────────────────────────────────────
  const { data: leads, error: leadsErr } = await supabase
    .from('leads')
    .select('id, phone')
    .in('id', lead_ids)
    .eq('org_id', profile.org_id)
  if (leadsErr) {
    return new Response(JSON.stringify({ error: 'Erro ao buscar leads' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  if (!leads || leads.length === 0) {
    return new Response(JSON.stringify({ checked: 0, valid: 0, invalid: 0 }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // ── Normalização de telefones ─────────────────────────────────────────────
  const normalizedLeads = leads
    .map(l => ({ id: l.id, phone: normalizePhone(l.phone ?? '') }))
    .filter(l => l.phone !== null) as { id: string; phone: string }[]

  if (normalizedLeads.length === 0) {
    return new Response(JSON.stringify({ checked: 0, valid: 0, invalid: 0 }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // ── Chamada à Evolution API ───────────────────────────────────────────────
  const evoUrl  = (inst.evolution_url ?? EVO_URL).replace(/\/$/, '')
  const evoKey  = inst.evolution_key  ?? EVO_KEY
  const numbers = normalizedLeads.map(l => l.phone)
  const instanceName = inst.instance_name

  let evoResult: { exists?: boolean; numberExists?: boolean }[] = []
  let validationAvailable = true

  try {
    const evoRes = await fetch(
      `${evoUrl}/chat/whatsappNumbers/${encodeURIComponent(instanceName)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: evoKey },
        body: JSON.stringify({ numbers }),
        signal: AbortSignal.timeout(30_000),
      },
    )
    if (!evoRes.ok) {
      console.warn(`[validate-whatsapp-numbers] Evolution API retornou ${evoRes.status} — validação indisponível`)
      validationAvailable = false
    } else {
      const raw = await evoRes.json()
      evoResult = Array.isArray(raw) ? raw : []
    }
  } catch (e) {
    console.warn('[validate-whatsapp-numbers] Erro ao chamar Evolution API:', e)
    validationAvailable = false
  }

  // Graceful degradation: endpoint não disponível nesta versão da Evolution API
  if (!validationAvailable) {
    return new Response(
      JSON.stringify({ checked: 0, valid: 0, invalid: 0, error: 'validation_unavailable' }),
      { headers: { ...CORS, 'Content-Type': 'application/json' } },
    )
  }

  // ── Atualizar leads ───────────────────────────────────────────────────────
  const now = new Date().toISOString()
  let validCount = 0, invalidCount = 0

  for (let i = 0; i < normalizedLeads.length; i++) {
    const lead    = normalizedLeads[i]
    const evoData = evoResult[i]
    const isValid = evoData?.exists === true || evoData?.numberExists === true

    if (isValid) validCount++; else invalidCount++

    await supabase
      .from('leads')
      .update({ whatsapp_valid: isValid, whatsapp_validated_at: now })
      .eq('id', lead.id)
      .eq('org_id', profile.org_id)
  }

  console.log(
    `[validate-whatsapp-numbers] org=${profile.org_id} instance=${instanceName} ` +
    `checked=${normalizedLeads.length} valid=${validCount} invalid=${invalidCount}`,
  )

  return new Response(
    JSON.stringify({
      checked: normalizedLeads.length,
      valid:   validCount,
      invalid: invalidCount,
    }),
    { headers: { ...CORS, 'Content-Type': 'application/json' } },
  )
})
