import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  let body: { slug?: string; fields?: Record<string, string> }
  try {
    body = await req.json()
  } catch {
    return json({ error: 'JSON inválido' }, 400)
  }

  const { slug, fields } = body
  if (!slug || !fields) return json({ error: 'slug e fields são obrigatórios' }, 400)

  const name = fields.name?.trim()
  if (!name) return json({ error: 'Nome é obrigatório' }, 400)

  const sb = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // Buscar o formulário pelo slug
  const { data: form, error: formErr } = await sb
    .from('capture_forms')
    .select('id, org_id, active, confirmation_message, redirect_url')
    .eq('slug', slug)
    .single()

  if (formErr || !form) return json({ error: 'Formulário não encontrado' }, 404)
  if (!form.active) return json({ error: 'Formulário inativo' }, 403)

  const email = fields.email?.trim() || null
  const phone = fields.phone?.trim() || null
  const message = fields.message?.trim() || null

  // Dedup: mesma origem + email/phone na mesma org
  const sourceId = `form_${form.id}_${email ?? phone ?? name}`

  const { data: existing } = await sb
    .from('leads')
    .select('id')
    .eq('org_id', form.org_id)
    .eq('source_id', sourceId)
    .maybeSingle()

  if (!existing) {
    const custom_fields: Record<string, string> = {}
    if (message) custom_fields['mensagem_formulario'] = message

    const { error: leadErr } = await sb.from('leads').insert({
      org_id: form.org_id,
      name,
      email,
      phone,
      source: 'form',
      source_id: sourceId,
      tags: [],
      status: 'novo',
      custom_fields,
    })

    if (leadErr) {
      console.error('Erro ao criar lead:', leadErr.message)
    }
  }

  // Incrementar contador de envios
  await sb.rpc('increment_form_submit', { p_form_id: form.id })

  return json({
    ok: true,
    confirmation_message: form.confirmation_message,
    redirect_url: form.redirect_url ?? null,
  })
})
