import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import nodemailer from 'npm:nodemailer'
import { teamInviteTemplate } from '../_shared/transactional-templates.ts'
import { logTransactionalSend } from '../_shared/log-transactional-send.ts'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'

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

const SITE_URL  = Deno.env.get('SITE_URL') ?? 'https://dizpara.com'
const SMTP_HOST = Deno.env.get('TRANSACTIONAL_SMTP_HOST') ?? Deno.env.get('SMTP_HOST') ?? 'smtp.hostinger.com'
const SMTP_PORT = parseInt(Deno.env.get('TRANSACTIONAL_SMTP_PORT') ?? Deno.env.get('SMTP_PORT') ?? '465', 10)
const SMTP_USER = Deno.env.get('TRANSACTIONAL_SMTP_USER') ?? Deno.env.get('SMTP_USER') ?? ''
const SMTP_PASS = Deno.env.get('TRANSACTIONAL_SMTP_PASSWORD') ?? Deno.env.get('SMTP_PASSWORD') ?? ''
const FROM_NAME  = Deno.env.get('TRANSACTIONAL_SMTP_FROM_NAME') ?? 'DizPara'
const FROM_EMAIL = Deno.env.get('TRANSACTIONAL_SMTP_FROM_EMAIL') ?? Deno.env.get('SMTP_FROM_EMAIL') ?? 'noreply@dizpara.com'

// deno-lint-ignore no-explicit-any -- mesmo padrão de logTransactionalSend: SupabaseClient
// genérico não infere de forma estável entre call sites via ReturnType<typeof createClient>.
async function sendInviteEmail(
  supabase: any,
  opts: { to: string; orgName: string; inviteUrl: string; role: string; orgId: string },
) {
  if (!SMTP_USER || !SMTP_PASS) {
    console.warn('[invite-member] SMTP não configurado — email não enviado')
    return
  }
  const transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_PORT === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  })
  const { subject, html } = teamInviteTemplate(opts)
  try {
    await transporter.sendMail({
      from: `"${FROM_NAME}" <${FROM_EMAIL}>`,
      to: opts.to,
      subject,
      html,
    })
    await logTransactionalSend(supabase, {
      channel: 'email', sendType: 'team_invite', orgId: opts.orgId, recipient: opts.to, status: 'sent',
    })
  } catch (e) {
    await logTransactionalSend(supabase, {
      channel: 'email', sendType: 'team_invite', orgId: opts.orgId, recipient: opts.to, status: 'failed',
      errorMessage: e instanceof Error ? e.message : String(e),
    })
    throw e
  }
}

Deno.serve(async (req) => {
  const origin = req.headers.get('origin')
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders(origin) })
  if (req.method !== 'POST') return json({ error: 'Método não permitido' }, 405, origin)

  try {
    return await handleInvite(req, origin)
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[invite-member] erro não capturado:', msg)
    return json({ error: 'Erro interno do servidor', detail: msg }, 500, origin)
  }
})

