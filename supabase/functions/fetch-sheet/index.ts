import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
}

const SUPABASE_URL  = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
const SUPABASE_ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? ''

function sheetToCsvUrl(input: string): string | null {
  // Aceita qualquer URL do Google Sheets e converte para export CSV
  const match = input.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/)
  if (!match) return null
  const id = match[1]
  const gidMatch = input.match(/[#&?]gid=(\d+)/)
  const gid = gidMatch ? gidMatch[1] : '0'
  return `https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${gid}`
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: CORS })

  // Requer JWT de usuário — impede que qualquer origem não autenticada use esta
  // função como proxy para buscar URLs externas (SSRF via Google Sheets).
  const authHeader = req.headers.get('Authorization') ?? ''
  if (!authHeader.startsWith('Bearer ')) {
    return new Response(JSON.stringify({ error: 'Não autenticado' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  const jwt = authHeader.replace(/^Bearer\s+/i, '')
  const userClient = createClient(SUPABASE_URL, SUPABASE_ANON, {
    global: { headers: { Authorization: authHeader } },
  })
  const { data: { user }, error: authErr } = await userClient.auth.getUser(jwt)
  if (authErr || !user) {
    return new Response(JSON.stringify({ error: 'Sessão inválida' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const { data: profile } = await userClient
    .from('profiles')
    .select('org_id')
    .eq('id', user.id)
    .single()
  if (!profile?.org_id) {
    return new Response(JSON.stringify({ error: 'Sessão inválida' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Pagamento em dia (2026-10-04): a importação de planilha busca URL externa pelo servidor. Usa o
  // cliente do próprio usuário: a RPC check_subscription_active só aceita a PRÓPRIA org nesse caso.
  const subGuard = await requireActiveSubscription(userClient, profile.org_id)
  if (subGuard) return subGuard

  // Rate limit: máximo 10 importações de planilha por org por minuto — evita
  // esgotar o runtime da function e reduz o risco do Google bloquear o IP
  // compartilhado do servidor (afetaria todas as orgs de uma vez).
  // check_rate_limit é security definer; requer service_role para executar.
  const sbService = createClient(
    SUPABASE_URL,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )
  const { data: rateOk } = await sbService.rpc('check_rate_limit', {
    p_key: `fetch_sheet:${profile.org_id}`,
    p_max: 10,
    p_window_seconds: 60,
  })
  if (rateOk === false) {
    return new Response(JSON.stringify({ error: 'Limite de 10 importações de planilha por minuto atingido.' }), {
      status: 429, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  let body: { url?: string }
  try { body = await req.json() } catch { return new Response(JSON.stringify({ error: 'JSON inválido' }), { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } }) }

  const { url } = body
  if (!url) return new Response(JSON.stringify({ error: 'url é obrigatório' }), { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } })

  // Valida que é realmente um Google Sheets (usando URL parser — evita bypass com subdomínio)
  try {
    const parsed = new URL(url)
    if (parsed.hostname !== 'docs.google.com' || !parsed.pathname.includes('/spreadsheets/')) {
      return new Response(JSON.stringify({ error: 'Apenas Google Sheets é aceito' }), { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } })
    }
  } catch {
    return new Response(JSON.stringify({ error: 'URL inválida' }), { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } })
  }

  const csvUrl = sheetToCsvUrl(url)
  if (!csvUrl) {
    return new Response(JSON.stringify({ error: 'URL de Google Sheets inválida. Use o link de compartilhamento da planilha (deve conter /spreadsheets/d/).' }), { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } })
  }
  try {
    // redirect: 'manual' previne SSRF via open redirect — só seguimos redirect
    // se o destino for docs.google.com
    let res = await fetch(csvUrl, { redirect: 'manual', signal: AbortSignal.timeout(30_000) })

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location') ?? ''
      try {
        const redirectUrl = new URL(location)
        if (redirectUrl.hostname !== 'docs.google.com') {
          return new Response(
            JSON.stringify({ error: 'Redirect não autorizado' }),
            { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } },
          )
        }
        // Re-faz a request para a URL redirecionada (ainda docs.google.com)
        res = await fetch(redirectUrl.toString(), { redirect: 'manual', signal: AbortSignal.timeout(30_000) })
      } catch {
        return new Response(
          JSON.stringify({ error: 'URL de redirect inválida' }),
          { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } },
        )
      }
    }

    if (res.ok) {
      const text = await res.text()
      if (text.length > 10_000_000) {
        return new Response(JSON.stringify({ error: 'Planilha muito grande (máx 10MB)' }), { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ csv: text }), { status: 200, headers: { ...CORS, 'Content-Type': 'application/json' } })
    }

    return new Response(
      JSON.stringify({ error: `Google retornou ${res.status}. Verifique se a planilha está compartilhada publicamente.` }),
      { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } },
    )
  } catch (_e) {
    return new Response(
      JSON.stringify({ error: 'Não foi possível buscar a planilha. Verifique o link e as permissões.' }),
      { status: 500, headers: { ...CORS, 'Content-Type': 'application/json' } },
    )
  }
})
