// Edge Function: auth-forgot
// Rate limit de reset de senha:
//   - Por email: 3 resets em 15 min (evita flood de emails na vítima)
//   - Por IP: 10 resets em 1 hora (evita varredura de emails)
// Retorna sempre sucesso — não revela se o email existe ou foi bloqueado
// (prevenção de enumeração de usuários + anti-timing attack).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const clientIp =
    req.headers.get('cf-connecting-ip') ??
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown'

  let email: string, redirectTo: string

  try {
    const body  = await req.json()
    email       = (body.email      ?? '').toLowerCase().trim()
    redirectTo  = body.redirectTo  ?? ''
  } catch {
    return json({ error: 'Requisição inválida' }, 400)
  }

  if (!email) return json({ error: 'E-mail obrigatório' }, 400)

  const sbService = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // ── Rate limits: email + IP em paralelo ───────────────────────────────────
  const [emailRateRes, ipRateRes] = await Promise.all([
    sbService.rpc('check_rate_limit', {
      p_key: `forgot:email:${email}`,
      p_max: 3,
      p_window_seconds: 900,      // 3 por 15 minutos por email
    }),
    sbService.rpc('check_rate_limit', {
      p_key: `forgot:ip:${clientIp}`,
      p_max: 10,
      p_window_seconds: 3600,     // 10 por hora por IP
    }),
  ])

  // Se limite atingido, retorna sucesso silencioso (não revela que está bloqueado)
  if (!emailRateRes.data || !ipRateRes.data) {
    return json({ ok: true })
  }

  // ── Chamar Supabase Auth recover ───────────────────────────────────────────
  await fetch(`${Deno.env.get('SUPABASE_URL')}/auth/v1/recover`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'apikey': Deno.env.get('SUPABASE_ANON_KEY')!,
    },
    body: JSON.stringify({ email, redirect_to: redirectTo }),
  })

  // Sempre retorna sucesso — não revela se o email existe na plataforma
  return json({ ok: true })
})