async function handleInvite(req: Request, origin: string | null): Promise<Response> {

  const authHeader = req.headers.get('Authorization')
  if (!authHeader) return json({ error: 'Não autorizado' }, 401, origin)

  // ── Clientes Supabase ──────────────────────────────────────────────────────
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )
  const jwt = authHeader.replace(/^Bearer\s+/i, '')
  const supabaseUser = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
  )

  // ── Valida JWT do caller ───────────────────────────────────────────────────
  const { data: { user }, error: authError } = await supabaseUser.auth.getUser(jwt)
  if (authError || !user) return json({ error: 'Não autorizado' }, 401, origin)

  // ── Valida papel do caller (deve ser owner) ────────────────────────────────
  // Fase 30.7: comentário dizia "owner ou admin", mas o código sempre exigiu
  // owner (linha abaixo) — corrigido pra refletir o comportamento real.
  // Ampliar pra admin também é uma decisão de produto/segurança separada,
  // fora do escopo desta correção.
  const { data: callerProfile } = await supabase
    .from('profiles')
    .select('org_id, role')
    .eq('id', user.id)
    .single()

  if (!callerProfile) return json({ error: 'Perfil não encontrado' }, 404, origin)
  if (callerProfile.role !== 'owner') {
    return json({ error: 'Apenas o dono da organização pode convidar membros' }, 403, origin)
  }

  const orgId = callerProfile.org_id  // org_id vem do banco, NÃO do client

  // Pagamento em dia (2026-10-04): convidar membro cria convite e envia e-mail; sem a guarda uma
  // org cancelada seguia convidando (só havia o limite de membros do plano).
  const subGuard = await requireActiveSubscription(supabase, orgId)
  if (subGuard) return subGuard

  // ── Valida payload ─────────────────────────────────────────────────────────
  let body: { email?: string; role?: string; action?: string; invite_id?: string }
  try {
    body = await req.json()
  } catch {
    return json({ error: 'Payload inválido' }, 400, origin)
  }

  const action = body.action ?? 'invite'

  // ── Ações sobre um convite pendente existente: copiar link ou reenviar ─────
  if (action === 'get_link' || action === 'resend') {
    const inviteId = body.invite_id
    if (!inviteId) return json({ error: 'invite_id obrigatório' }, 400, origin)

    const { data: invite, error: fetchErr } = await supabase
      .from('org_invites')
      .select('id, token, expires_at, email, role')
      .eq('id', inviteId)
      .eq('org_id', orgId)
      .is('accepted_at', null)
      .maybeSingle()

    if (fetchErr || !invite) {
      return json({ error: 'Convite não encontrado ou já aceito' }, 404, origin)
    }

    let token = invite.token
    const isExpired = new Date(invite.expires_at).getTime() < Date.now()

    // Fase 30.7: `get_link` devolvia o token expirado sem avisar nem renovar
    // — "Copiar link" na UI copiava silenciosamente um link morto. Renova
    // igual ao `resend`, só sem reenviar o e-mail (o botão é "copiar", não
    // "reenviar" — reenviar email nesse caso surpreenderia o usuário).
    if (isExpired) {
      const { data: refreshed, error: refreshErr } = await supabase
        .from('org_invites')
        .update({ token: crypto.randomUUID(), expires_at: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString() })
        .eq('id', inviteId)
        .select('token')
        .single()
      if (refreshErr || !refreshed) {
        return json({ error: 'Erro ao renovar convite expirado' }, 500, origin)
      }
      token = refreshed.token
    }

    const inviteUrl = `${SITE_URL}/accept-invite?token=${token}`

    if (action === 'resend') {
      const { data: orgForResend } = await supabase
        .from('organizations').select('name').eq('id', orgId).single()
      await sendInviteEmail(supabase, {
        to: invite.email,
        orgName: orgForResend?.name ?? 'sua organização',
        inviteUrl,
        role: invite.role,
        orgId,
      }).catch((e: unknown) => console.error('[invite-member] falha ao reenviar email:', e))
    }

    return json({ invite_url: inviteUrl }, 200, origin)
  }

  const email = (body.email ?? '').trim().toLowerCase()
  const role  = body.role ?? 'member'

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ error: 'Email inválido' }, 400, origin)
  }
  if (email.length > 254) {
    return json({ error: 'Email muito longo' }, 400, origin)
  }
  if (!['admin', 'member'].includes(role)) {
    return json({ error: 'Papel inválido. Use "admin" ou "member"' }, 400, origin)
  }

  // Fase 6 da mega-auditoria (MÉDIO): sem rate limit, um owner (ou sessão
  // comprometida) podia criar convites ilimitados pra e-mails externos
  // arbitrários — check_member_limit só conta MEMBROS reais, nunca convites
  // pendentes em org_invites. Cada convite dispara e-mail transacional via
  // noreply@dizpara.com — vetor de spam/phishing-adjacente usando a
  // reputação de envio do domínio compartilhado da plataforma.
  const { data: inviteRateOk } = await supabase.rpc('check_rate_limit', {
    p_key: `invite_member:${orgId}`,
    p_max: 20,
    p_window_seconds: 3600,
  })
  if (inviteRateOk === false) {
    return json({ error: 'Muitos convites criados recentemente. Tente novamente mais tarde.' }, 429, origin)
  }

  // ── Verifica limite de membros do plano ────────────────────────────────────
  const { data: canAdd, error: limitError } = await supabase.rpc('check_member_limit', {
    p_org_id: orgId,
  })
  if (limitError) return json({ error: 'Erro ao verificar limite de membros' }, 500, origin)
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
    }, 403, origin)
  }

  // ── Verifica se email já é membro desta org ────────────────────────────────
  const { data: alreadyMember, error: memberCheckError } = await supabase
    .rpc('check_email_in_org', { p_email: email, p_org_id: orgId })
  if (memberCheckError) {
    console.error('[invite-member] erro ao verificar membro:', memberCheckError)
    return json({ error: 'Erro interno ao verificar email' }, 500, origin)
  }
  if (alreadyMember) {
    return json({ error: 'Este usuário já é membro desta organização' }, 409, origin)
  }

  // ── Verifica se já existe convite pendente para este email ─────────────────
  // Bloqueia em vez de reenviar em silêncio — reenvio/cópia de link agora são
  // ações explícitas (action: 'resend' | 'get_link') na lista de pendentes.
  const { data: existingInvite } = await supabase
    .from('org_invites')
    .select('id')
    .eq('org_id', orgId)
    .eq('email', email)
    .is('accepted_at', null)
    .maybeSingle()

  if (existingInvite) {
    return json({
      error: 'already_pending',
      message: 'Este e-mail já tem um convite pendente. Use "Reenviar" ou "Copiar link" na lista de convites.',
      invite_id: existingInvite.id,
    }, 409, origin)
  }

  // ── Busca nome da org para o email ─────────────────────────────────────────
  const { data: orgData } = await supabase
    .from('organizations')
    .select('name')
    .eq('id', orgId)
    .single()

  // ── Cria convite ──────────────────────────────────────────────────────────
  // Token gerado aqui (não via DEFAULT do banco) para evitar dependência do
  // .select().single() pós-insert, que pode retornar PGRST116 mesmo quando
  // o INSERT foi bem-sucedido, causando falso 500 na primeira chamada.
  const token = crypto.randomUUID()

  const { error: insertError } = await supabase
    .from('org_invites')
    .insert({
      org_id:     orgId,
      email,
      role,
      invited_by: user.id,
      token,
    })

  if (insertError) {
    console.error('[invite-member] erro ao criar convite:', insertError)
    return json({ error: 'Erro ao criar convite' }, 500, origin)
  }

  // NAO encadear .catch() direto no builder do .rpc() — esta versao do SDK
  // (via esm.sh) nao implementa .catch() no builder retornado, o que lança
  // "supabase.rpc(...).catch is not a function" e derruba toda a função com
  // 500 mesmo após o convite já ter sido inserido com sucesso acima.
  const { error: logErr } = await supabase.rpc('log_org_event', {
    p_org_id:      orgId,
    p_actor_id:    user.id,
    p_event_type:  'member_invited',
    p_entity_name: email,
    p_metadata:    { role },
  })
  if (logErr) console.warn('[invite-member] log_org_event falhou:', logErr)

  const inviteUrl = `${SITE_URL}/accept-invite?token=${token}`

  // fire-and-forget: retorna o link imediatamente sem aguardar o SMTP
  sendInviteEmail(supabase, {
    to: email,
    orgName: orgData?.name ?? 'sua organização',
    inviteUrl,
    role,
    orgId,
  }).catch((e: unknown) => console.error('[invite-member] falha ao enviar email:', e))

  return json({ invite_url: inviteUrl }, 200, origin)
}
