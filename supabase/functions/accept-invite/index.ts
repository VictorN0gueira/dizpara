// accept-invite — endpoint público (verify_jwt=false)
// Valida token de convite, cria usuário no Auth, profile é criado via trigger handle_new_user

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })

  if (req.method !== 'POST') {
    return json({ error: 'Método não permitido' }, 405)
  }

  // Usa service_role para operações admin — esta função roda sem JWT do usuário
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // ── Valida payload ─────────────────────────────────────────────────────────
  let body: { token?: string; name?: string; password?: string; preview_only?: boolean }
  try {
    body = await req.json()
  } catch {
    return json({ error: 'Payload inválido' }, 400)
  }

  const token       = (body.token ?? '').trim()
  const previewOnly = body.preview_only === true

  if (!token) return json({ error: 'Token obrigatório' }, 400)

  // ── Busca e valida convite ─────────────────────────────────────────────────
  const { data: invite } = await supabase
    .from('org_invites')
    .select('id, org_id, email, role, accepted_at, expires_at')
    .eq('token', token)
    .single()

  if (!invite) {
    return json({ error: 'Convite não encontrado ou inválido' }, 404)
  }
  if (invite.accepted_at) {
    return json({ error: 'Este convite já foi aceito' }, 409)
  }
  if (new Date(invite.expires_at) < new Date()) {
    return json({ error: 'Este convite expirou. Solicite um novo convite ao administrador.' }, 410)
  }

  // Modo preview: apenas valida o token e retorna info básica do convite
  if (previewOnly) {
    return json({
      email: invite.email,
      role: invite.role,
      expires_at: invite.expires_at,
    })
  }

  const name     = (body.name     ?? '').trim()
  const password = (body.password ?? '').trim()

  if (!name)     return json({ error: 'Nome obrigatório' }, 400)
  if (!password || password.length < 8) {
    return json({ error: 'Senha deve ter pelo menos 8 caracteres' }, 400)
  }

  // ── Verifica se email já tem conta no Supabase Auth ────────────────────────
  const { data: usersRes } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 })
  const existing = usersRes?.users?.find(u => u.email === invite.email)
  if (existing) {
    return json({
      error: 'Este email já possui uma conta no DizPara. Entre em contato com o suporte para associar sua conta à organização.',
    }, 409)
  }

  // ── Cria usuário no Supabase Auth ──────────────────────────────────────────
  // O trigger handle_new_user vai criar automaticamente o profile usando
  // org_id e role passados nos user_metadata
  const { data: createdUser, error: createError } = await supabase.auth.admin.createUser({
    email: invite.email,
    password,
    email_confirm: true, // pula verificação de email — já foi validado pelo convite
    user_metadata: {
      name,
      org_id: invite.org_id,
      role: invite.role,
    },
  })

  if (createError || !createdUser?.user) {
    console.error('[accept-invite] erro ao criar usuário:', createError)
    return json({ error: 'Erro ao criar conta. Tente novamente.' }, 500)
  }

  // ── Marca convite como aceito ──────────────────────────────────────────────
  const { error: updateError } = await supabase
    .from('org_invites')
    .update({ accepted_at: new Date().toISOString() })
    .eq('id', invite.id)

  if (updateError) {
    // Não fatal — o usuário foi criado com sucesso, só o status do convite não atualizou
    console.error('[accept-invite] erro ao marcar convite como aceito:', updateError)
  }

  return json({ ok: true, email: invite.email })
})
