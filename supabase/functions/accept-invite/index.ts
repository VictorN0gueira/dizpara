// accept-invite — endpoint público (verify_jwt=false)
// Valida token de convite, cria usuário no Auth, profile é criado via trigger handle_new_user

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { logError } from '../_shared/log-error.ts'

const ALLOWED_ORIGINS = ['https://dizpara.com', 'https://www.dizpara.com', 'http://localhost:5173']

function corsHeaders(origin: string | null) {
  const allowed = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Vary': 'Origin',
  }
}

function json(body: unknown, status = 200, origin?: string | null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin ?? null), 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req) => {
  const origin = req.headers.get('origin')
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders(origin) })

  if (req.method !== 'POST') {
    return json({ error: 'Método não permitido' }, 405, origin)
  }

  // Usa service_role para operações admin — esta função roda sem JWT do usuário
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // ── Valida payload ─────────────────────────────────────────────────────────
  let body: { token?: string; name?: string; password?: string; preview_only?: boolean; terms_accepted?: boolean; terms_version?: string }
  try {
    body = await req.json()
  } catch (e) {
    await logError(supabase, { functionName: 'accept-invite', error: e })
    return json({ error: 'Payload inválido' }, 400, origin)
  }

  const token       = (body.token ?? '').trim()
  const previewOnly = body.preview_only === true

  if (!token) return json({ error: 'Token obrigatório' }, 400, origin)
  // UUID format básico — impede payloads gigantes no campo token
  if (token.length > 128) return json({ error: 'Token inválido' }, 400, origin)

  // ── Busca e valida convite ─────────────────────────────────────────────────
  const { data: invite } = await supabase
    .from('org_invites')
    .select('id, org_id, email, role, accepted_at, expires_at')
    .eq('token', token)
    .single()

  if (!invite) {
    return json({ error: 'Convite não encontrado ou inválido' }, 404, origin)
  }
  if (invite.accepted_at) {
    return json({ error: 'Este convite já foi aceito' }, 409, origin)
  }
  if (new Date(invite.expires_at) < new Date()) {
    return json({ error: 'Este convite expirou. Solicite um novo convite ao administrador.' }, 410, origin)
  }

  // Modo preview: apenas valida o token e retorna info básica do convite
  if (previewOnly) {
    // Rate limit por IP para não expor dados do convite a força bruta
    // Fase 6 da mega-auditoria (MÉDIO): cf-connecting-ip primeiro — é o único
    // header que o Cloudflare sempre define com o IP real de conexão e que o
    // cliente não pode forjar através do CF, diferente de x-forwarded-for
    // (que aceita o hop que o próprio atacante manda antes de chegar num
    // proxy que só ANEXA, em vez de sobrescrever). Mesmo padrão já usado em
    // auth-forgot/auth-login/auth-signup/data-subject-request e outros.
    const clientIp = req.headers.get('cf-connecting-ip')
      ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      ?? req.headers.get('x-real-ip')
      ?? 'unknown'

    const { data: rateLimitOk } = await supabase.rpc('check_rate_limit', {
      p_key: `accept_invite_preview:${clientIp}`,
      p_max: 5,
      p_window_seconds: 3600,
    })

    if (!rateLimitOk) {
      return json({ error: 'Too many requests' }, 429, origin)
    }

    // Mascara o email para evitar enumeração de PII via força bruta no preview
    // ex: joao.silva@gmail.com → jo***@g***l.com
    const [localPart, domainPart] = invite.email.split('@')
    const maskedLocal = localPart.slice(0, 2) + '***'
    const domainSegments = domainPart.split('.')
    const tld = domainSegments.pop() ?? ''
    const domainName = domainSegments.join('.')
    const maskedDomain = domainName.charAt(0) + '***' + domainName.charAt(domainName.length - 1) + '.' + tld
    const maskedEmail = `${maskedLocal}@${maskedDomain}`

    return json({
      email: maskedEmail,
      expires_at: invite.expires_at,
    }, 200, origin)
  }

  // Pagamento em dia (2026-10-04): aceitar o convite cria um usuário de autenticação dentro da org.
  // Org cancelada/inadimplente não ganha membro novo (o preview acima segue livre: só valida o
  // token). Fail-closed — erro na consulta também recusa. Feito ANTES de validar senha/nome para
  // não gastar o rate limit nem expor mais nada do convite.
  const { data: subStatus } = await supabase.rpc('check_subscription_active', { p_org_id: invite.org_id })
  if (subStatus !== 'ok') {
    return json({ error: 'Este convite não pode ser aceito no momento. Peça ao administrador da organização para regularizar a assinatura.' }, 403, origin)
  }

  // ── Valida campos de criação de conta ─────────────────────────────────────
  const name     = (body.name     ?? '').trim()
  const password = (body.password ?? '').trim()

  if (!name)              return json({ error: 'Nome obrigatório' }, 400, origin)
  if (name.length < 2)    return json({ error: 'Nome muito curto (mínimo 2 caracteres)' }, 400, origin)
  if (name.length > 100)  return json({ error: 'Nome muito longo (máximo 100 caracteres)' }, 400, origin)
  if (!password || password.length < 8) {
    return json({ error: 'Senha deve ter pelo menos 8 caracteres' }, 400, origin)
  }
  if (password.length > 72) {
    // bcrypt silently truncates at 72 bytes — be explicit
    return json({ error: 'Senha muito longa (máximo 72 caracteres)' }, 400, origin)
  }
  // Fase 2.6 da auditoria de veracidade/LGPD (2026-07-30): antes o convite era
  // um *browsewrap* — "ao criar sua conta você concorda..." sem nenhum ato
  // afirmativo — e nada gravava o aceite (só acontecia depois, por acidente,
  // quando o TermsGate disparava no primeiro load por terms_version não estar
  // setada). Agora exige o checkbox real (validado no client, AcceptInvite.tsx)
  // e a versão que o usuário viu, e registra o aceite abaixo.
  const termsVersion = (body.terms_version ?? '').trim()
  if (body.terms_accepted !== true || !termsVersion) {
    return json({ error: 'É necessário aceitar os Termos de Uso e a Política de Privacidade' }, 400, origin)
  }

  // Rate limit por IP no caminho REAL de criação de conta (Fase 7.7 da
  // auditoria) — o preview acima já tinha, mas este caminho (que chega em
  // auth.admin.createUser) não tinha nenhum, permitindo tentativas de força
  // bruta ilimitadas contra tokens de convite.
  {
    // Fase 6 da mega-auditoria (MÉDIO): cf-connecting-ip primeiro — é o único
    // header que o Cloudflare sempre define com o IP real de conexão e que o
    // cliente não pode forjar através do CF, diferente de x-forwarded-for
    // (que aceita o hop que o próprio atacante manda antes de chegar num
    // proxy que só ANEXA, em vez de sobrescrever). Mesmo padrão já usado em
    // auth-forgot/auth-login/auth-signup/data-subject-request e outros.
    const clientIp = req.headers.get('cf-connecting-ip')
      ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      ?? req.headers.get('x-real-ip')
      ?? 'unknown'
    const { data: rateLimitOk } = await supabase.rpc('check_rate_limit', {
      p_key: `accept_invite_create:${clientIp}`,
      p_max: 5,
      p_window_seconds: 3600,
    })
    if (!rateLimitOk) {
      return json({ error: 'Too many requests' }, 429, origin)
    }
  }

  // ── Re-verifica limite de membros ANTES de criar o usuário ────────────────
  // Fix: um admin poderia fazer downgrade do plano após criar convites.
  // Os convites antigos ainda seriam válidos e excederiam o limite do novo plano.
  const { data: canAdd, error: limitError } = await supabase.rpc('check_member_limit', {
    p_org_id: invite.org_id,
  })
  if (limitError) {
    console.error('[accept-invite] erro ao verificar limite de membros:', limitError)
    return json({ error: 'Erro interno. Tente novamente.' }, 500, origin)
  }
  if (!canAdd) {
    return json({
      error: 'Esta organização atingiu o limite de membros do plano atual. Entre em contato com o administrador.',
    }, 403, origin)
  }

  // ── Verifica se email já tem conta no Supabase Auth ────────────────────────
  // Fix: substituiu listUsers() (que não escalava) por SQL via SECURITY DEFINER
  const { data: emailExists, error: emailCheckError } = await supabase
    .rpc('check_email_exists', { p_email: invite.email })
  if (emailCheckError) {
    console.error('[accept-invite] erro ao verificar email:', emailCheckError)
    return json({ error: 'Erro interno. Tente novamente.' }, 500, origin)
  }
  if (emailExists) {
    return json({
      error: 'Este email já possui uma conta no DizPara. Entre em contato com o suporte para associar sua conta à organização.',
    }, 409, origin)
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
    // Trata erro de email duplicado (race condition entre check e create)
    if (createError?.message?.includes('already registered') || createError?.message?.includes('already been registered')) {
      return json({
        error: 'Este email já possui uma conta no DizPara. Entre em contato com o suporte.',
      }, 409, origin)
    }
    return json({ error: 'Erro ao criar conta. Tente novamente.' }, 500, origin)
  }

  // ── Registra o aceite dos termos (Fase 2.6) ────────────────────────────────
  // Não há sessão de cliente ainda (a conta acabou de ser criada via admin
  // API) — por isso passamos p_user_id explícito. A RPC (migration 339) só
  // aceita isso vindo de service_role, que é exatamente o client desta function.
  {
    // Fase 6 da mega-auditoria (MÉDIO): mesmo fix de cf-connecting-ip-primeiro
    // aplicado nos outros 2 pontos deste arquivo.
    const clientIp = req.headers.get('cf-connecting-ip')
      ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      ?? req.headers.get('x-real-ip')
      ?? null
    const { error: acceptError } = await supabase.rpc('record_terms_acceptance', {
      p_version: termsVersion,
      p_context: 'invite',
      p_ip: clientIp,
      p_user_agent: req.headers.get('user-agent') ?? null,
      p_user_id: createdUser.user.id,
    })
    if (acceptError) {
      // Não bloqueia a criação da conta (já aconteceu) — mas não passa em
      // silêncio: o TermsGate vai cobrar o aceite de novo no primeiro login
      // se terms_version não tiver sido setada aqui.
      console.error('[accept-invite] erro ao registrar aceite dos termos:', acceptError)
    }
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

  return json({ ok: true, email: invite.email }, 200, origin)
})
