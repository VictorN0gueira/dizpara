import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
}

const MAX_SLUG_LENGTH = 80
const VALID_EVENT_TYPES = new Set(['view', 'step'])

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

function isValidSlug(slug: string): boolean {
  return /^[a-z0-9-]{1,80}$/.test(slug)
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return json({ error: 'JSON inválido' }, 400)
  }
  if (!body || typeof body !== 'object') return json({ error: 'Payload inválido' }, 400)

  const { slug, event_type, step_index, session_id } = body as Record<string, unknown>

  if (typeof slug !== 'string' || !slug || !isValidSlug(slug) || slug.length > MAX_SLUG_LENGTH) {
    return json({ error: 'slug inválido' }, 400)
  }
  if (typeof event_type !== 'string' || !VALID_EVENT_TYPES.has(event_type)) {
    return json({ error: 'event_type inválido' }, 400)
  }
  const stepIndex = typeof step_index === 'number' && Number.isInteger(step_index) && step_index >= 0 && step_index <= 200 ? step_index : null
  const sessionId = typeof session_id === 'string' ? session_id.slice(0, 100) : null

  const sb = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // Rate limit por IP — mesma camada usada em submit-capture-form, evita flood
  // de eventos de tracking inflando o funil ou sobrecarregando a tabela.
  const clientIp = req.headers.get('cf-connecting-ip')
    ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? 'unknown'
  const { data: rateOk } = await sb.rpc('check_rate_limit', {
    p_key: `form-event:ip:${clientIp}`, p_max: 60, p_window_seconds: 60,
  })
  if (rateOk !== true) return json({ error: 'Muitas solicitações' }, 429)

  const { data: form, error: formErr } = await sb
    .from('capture_forms')
    .select('id, org_id, active')
    .eq('slug', slug)
    .single()

  if (formErr || !form || !form.active) return json({ ok: true }) // silencioso — não vaza existência do form

  // Dedup de 'view' por session_id: evita inflar visitas em re-render/StrictMode
  // ou double-fire do efeito de mount. Janela de 5 min é suficiente para cobrir
  // qualquer remount client-side sem esconder uma nova visita real depois.
  if (event_type === 'view' && sessionId) {
    const { data: recentView } = await sb
      .from('form_events')
      .select('id')
      .eq('form_id', form.id)
      .eq('event_type', 'view')
      .eq('session_id', sessionId)
      .gte('created_at', new Date(Date.now() - 5 * 60 * 1000).toISOString())
      .maybeSingle()
    if (recentView) return json({ ok: true })
  }

  await sb.from('form_events').insert({
    form_id: form.id,
    org_id: form.org_id,
    event_type,
    step_index: stepIndex,
    session_id: sessionId,
  })

  return json({ ok: true })
})
