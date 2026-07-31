import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import nodemailer from 'npm:nodemailer'
import { hasPermission } from '../_shared/permissions.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// Bloqueia IPs privados/localhost para prevenir SSRF
function isPrivateHost(host: string): boolean {
  const h = host.trim().toLowerCase()
  return (
    h === 'localhost' ||
    h === '0.0.0.0' ||
    h === '::1' ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^169\.254\./.test(h) ||
    /^fc00:/i.test(h) ||
    /^fd[0-9a-f]{2}:/i.test(h) ||
    /^metadata\.google\.internal/i.test(h)
  )
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!

    const authHeader = req.headers.get('Authorization')
    if (!authHeader) throw new Error('Não autorizado')

    const jwt = authHeader.replace(/^Bearer\s+/i, '')
    const userClient = createClient(supabaseUrl, anonKey)
    const { data: { user }, error: authError } = await userClient.auth.getUser(jwt)
    if (authError || !user) throw new Error('Sessão inválida')

    const adminClient = createClient(supabaseUrl, serviceKey)
    const { data: profile } = await adminClient
      .from('profiles')
      .select('org_id, role, permissions')
      .eq('id', user.id)
      .single()
    if (!profile) throw new Error('Perfil não encontrado')
    if (!['owner', 'admin'].includes(profile.role)) {
      return new Response(JSON.stringify({ error: 'Apenas administradores podem testar conexões SMTP' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }
    if (!hasPermission(profile, 'can_access_connections')) {
      return new Response(JSON.stringify({ error: 'Você não tem permissão para gerenciar conexões' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const { config_id } = await req.json()
    if (!config_id) throw new Error('config_id obrigatório')

    const { data: config, error: configErr } = await adminClient
      .from('email_configs')
      .select('id, smtp_host, smtp_port, smtp_user, from_name, from_email')
      .eq('id', config_id)
      .eq('org_id', profile.org_id)
      .single()

    if (configErr || !config) throw new Error('Configuração não encontrada')

    // Busca senha do Vault (encriptada em repouso — não está mais na coluna da tabela)
    const { data: smtpPassword } = await adminClient.rpc('get_smtp_password', { p_config_id: config.id })

    // Bloquear hosts privados (SSRF)
    if (isPrivateHost(config.smtp_host)) {
      return new Response(JSON.stringify({ ok: false, error: 'Host SMTP inválido' }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    // Microsoft SMTP requer LOGIN explícito — sem isso, nodemailer tenta XOAUTH2
    // primeiro e a conexão pode ser recusada antes do fallback para senha de app.
    const isOutlook = /outlook\.com|office365\.com/i.test(config.smtp_host ?? '')
    const transporter = nodemailer.createTransport({
      host: config.smtp_host,
      port: config.smtp_port,
      secure: config.smtp_port === 465,
      auth: isOutlook
        ? { type: 'LOGIN', user: config.smtp_user, pass: smtpPassword as string }
        : { user: config.smtp_user, pass: smtpPassword as string },
      tls: { rejectUnauthorized: true },
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 15000,
    })

    try {
      await transporter.verify()
    } catch (smtpErr: unknown) {
      // Loga o erro técnico completo — visível apenas nos logs da Edge Function
      console.error('SMTP verify failed:', JSON.stringify({
        host: config.smtp_host,
        port: config.smtp_port,
        user: config.smtp_user,
        error: smtpErr instanceof Error ? smtpErr.message : String(smtpErr),
      }))
      const msg = smtpErr instanceof Error ? smtpErr.message : String(smtpErr)
      const safeMsg = /5\.7\.139|basic auth.*disabled|basic authentication is disabled/i.test(msg)
        ? 'Microsoft desabilitou autenticação básica nesta conta. Esta conta só suporta OAuth2 — use Gmail ou outro provedor para campanhas.'
        : /invalid login|authentication|credentials|535|534|530/i.test(msg)
        ? 'Credenciais inválidas ou autenticação falhou'
        : /connection|timeout|ECONNREFUSED|ETIMEDOUT/i.test(msg)
        ? 'Não foi possível conectar ao servidor SMTP. Verifique host e porta.'
        : 'Falha na conexão SMTP. Verifique as configurações.'
      await adminClient.from('email_configs').update({ is_verified: false }).eq('id', config_id)
      return new Response(JSON.stringify({ ok: false, error: safeMsg }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    await adminClient.from('email_configs').update({ is_verified: true }).eq('id', config_id)

    return new Response(JSON.stringify({ ok: true }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[test-smtp] erro inesperado:', msg)
    // Mensagens lançadas deliberadamente neste arquivo (validação de entrada,
    // auth) são seguras para o cliente. Qualquer outra coisa (erro de driver,
    // RPC do Vault, etc.) pode vazar detalhes internos — não repassa ao cliente.
    const knownSafeMessages = new Set([
      'Não autorizado', 'Sessão inválida', 'Perfil não encontrado',
      'config_id obrigatório', 'Configuração não encontrada',
    ])
    const safeMsg = knownSafeMessages.has(msg) ? msg : 'Erro ao testar conexão SMTP.'
    return new Response(JSON.stringify({ error: safeMsg }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
