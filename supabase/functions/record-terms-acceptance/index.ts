// Edge Function: record-terms-acceptance
//
// Fase 2 da auditoria de veracidade/LGPD (2026-07-30): torna o aceite de
// Termos/Privacidade não-forjável. Antes, o frontend gravava direto em
// `profiles` (OrgContext.tsx `acceptTerms`, e o signup em Auth.tsx) — sem IP,
// sem user-agent, e sobrescrevendo o aceite anterior a cada re-aceite.
//
// Esta function existe só porque o client (browser) não tem acesso confiável
// ao próprio IP público — só uma Edge Function vê o IP real via os headers
// que o proxy/CDN injeta (mesmo padrão de `submit-capture-form`). A function
// repassa o JWT do usuário (Authorization) pra RPC `record_terms_acceptance`
// (SECURITY DEFINER, migration 339), que deriva `auth.uid()` normalmente —
// esta function não usa service_role, só agrega o que o client não pode
// declarar por si (IP/user-agent).
//
// Recebe: POST { version: string, context?: 'signup' | 'gate' | 'invite' | 'wa_unrestricted' | 'wa_unrestricted_revoked', instance_id?: string }
// Requer: Authorization: Bearer <jwt do usuário>
//
// `instance_id` é obrigatório (e validado do lado da RPC) quando context é
// 'wa_unrestricted'/'wa_unrestricted_revoked' — Fase 3.5.2 do plano
// Anti-ban v3, aceite do "Modo Livre" por chip. Reusa a mesma RPC/function
// de sempre em vez de criar um mecanismo novo (migration 348 estendeu
// record_terms_acceptance com p_instance_id).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const ALLOWED_ORIGINS = [
  'https://dizpara.com',
  'https://www.dizpara.com',
  'http://localhost:5173',
]

function getCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin') ?? ''
  const allowedOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  }
}

Deno.serve(async (req) => {
  const corsHeaders = getCorsHeaders(req)
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Método não permitido' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Não autorizado' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const body = await req.json().catch(() => ({}))
    const version = typeof body.version === 'string' ? body.version.trim() : ''
    const context = typeof body.context === 'string' ? body.context : 'gate'
    const instanceId = typeof body.instance_id === 'string' && body.instance_id ? body.instance_id : null
    if (!version) {
      return new Response(JSON.stringify({ error: 'version é obrigatório' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    // Mesmo padrão de captura de IP real de submit-capture-form:132-136 — o
    // client nunca teria como declarar isso de forma confiável por si mesmo.
    const clientIp = req.headers.get('cf-connecting-ip')
      ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      ?? null
    const userAgent = req.headers.get('user-agent') ?? null

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const anonKey     = Deno.env.get('SUPABASE_ANON_KEY')!

    // Client escopado como o próprio usuário (repassa o JWT recebido) — a RPC
    // deriva auth.uid() dele normalmente. Sem service_role: esta function não
    // precisa (e não deve) agir em nome de outro usuário.
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    })

    const { error } = await userClient.rpc('record_terms_acceptance', {
      p_version: version,
      p_context: context,
      p_ip: clientIp,
      p_user_agent: userAgent,
      p_instance_id: instanceId,
    })

    if (error) {
      const status = error.code === 'insufficient_privilege' || error.message?.includes('autenticado') ? 401 : 400
      return new Response(JSON.stringify({ error: error.message }), {
        status,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    console.error('[record-terms-acceptance] erro:', err)
    return new Response(JSON.stringify({ error: 'Erro interno' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
