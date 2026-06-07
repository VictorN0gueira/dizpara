import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Método não permitido' }, 405)

  const authHeader = req.headers.get('Authorization')
  if (!authHeader) return json({ error: 'Não autorizado' }, 401)

  // ── Clientes Supabase ──────────────────────────────────────────────────────
  // service_role: operações admin (sem RLS)
  // supabaseUser: valida JWT do caller com ANON key
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )
  const supabaseUser = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
    { global: { headers: { Authorization: authHeader } } },
  )

  // ── Valida JWT do caller ───────────────────────────────────────────────────
  const { data: { user }, error: authError } = await supabaseUser.auth.getUser()
  if (authError || !user) return json({ error: 'Não autorizado' }, 401)

  // ── Valida papel do caller (deve ser owner ou admin) ──────────────────────
  // Lê diretamente do banco via service_role — nunca aceita papel do client
  const { data: callerProfile } = await supabase
    .from('profiles')
    .select('org_id, role')
    .eq('id', user.id)
    .single()

  if (!callerProfile) return json({ error: 'Perfil não encontrado' }, 404)
  if (!['owner', 'admin'].includes(callerProfile.role)) {
    return json({ error: 'Apenas administradores podem convidar membros' }, 403)
  }

  const orgId = callerProfile.org_id  // org_id vem do banco, NÃO do client

  // ── Valida payload ─────────────────────────────────────────────────────────
  let body: { email?: string; role?: string }
  try {
    body = await req.json()
  } catch {
    return json({ error: 'Payload inválido' }, 400)
  }

  const email = (body.email ?? '').trim().toLowerCase()
  const role  = body.role ?? 'member'

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ error: 'Email inválido' }, 400)
  }
  if (email.length > 254) {
    return json({ error: 'Email muito longo' }, 400)
  }
  if (!['admin', 'member'].includes(role)) {
    return json({ error: 'Papel inválido. Use "admin" ou "member"' }, 400)
  }

  // ── Verifica limite de membros do plano ────────────────────────────────────
  const { data: canAdd, error: limitError } = await supabase.rpc('check_member_limit', {
    p_org_id: orgId,
  })
  if (limitError) return json({ error: 'Erro ao verificar limite de membros' }, 500)
  if (!canAdd) {
    const { data: org } = await supabase
      .from('organizations')
      .select('plan')
      .eq('id', orgId)
      .single()

    const planNames: Record<string, string> = {
      basico: 'Básico (1 membro)',
      inicial: 'Starter (3 membros)',
      pro: 'Pro (10 membros)',
      business: 'Business',
    }
    const planLabel = planNames[org?.plan ?? ''] ?? org?.plan ?? 'atual'
    return json({
      error: `Limite de membros do plano ${planLabel} atingido. Faça upgrade para convidar mais.`,
    }, 403)
  }

  // ── Verifica se email já é membro desta org ────────────────────────────────
  // Fix: substituiu listUsers() (que não escalava) por SQL via SECURITY DEFINER
  const { data: alreadyMember, error: memberCheckError } = await supabase
    .rpc('check_email_in_org', { p_email: email, p_org_id: orgId })
  if (memberCheckError) {
    console.error('[invite-member] erro ao verificar membro:', memberCheckError)
    return json({ error: 'Erro interno ao verificar email' }, 500)
  }
  if (alreadyMember) {
    return json({ error: 'Este usuário já é membro desta organização' }, 409)
  }

  // ── Verifica se já existe convite pendente para este email ─────────────────
  const { data: existingInvite } = await supabase
    .from('org_invites')
    .select('id')
    .eq('org_id', orgId)
    .eq('email', email)
    .is('accepted_at', null)
    .gt('expires_at', new Date().toISOString())
    .maybeSingle()

  if (existingInvite) {
    return json({ error: 'Já existe um convite pendente para este email' }, 409)
  }

  // ── Cria convite ──────────────────────────────────────────────────────────
  const { data: invite, error: insertError } = await supabase
    .from('org_invites')
    .insert({
      org_id: orgId,
      email,
      role,
      invited_by: user.id,
    })
    .select('token')
    .single()

  if (insertError || !invite) {
    console.error('[invite-member] erro ao criar convite:', insertError)
    return json({ error: 'Erro ao criar convite' }, 500)
  }

  const inviteUrl = `${Deno.env.get('SITE_URL') ?? 'https://app.dizpara.com'}/accept-invite?token=${invite.token}`

  return json({ invite_url: inviteUrl, token: invite.token })
})
