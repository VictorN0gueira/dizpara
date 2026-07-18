// Edge Function: auth-login
// Substitui o signInWithPassword direto com proteção de brute force:
//   - Lockout por email: 5 falhas em 15 min → bloqueia por 15 min
//   - Rate limit por IP: 15 falhas em 5 min → bloqueia por 5 min
//   - X-App-Key: rejeita calls diretas ao Supabase que bypassam o Cloudflare
// Usa a tabela auth_failed_attempts (migration 169).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const ALLOWED_ORIGINS = ['https://dizpara.com', 'https://www.dizpara.com']
const APP_SECRET = Deno.env.get('APP_AUTH_SECRET') ?? ''

function isAllowedOrigin(origin: string | null): boolean {
  if (!origin) return false
  if (ALLOWED_ORIGINS.includes(origin)) return true
  // Aceita qualquer porta localhost para dev local
  return /^http:\/\/localhost(:\d+)?$/.test(origin)
}

function corsHeaders(origin: string | null) {
  const allowed = isAllowedOrigin(origin) ? origin! : ALLOWED_ORIGINS[0]
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-app-key',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  }
}

function json(body: unknown, status = 200, origin?: string | null, extra?: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin ?? null), 'Content-Type': 'application/json', ...extra },
  })
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('origin')
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders(origin) })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405, origin)

  // Validar segredo compartilhado — bloqueia chamadas diretas ao Supabase
  // que bypassam o Cloudflare (bots que leram a URL do supabase.co diretamente)
  const appKey = req.headers.get('x-app-key') ?? ''
  if (!APP_SECRET || appKey !== APP_SECRET) {
    return json({ error: 'Unauthorized' }, 401, origin)
  }

  const clientIp =
    req.headers.get('cf-connecting-ip') ??
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown'

  let email: string
  let password: string

  try {
    const body = await req.json()
    email = (body.email ?? '').toLowerCase().trim()
    password = body.password ?? ''
  } catch {
    return json({ error: 'Requisição inválida' }, 400)
  }

  if (!email || !password) return json({ error: 'E-mail e senha são obrigatórios' }, 400)

  const sbService = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // ── Verificar lockout ──────────────────────────────────────────────────────
  const { data: allowed, error: lockErr } = await sbService.rpc('check_login_allowed', {
    p_email: email,
    p_ip: clientIp,
  })

  if (lockErr) console.error('[auth-login] check_login_allowed error:', lockErr.message)

  if (!allowed) {
    return json(
      { error: 'Muitas tentativas de login. Aguarde 15 minutos e tente novamente.' },
      429,
      origin,
      { 'Retry-After': '900' },
    )
  }

  // ── Chamar Supabase Auth ───────────────────────────────────────────────────
  const authRes = await fetch(
    `${Deno.env.get('SUPABASE_URL')}/auth/v1/token?grant_type=password`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': Deno.env.get('SUPABASE_ANON_KEY')!,
      },
      body: JSON.stringify({ email, password }),
    },
  )

  const authData = await authRes.json()

  if (!authRes.ok || !authData.access_token) {
    // Registrar falha sem revelar detalhes ao cliente
    await sbService.rpc('record_failed_login', { p_email: email, p_ip: clientIp })
    return json({ error: 'E-mail ou senha incorretos' }, 401, origin)
  }

  // ── Login bem-sucedido — limpar tentativas falhadas ────────────────────────
  await sbService.rpc('clear_failed_logins', { p_email: email })

  return json({
    access_token: authData.access_token,
    refresh_token: authData.refresh_token,
    token_type: authData.token_type ?? 'bearer',
    expires_in: authData.expires_in,
    expires_at: authData.expires_at,
    user: authData.user,
  }, 200, origin)
})
