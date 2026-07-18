// Edge Function: auth-signup
// Rate limit de cadastro por IP: 5 contas por hora por IP.
// X-App-Key: rejeita calls diretas ao Supabase que bypassam o Cloudflare.
// Impede criação em massa de contas por bots.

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
    return json({ error: 'Unauthorized' }, 401, origin)
  }

  const clientIp =
    req.headers.get('cf-connecting-ip') ??
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown'

  let email: string, password: string, name: string, company: string

  try {
    const body = await req.json()
    email    = (body.email    ?? '').toLowerCase().trim()
    password = body.password  ?? ''
    name     = (body.name     ?? '').trim()
    company  = (body.company  ?? '').trim()
  } catch {
    return json({ error: 'Requisição inválida' }, 400, origin)
  }

  if (!email || !password || !name) return json({ error: 'Campos obrigatórios ausentes' }, 400, origin)

  // Validação de senha no SERVIDOR (não confiar apenas no zod do frontend, que é
  // burlável chamando o endpoint direto). 72 = limite do bcrypt usado pelo Supabase.
  if (password.length < 8) return json({ error: 'A senha deve ter ao menos 8 caracteres.' }, 400, origin)
  if (password.length > 72) return json({ error: 'A senha é muito longa (máximo 72 caracteres).' }, 400, origin)

  // Validação básica de e-mail (formato + bloqueia CRLF/header injection)
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return json({ error: 'E-mail inválido.' }, 400, origin)
  }

  const sbService = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // ── Rate limit: 5 cadastros por IP por hora ────────────────────────────────
  const { data: rateOk } = await sbService.rpc('check_rate_limit', {
    p_key: `signup:ip:${clientIp}`,
    p_max: 5,
    p_window_seconds: 3600,
  })

  if (!rateOk) {
    return json(
      { error: 'Muitas tentativas de cadastro. Tente novamente mais tarde.' },
      429,
      origin,
    )
  }

  // ── Chamar Supabase Auth signup ────────────────────────────────────────────
  const authRes = await fetch(`${Deno.env.get('SUPABASE_URL')}/auth/v1/signup`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'apikey': Deno.env.get('SUPABASE_ANON_KEY')!,
    },
    body: JSON.stringify({ email, password, data: { name, company_name: company } }),
  })

  const authData = await authRes.json()

  if (!authRes.ok) {
    // Anti-enumeração: resposta IDÊNTICA (mesma mensagem e mesmo status 400) quer o
    // e-mail já exista ou os dados sejam inválidos. Antes, a mensagem específica
    // "este e-mail já possui conta" + o status distinto permitiam a um atacante
    // enumerar quais e-mails têm conta no DizPara. A mensagem orienta o usuário a
    // logar/recuperar sem CONFIRMAR a existência da conta.
    return json(
      { error: 'Não foi possível concluir o cadastro. Se você já tem uma conta, faça login ou redefina sua senha.' },
      400,
      origin,
    )
  }

  return json({
    access_token:  authData.access_token  ?? null,
    refresh_token: authData.refresh_token ?? null,
    token_type:    authData.token_type    ?? 'bearer',
    expires_in:    authData.expires_in    ?? null,
    expires_at:    authData.expires_at    ?? null,
    user:          authData.user          ?? null,
  }, 200, origin)
})
