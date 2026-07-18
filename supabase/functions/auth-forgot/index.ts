// Edge Function: auth-forgot
// Rate limit de reset de senha:
//   - Por email: 3 resets em 15 min
//   - Por IP: 10 resets em 1 hora
// X-App-Key: rejeita calls diretas ao Supabase que bypassam o Cloudflare.
// Retorna sempre sucesso — não revela se email existe ou está bloqueado.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const ALLOWED_ORIGINS = ['https://dizpara.com', 'https://www.dizpara.com', 'http://localhost:5173']
const APP_SECRET = Deno.env.get('APP_AUTH_SECRET') ?? ''

function corsHeaders(origin: string | null) {
  const allowed = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-app-key',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  }
}

function json(body: unknown, status = 200, origin?: string | null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin ?? null), 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('origin')
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders(origin) })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405, origin)

  // Validar segredo compartilhado — bloqueia chamadas diretas ao Supabase
  const appKey = req.headers.get('x-app-key') ?? ''
  if (!APP_SECRET || appKey !== APP_SECRET) {
    // Retorna sucesso silencioso para não revelar que o endpoint existe
    return json({ ok: true }, 200, origin)
  }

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
    return json({ error: 'Requisição inválida' }, 400, origin)
  }

  const ALLOWED_REDIRECT_ORIGINS = [
    'https://dizpara.com',
    'https://www.dizpara.com',
    'http://localhost:5173',
    'http://localhost:3000',
  ]

  if (redirectTo) {
    try {
      const url = new URL(redirectTo)
      if (!ALLOWED_REDIRECT_ORIGINS.includes(url.origin)) {
        redirectTo = '' // ignora redirect não autorizado
      }
    } catch {
      redirectTo = ''
    }
  }

  if (!email) return json({ error: 'E-mail obrigatório' }, 400, origin)

  const sbService = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // ── Rate limits: email + IP em paralelo ───────────────────────────────────
  const [emailRateRes, ipRateRes] = await Promise.all([
    sbService.rpc('check_rate_limit', {
      p_key: `forgot:email:${email}`,
      p_max: 3,
      p_window_seconds: 900,
    }),
    sbService.rpc('check_rate_limit', {
      p_key: `forgot:ip:${clientIp}`,
      p_max: 10,
      p_window_seconds: 3600,
    }),
  ])

  // Retorno silencioso se bloqueado — não revela que está rate limited
  if (!emailRateRes.data || !ipRateRes.data) {
    return json({ ok: true }, 200, origin)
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
  return json({ ok: true }, 200, origin)
})
