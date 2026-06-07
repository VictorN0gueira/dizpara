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

  // service_role: operações admin sem RLS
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

  // Valida JWT do caller
  const { data: { user }, error: authError } = await supabaseUser.auth.getUser()
  if (authError || !user) return json({ error: 'Não autorizado' }, 401)

  // Valida papel do caller — lê do banco via service_role, nunca do client
  const { data: callerProfile } = await supabase
    .from('profiles')
    .select('org_id, role')
    .eq('id', user.id)
    .single()

  if (!callerProfile) return json({ error: 'Perfil não encontrado' }, 404)
  if (!['owner', 'admin'].includes(callerProfile.role)) {
    return json({ error: 'Apenas administradores podem criar membros' }, 403)
  }

  const orgId = callerProfile.org_id  // org_id vem do banco, NÃO do client

  // Valida payload
  let body: { email?: string; name?: string; password?: string; role?: string }
  try {
    body = await req.json()
  } catch {
    return json({ error: 'Payload inválido' }, 400)
  }

  const email    = (body.email ?? '').trim().toLowerCase()
  const name     = (body.name ?? '').trim()
  const password = body.password ?? ''
  const role     = body.role ?? 'member'

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ error: 'Email inválido' }, 400)
  }
  if (email.length > 254) {
    return json({ error: 'Email muito longo' }, 400)
  }
  if (!name || name.length < 2) {
    return json({ error: 'Nome deve ter ao menos 2 caracteres' }, 400)
  }
  if (name.length > 100) {
    return json({ error: 'Nome muito longo' }, 400)
  }
  if (!password || password.length < 8) {
    return json({ error: 'Senha deve ter ao menos 8 caracteres' }, 400)
  }
  if (!['admin', 'member'].includes(role)) {
    return json({ error: 'Papel inválido. Use "admin" ou "member"' }, 400)
  }

  // Verifica limite de membros do plano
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
      error: `Limite de membros do plano ${planLabel} atingido. Faça upgrade para adicionar mais.`,
    }, 403)
  }

  // Verifica se email já é membro desta org
  const { data: alreadyMember, error: memberCheckError } = await supabase
    .rpc('check_email_in_org', { p_email: email, p_org_id: orgId })
  if (memberCheckError) {
    console.error('[create-org-member] erro ao verificar membro:', memberCheckError)
    return json({ error: 'Erro interno ao verificar email' }, 500)
  }
  if (alreadyMember) {
    return json({ error: 'Este email já é membro desta organização' }, 409)
  }

  // Cria o usuário no Supabase Auth
  // _direct_creation: true → sinaliza ao trigger handle_new_user para NÃO criar
  // org nem profile automaticamente (este endpoint cria o profile diretamente
  // via service_role logo abaixo). Sem essa flag, o trigger criaria uma org
  // órfã e o insert de profile falharia por PK duplicada.
  const { data: newAuthUser, error: createError } = await supabase.auth.admin.createUser({
    email,
    password,
    email_confirm: true,  // confirma email automaticamente
    user_metadata: { name, _direct_creation: true },
  })

  if (createError) {
    // Email duplicado no Auth (mas não nesta org) — usuário já existe em outra org
    if (createError.message?.includes('already been registered') || createError.code === 'email_exists') {
      return json({ error: 'Este email já está cadastrado no sistema. Use o convite por link para adicionar um usuário existente.' }, 409)
    }
    console.error('[create-org-member] erro ao criar usuário Auth:', createError)
    return json({ error: 'Erro ao criar usuário' }, 500)
  }

  const newUserId = newAuthUser.user.id

  // Cria o profile na org
  const { error: profileError } = await supabase
    .from('profiles')
    .insert({
      id: newUserId,
      org_id: orgId,
      name,
      role,
    })

  if (profileError) {
    // Rollback: deleta o usuário Auth criado para não deixar órfão
    await supabase.auth.admin.deleteUser(newUserId)
    console.error('[create-org-member] erro ao criar profile:', profileError)
    return json({ error: 'Erro ao configurar perfil do usuário' }, 500)
  }

  // Registra no audit log
  await supabase.from('admin_audit_log').insert({
    admin_id: user.id,
    action: 'create_org_member',
    target_org_id: orgId,
    target_user_id: newUserId,
    after: { email, name, role },
  }).then(({ error }) => {
    if (error) console.error('[create-org-member] audit log error:', error)
  })

  return json({ success: true, user_id: newUserId })
})
