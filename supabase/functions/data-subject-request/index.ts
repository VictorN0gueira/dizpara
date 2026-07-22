// Edge Function: data-subject-request
// LGPD Art. 18, IV — direito de eliminação dos dados pessoais pelo titular.
//
// Este endpoint é PÚBLICO (deploy com --no-verify-jwt).
// Permite que um lead (pessoa física) solicite a exclusão ou anonimização
// dos seus dados das tabelas `leads` de TODAS as organizações no DizPara.
//
// Fluxo:
//   POST /functions/v1/data-subject-request  { email }
//     → gera token de confirmação (TTL 1h)
//     → armazena em data_subject_requests
//     → envia e-mail com link de confirmação
//     → retorna { ok: true }
//
//   GET  /functions/v1/data-subject-request?token=<token>
//     → valida token (não expirado, não usado)
//     → anonimiza/deleta o lead em TODAS as orgs
//     → marca token como processado
//     → retorna página HTML de confirmação
//
// Anonimização preferida sobre deleção para preservar integridade referencial
// (logs de campanha, etc.). Campos pessoais substituídos por valores neutros.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
// Domínio branded pra links enviados a terceiros (titulares de dados) — evita
// expor o domínio de infraestrutura self-hosted (supabase.vnone.com.br).
const PUBLIC_API_URL = Deno.env.get('PUBLIC_API_URL') ?? 'https://api.dizpara.com'
const INTERNAL_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''

// TTL do token de confirmação: 1 hora
const TOKEN_TTL_MS = 60 * 60 * 1000

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'text/html; charset=utf-8' },
  })
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  })
}

function confirmationPage(email: string): string {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Dados excluídos — DizPara</title>
<style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f1f5f9}.card{background:#fff;border-radius:16px;box-shadow:0 2px 16px rgba(0,0,0,.08);padding:48px 40px;max-width:420px;text-align:center}h1{font-size:1.25rem;color:#0f172a;margin:0 0 12px}p{font-size:.875rem;color:#64748b;line-height:1.6;margin:0}</style>
</head>
<body><div class="card">
<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#16a34a" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="margin:0 auto 20px"><polyline points="20 6 9 17 4 12"/></svg>
<h1>Dados excluídos com sucesso</h1>
<p>Os dados pessoais associados a <strong>${email}</strong> foram removidos das listas de todos os clientes DizPara.<br><br>Caso receba contatos futuros, utilize o link de descadastro presente em cada mensagem.</p>
</div></body></html>`
}

function errorPage(message: string): string {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Erro — DizPara</title>
<style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f1f5f9}.card{background:#fff;border-radius:16px;box-shadow:0 2px 16px rgba(0,0,0,.08);padding:48px 40px;max-width:420px;text-align:center}h1{font-size:1.25rem;color:#0f172a;margin:0 0 12px}p{font-size:.875rem;color:#64748b;line-height:1.6;margin:0}</style>
</head>
<body><div class="card">
<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#dc2626" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="margin:0 auto 20px"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>
<h1>Link inválido ou expirado</h1>
<p>${message}<br><br>Os links de confirmação expiram em 1 hora. Se necessário, faça uma nova solicitação.</p>
</div></body></html>`
}

