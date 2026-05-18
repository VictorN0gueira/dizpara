import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const EVO_URL = (Deno.env.get('EVOLUTION_API_URL') ?? 'https://evo.vnone.com.br').replace(/\/$/, '')
const EVO_KEY = Deno.env.get('EVOLUTION_API_KEY') ?? ''

const WHATSAPP_LIMITS: Record<string, number> = {
  inicial: 0,
  pro: 1,
  business: 3,
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // Verify JWT and get user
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

  // Get org + plan
  const { data: profile } = await supabase.from('profiles').select('org_id').eq('id', user.id).single()
  if (!profile) {
    return new Response(JSON.stringify({ error: 'Perfil não encontrado' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const { data: org } = await supabase.from('organizations').select('id, plan').eq('id', profile.org_id).single()
  if (!org) {
    return new Response(JSON.stringify({ error: 'Organização não encontrada' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const limit = WHATSAPP_LIMITS[org.plan] ?? 0
  const body = await req.json()
  const { instance_name, instance_id } = body

  let dbInstanceId = instance_id as string | undefined

  if (!dbInstanceId) {
    // New instance — validate name and limits
    if (!instance_name) {
      return new Response(JSON.stringify({ error: 'instance_name obrigatório' }), {
        status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    if (limit === 0) {
      return new Response(JSON.stringify({ error: 'Seu plano não permite instâncias WhatsApp. Faça upgrade.' }), {
        status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    const { count } = await supabase
      .from('whatsapp_instances')
      .select('*', { count: 'exact', head: true })
      .eq('org_id', org.id)

    if ((count ?? 0) >= limit) {
      return new Response(JSON.stringify({
        error: `Limite de ${limit} instância(s) atingido para o plano ${org.plan}. Remova uma existente ou faça upgrade.`,
      }), { status: 403, headers: { ...CORS, 'Content-Type': 'application/json' } })
    }

    // Create DB record
    const { data: newInst, error: insertErr } = await supabase
      .from('whatsapp_instances')
      .insert({
        org_id: org.id,
        instance_name,
        status: 'disconnected',
        evolution_url: EVO_URL,
        evolution_key: '',
      })
      .select()
      .single()

    if (insertErr) {
      return new Response(JSON.stringify({ error: insertErr.message }), {
        status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    dbInstanceId = (newInst as { id: string }).id
  }

  // Load instance from DB — scope to caller's org to prevent cross-org access
  const { data: inst } = await supabase.from('whatsapp_instances').select('*')
    .eq('id', dbInstanceId!)
    .eq('org_id', org.id)
    .single()
  if (!inst) {
    return new Response(JSON.stringify({ error: 'Instância não encontrada' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const instanceName = inst.instance_name

  // Create / recreate instance in Evolution API
  try {
    const createRes = await fetch(`${EVO_URL}/instance/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': EVO_KEY },
      body: JSON.stringify({
        instanceName,
        qrcode: true,
        integration: 'WHATSAPP-BAILEYS',
      }),
    })

    // If already exists (409), proceed to connect anyway
    if (!createRes.ok && createRes.status !== 409) {
      const errText = await createRes.text()
      throw new Error(`Evolution API create error: ${errText}`)
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    // If error is "already exists", continue
    if (!msg.includes('already exists') && !msg.includes('409')) {
      await supabase.from('whatsapp_instances').update({ status: 'error' }).eq('id', dbInstanceId!)
      return new Response(JSON.stringify({ error: msg }), {
        status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }
  }

  // Get QR code
  try {
    const connectRes = await fetch(`${EVO_URL}/instance/connect/${instanceName}`, {
      headers: { 'apikey': EVO_KEY },
    })

    if (!connectRes.ok) {
      const errText = await connectRes.text()
      throw new Error(`QR fetch error: ${errText}`)
    }

    const qrJson = await connectRes.json()
    const qrBase64 = qrJson.base64 ?? null
    const qrCode = qrJson.code ?? null

    await supabase.from('whatsapp_instances').update({
      status: 'qr_pending',
      qr_code: qrBase64 ?? qrCode,
    }).eq('id', dbInstanceId!)

    return new Response(JSON.stringify({
      instance_id: dbInstanceId,
      qr_base64: qrBase64,
      qr_code: qrCode,
    }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await supabase.from('whatsapp_instances').update({ status: 'error' }).eq('id', dbInstanceId!)
    return new Response(JSON.stringify({ error: msg }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})
