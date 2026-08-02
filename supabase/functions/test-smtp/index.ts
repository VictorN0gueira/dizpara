import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import nodemailer from 'npm:nodemailer'
import { hasPermission } from '../_shared/permissions.ts'
import { logError } from '../_shared/log-error.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// Achado 15.6 (Ultimate Code Review): o guard original só casava o host
// literal contra regex — não pegava notação decimal (2130706433 = 127.0.0.1),
// octal por octeto (0177.0.0.1), IPv6 completo/colchetes ([::1],
// 0:0:0:0:0:0:0:1) nem — a lacuna principal — um DOMÍNIO que resolve via DNS
// pra um IP privado/link-local (ex.: metadata da nuvem). Normaliza a notação
// numérica antes de comparar e resolve DNS antes de conectar de verdade.

// Converte host puramente numérico (ex.: "2130706433") pra dotted-decimal.
function ipv4FromDecimal(host: string): string | null {
  if (!/^\d+$/.test(host)) return null
  const n = Number(host)
  if (!Number.isInteger(n) || n < 0 || n > 0xFFFFFFFF) return null
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')
}

// Converte host com octetos em octal/hex (ex.: "0177.0.0.1", "0x7f.0.0.1")
// pra dotted-decimal — mesma técnica de bypass usada contra parsers ingênuos.
function ipv4FromOctalOrHexParts(host: string): string | null {
  const parts = host.split('.')
  if (parts.length !== 4) return null
  const decParts: number[] = []
  for (const p of parts) {
    let v: number
    if (/^0x[0-9a-f]+$/i.test(p)) v = parseInt(p, 16)
    else if (/^0[0-7]+$/.test(p)) v = parseInt(p, 8)
    else if (/^\d+$/.test(p)) v = parseInt(p, 10)
    else return null
    if (!Number.isFinite(v) || v < 0 || v > 255) return null
    decParts.push(v)
  }
  return decParts.join('.')
}

// Bloqueia IPs privados/localhost para prevenir SSRF (checagem síncrona,
// sem DNS — usada tanto no host literal quanto nos IPs resolvidos).
function isPrivateHost(hostRaw: string): boolean {
  const h = hostRaw.trim().toLowerCase().replace(/^\[|\]$/g, '')
  const normalized = ipv4FromDecimal(h) ?? ipv4FromOctalOrHexParts(h) ?? h
  return (
    normalized === 'localhost' ||
    normalized === '0.0.0.0' ||
    normalized === '::1' ||
    normalized === '0:0:0:0:0:0:0:1' ||
    /^127\./.test(normalized) ||
    /^10\./.test(normalized) ||
    /^192\.168\./.test(normalized) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(normalized) ||
    /^169\.254\./.test(normalized) ||
    /^fc00:/i.test(normalized) ||
    /^fd[0-9a-f]{2}:/i.test(normalized) ||
    /^::ffff:127\./.test(normalized) ||
    /^metadata\.google\.internal/i.test(normalized)
  )
}

// Resolve o hostname via DNS e checa se algum IP retornado é privado —
// fecha o gap principal do achado 15.6: um domínio próprio apontando pra
// 169.254.169.254 (metadata da nuvem) passava direto pela checagem literal.
async function resolvesToPrivateIp(host: string): Promise<boolean> {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, '')
  // Já é um literal de IP (v4 puro ou contém ':') — sem DNS a fazer.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':')) return false
  try {
    const records = await Deno.resolveDns(h, 'A')
    if (records.some(ip => isPrivateHost(ip))) return true
  } catch {
    // Falha de resolução não é SSRF — deixa a tentativa de conexão real
    // falhar depois com um erro de rede legível, em vez de bloquear aqui.
  }
  try {
    const records6 = await Deno.resolveDns(h, 'AAAA')
    return records6.some(ip => isPrivateHost(ip))
  } catch {
    return false
  }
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

    // Bloquear hosts privados (SSRF) — literal e via resolução DNS
    if (isPrivateHost(config.smtp_host) || await resolvesToPrivateIp(config.smtp_host)) {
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
      await logError(adminClient, { functionName: 'test-smtp', error: smtpErr, orgId: profile.org_id })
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
