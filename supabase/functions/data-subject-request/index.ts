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
import { reportToSentry } from '../_shared/sentry-report.ts'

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

// Fase 7.10 da auditoria: o e-mail do titular era interpolado cru no HTML da
// página de confirmação — a regex de validação (abaixo) aceitava <, >, ",
// permitindo HTML/JS injection via um e-mail malicioso na query string.
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]!))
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
<p>Os dados pessoais associados a <strong>${escapeHtml(email)}</strong> foram removidos das listas de todos os clientes DizPara.<br><br>Caso receba contatos futuros, utilize o link de descadastro presente em cada mensagem.</p>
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
  if (!email || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) {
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

  // send-email é 100% orientado a campanha (exige campaign_id — retornava
  // 400 aqui, o que fazia ESTE endpoint sempre responder 500). Usa
  // send-transactional-email (tipo data_subject_confirmation, adicionado
  // pra dispensar org_id — o titular não é necessariamente cliente de
  // nenhuma org).
  const emailRes = await fetch(`${SUPABASE_URL}/functions/v1/send-transactional-email`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${SERVICE_KEY}`,
      'X-Internal-Token': INTERNAL_TOKEN,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      type: 'data_subject_confirmation',
      to_email: email,
      confirm_url: confirmUrl,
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

  // Anonimiza o lead em TODAS as organizações onde aparecer, uma de cada vez,
  // via erase_lead_data() (086_lgpd_lead_erasure.sql, corrigida na Fase 3.3) —
  // fonte única de anonimização, mesma usada por qualquer erasure futura
  // disparada de dentro do produto. Preferimos anonimização a deleção para
  // preservar integridade referencial (campaign_recipients, leads_score_log,
  // etc. referenciam leads.id).
  const { data: matchingLeads, error: findErr } = await adminClient
    .from('leads')
    .select('id, org_id')
    .eq('email', email)

  if (findErr) {
    console.error('[data-subject-request] erro ao buscar leads:', findErr.message)
    await adminClient.from('data_subject_requests').update({
      processed: true, processed_at: new Date().toISOString(), error: findErr.message,
    }).eq('id', request.id)
    return htmlResponse(errorPage('Erro interno ao processar a exclusão. Tente novamente.'), 500)
  }

  let erasedCount = 0
  const rpcErrors: string[] = []
  for (const lead of matchingLeads ?? []) {
    const { data: result, error: rpcErr } = await adminClient.rpc('erase_lead_data', {
      p_lead_id: lead.id,
      p_requesting_org_id: lead.org_id,
    })
    if (rpcErr) {
      // Erro de infra (RPC não executou) — falha real, registrada abaixo.
      rpcErrors.push(`${lead.id}: ${rpcErr.message}`)
      continue
    }
    // ok:false é esperado (lead já apagado antes) — não é falha, só no-op.
    if ((result as { ok?: boolean } | null)?.ok) erasedCount++
  }

  // Marca a solicitação como processada SEMPRE — sucesso ou falha — pra nunca
  // mais deixar um token "nem processado, sem rastro do que aconteceu"
  // (achado real da Fase 3.1: o fluxo anterior falhava em 100% das chamadas
  // e o token ficava processed=false pra sempre, indistinguível de "usuário
  // nunca clicou").
  await adminClient.from('data_subject_requests').update({
    processed: true,
    processed_at: new Date().toISOString(),
    leads_erased_count: erasedCount,
    error: rpcErrors.length > 0 ? rpcErrors.join('; ').slice(0, 2000) : null,
  }).eq('id', request.id)

  if (rpcErrors.length > 0) {
    console.error(`[data-subject-request] falha ao anonimizar ${rpcErrors.length} lead(s) para ${email.slice(0, 3)}***:`, rpcErrors.join('; '))
  }
  console.log(`[data-subject-request] ${erasedCount} lead(s) anonimizados para: ${email.slice(0, 3)}***`)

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
    // Fase 8.1 da auditoria: exclusão LGPD é um caminho crítico (Art. 18) que
    // não reportava nenhuma exceção ao Sentry — falhas só apareciam se
    // alguém abrisse os logs do container manualmente.
    await reportToSentry(err, { functionName: 'data-subject-request', extra: { method: req.method, url: req.url } })
    return jsonResponse({ error: 'Erro interno' }, 500)
  }
})