async function handlePost(req: Request): Promise<Response> {
  let email: string
  try {
    const body = await req.json()
    email = (body?.email ?? '').trim().toLowerCase()
  } catch {
    return jsonResponse({ error: 'Body JSON inválido' }, 400)
  }

  // Validação básica de formato de e-mail
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return jsonResponse({ error: 'E-mail inválido' }, 400)
  }

  const adminClient = createClient(SUPABASE_URL, SERVICE_KEY)

  // ── Rate limits: email + IP em paralelo ───────────────────────────────────
  // Endpoint público (LGPD Art. 18) sem isso permite e-mail-bombing: floodar
  // a caixa de qualquer titular de dados com e-mails de confirmação de exclusão.
  const clientIp = req.headers.get('cf-connecting-ip')
    ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? 'unknown'

  const [emailRateRes, ipRateRes] = await Promise.all([
    adminClient.rpc('check_rate_limit', {
      p_key: `dsr:email:${email}`,
      p_max: 3,
      p_window_seconds: 900,
    }),
    adminClient.rpc('check_rate_limit', {
      p_key: `dsr:ip:${clientIp}`,
      p_max: 10,
      p_window_seconds: 3600,
    }),
  ])

  // Retorno idêntico ao de sucesso se bloqueado — não revela que está rate limited
  if (!emailRateRes.data || !ipRateRes.data) {
    return jsonResponse({ ok: true, message: 'E-mail de confirmação enviado. Verifique sua caixa de entrada.' })
  }

  // Gera token opaco e seguro (64 hex chars)
  const tokenBytes = new Uint8Array(32)
  crypto.getRandomValues(tokenBytes)
  const token = Array.from(tokenBytes).map(b => b.toString(16).padStart(2, '0')).join('')

  const expiresAt = new Date(Date.now() + TOKEN_TTL_MS).toISOString()

  // Armazena a solicitação — tabela criada pela migration abaixo
  const { error: insertErr } = await adminClient
    .from('data_subject_requests')
    .insert({ email, token, expires_at: expiresAt, processed: false })

  if (insertErr) {
    console.error('[data-subject-request] erro ao salvar token:', insertErr.message)
    return jsonResponse({ error: 'Erro interno ao registrar solicitação' }, 500)
  }

  // Monta link de confirmação
  const confirmUrl = `${PUBLIC_API_URL}/functions/v1/data-subject-request?token=${token}`

  // Envia e-mail de confirmação via send-transactional-email — usa o template
  // genérico de notificação. Se o envio falhar, log + retorna erro ao usuário
  // (neste caso o titular precisa saber que não receberá o link).
  const emailBody = JSON.stringify({
    type: 'data_subject_confirmation',
    email,
    confirm_url: confirmUrl,
  })

  // Chama send-email diretamente pois send-transactional-email requer org_id.
  // O e-mail é enviado para o próprio titular (não associado a nenhuma org).
  const emailRes = await fetch(`${SUPABASE_URL}/functions/v1/send-email`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${SERVICE_KEY}`,
      'X-Internal-Token': INTERNAL_TOKEN,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      to: email,
      subject: 'Confirme a exclusão dos seus dados — DizPara',
      html: `
        <p>Recebemos sua solicitação de exclusão de dados pessoais (LGPD Art. 18, IV).</p>
        <p>Para confirmar e iniciar a remoção dos seus dados de todas as listas, clique no link abaixo:</p>
        <p><a href="${confirmUrl}" style="color:#008BFE">Confirmar exclusão de dados</a></p>
        <p>Este link expira em 1 hora. Se você não fez essa solicitação, ignore este e-mail.</p>
        <hr>
        <p style="font-size:12px;color:#888">DizPara — Tratamento de dados conforme a LGPD.</p>
      `,
    }),
  })

  if (!emailRes.ok) {
    const detail = await emailRes.text().catch(() => '')
    console.error('[data-subject-request] falha ao enviar e-mail de confirmação:', detail)
    return jsonResponse({ error: 'Não foi possível enviar o e-mail de confirmação. Tente novamente.' }, 500)
  }

  return jsonResponse({ ok: true, message: 'E-mail de confirmação enviado. Verifique sua caixa de entrada.' })
}

async function handleGet(req: Request, url: URL): Promise<Response> {
  const token = url.searchParams.get('token') ?? ''
  if (!token || token.length !== 64) {
    return htmlResponse(errorPage('Token de confirmação inválido.'), 400)
  }

  const adminClient = createClient(SUPABASE_URL, SERVICE_KEY)

  // Rate limit por IP — defesa em profundidade. O token tem 256 bits de
  // entropia (força bruta inviável), mas o limite cobre flood genérico
  // desse endpoint público sem exigir nada além do que já é verificado.
  const clientIp = req.headers.get('cf-connecting-ip')
    ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? 'unknown'
  const { data: ipRateOk } = await adminClient.rpc('check_rate_limit', {
    p_key: `dsr:confirm:ip:${clientIp}`,
    p_max: 20,
    p_window_seconds: 60,
  })
  if (ipRateOk === false) {
    return htmlResponse(errorPage('Muitas solicitações. Aguarde um minuto e tente novamente.'), 429)
  }

  // Busca a solicitação pelo token
  const { data: request, error: fetchErr } = await adminClient
    .from('data_subject_requests')
    .select('id, email, expires_at, processed')
    .eq('token', token)
    .maybeSingle()

  if (fetchErr || !request) {
    return htmlResponse(errorPage('Token não encontrado.'), 404)
  }

  if (request.processed) {
    return htmlResponse(errorPage('Esta solicitação já foi processada anteriormente.'), 400)
  }

  if (new Date(request.expires_at) < new Date()) {
    return htmlResponse(errorPage('O link de confirmação expirou.'), 400)
  }

  const email: string = request.email

  // Anonimiza o lead em TODAS as organizações.
  // Preferimos anonimização a deleção para preservar integridade referencial
  // (campaign_recipients, leads_score_log, etc. referenciam leads.id).
  // Campos pessoais são substituídos por valores neutros; o registro
  // permanece como linha fantasma sem dados identificáveis.
  const { error: updateErr } = await adminClient
    .from('leads')
    .update({
      name: '[removido]',
      email: null,
      phone: null,
      company: null,
      linkedin_url: null,
      website: null,
      custom_data: null,
      custom_data_raw: null,
      notes: null,
      avatar_url: null,
      // Marca o status para que triggers não reprocessem este lead
      status: 'descadastrado',
      tags: [],
      updated_at: new Date().toISOString(),
    })
    .eq('email', email)

  if (updateErr) {
    console.error('[data-subject-request] erro ao anonimizar leads:', updateErr.message)
    return htmlResponse(errorPage('Erro interno ao processar a exclusão. Tente novamente.'), 500)
  }

  // Marca a solicitação como processada para impedir reprocessamento
  await adminClient
    .from('data_subject_requests')
    .update({ processed: true, processed_at: new Date().toISOString() })
    .eq('id', request.id)

  console.log(`[data-subject-request] dados anonimizados para: ${email.slice(0, 3)}***`)

  return htmlResponse(confirmationPage(email))
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS })

  const url = new URL(req.url)

  try {
    if (req.method === 'POST') return await handlePost(req)
    if (req.method === 'GET')  return await handleGet(req, url)

    return jsonResponse({ error: 'Método não permitido' }, 405)
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[data-subject-request] erro não tratado:', msg)
    return jsonResponse({ error: 'Erro interno' }, 500)
  }
})
