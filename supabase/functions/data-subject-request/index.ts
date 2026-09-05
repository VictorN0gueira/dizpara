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

// Fase 4 da auditoria de veracidade/LGPD (2026-07-30): o fluxo só sabia fazer
// eliminação (Art. 18 IV). Cada tipo novo tem um título/corpo diferente na
// página de confirmação — o titular precisa saber qual ação de fato ocorreu.
type RequestType = 'erase' | 'rectify' | 'object' | 'revoke'

const CONFIRMATION_COPY: Record<RequestType, { title: string; body: (email: string) => string }> = {
  erase: {
    title: 'Dados excluídos com sucesso',
    body: email => `Os dados pessoais associados a <strong>${escapeHtml(email)}</strong> foram removidos das listas de todos os clientes DizPara.<br><br>Caso receba contatos futuros, utilize o link de descadastro presente em cada mensagem.`,
  },
  object: {
    title: 'Oposição registrada com sucesso',
    body: email => `Você não receberá mais contato dos clientes DizPara que tinham <strong>${escapeHtml(email)}</strong> em sua base — sua oposição ao tratamento foi registrada.`,
  },
  revoke: {
    title: 'Consentimento revogado com sucesso',
    body: email => `O consentimento associado a <strong>${escapeHtml(email)}</strong> foi revogado, e você não receberá mais contato com base nele.`,
  },
  rectify: {
    title: 'Solicitação de correção recebida',
    body: email => `Sua solicitação de correção de dados para <strong>${escapeHtml(email)}</strong> foi encaminhada ao responsável pelos seus dados, que fará a correção manualmente.`,
  },
}

function confirmationPage(email: string, type: RequestType): string {
  const copy = CONFIRMATION_COPY[type]
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${copy.title} — DizPara</title>
<style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f1f5f9}.card{background:#fff;border-radius:16px;box-shadow:0 2px 16px rgba(0,0,0,.08);padding:48px 40px;max-width:420px;text-align:center}h1{font-size:1.25rem;color:#0f172a;margin:0 0 12px}p{font-size:.875rem;color:#64748b;line-height:1.6;margin:0}</style>
</head>
<body><div class="card">
<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#16a34a" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="margin:0 auto 20px"><polyline points="20 6 9 17 4 12"/></svg>
<h1>${copy.title}</h1>
<p>${copy.body(email)}</p>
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

// Fase 4.2 da auditoria: normaliza telefone BR pro mesmo formato gravado em
// leads.phone (DDI 55 + DDD + número, só dígitos) — mesma lógica de
// submit-capture-form/index.ts, duplicada aqui por serem funções isoladas
// (Deno Deploy não compartilha módulo entre funções sem um import _shared).
function normalizePhoneBR(raw: string): string | null {
  const digits = raw.replace(/\D/g, '')
  if (!digits) return null
  if (/^55\d{10,11}$/.test(digits)) return digits
  if (digits.startsWith('0055') && digits.length >= 14) return digits.slice(2)
  if (digits.startsWith('0') && digits.length >= 11) return '55' + digits.slice(1)
  if (/^\d{10,11}$/.test(digits)) return '55' + digits
  return null
}

const REQUEST_TYPES: RequestType[] = ['erase', 'rectify', 'object', 'revoke']

async function handlePost(req: Request): Promise<Response> {
  let email: string
  let phone: string | null
  let requestType: RequestType
  let details: string | null
  try {
    const body = await req.json()
    email = (body?.email ?? '').trim().toLowerCase()
    phone = typeof body?.phone === 'string' ? normalizePhoneBR(body.phone) : null
    requestType = REQUEST_TYPES.includes(body?.request_type) ? body.request_type : 'erase'
    details = typeof body?.details === 'string' ? body.details.trim().slice(0, 1000) || null : null
  } catch {
    return jsonResponse({ error: 'Body JSON inválido' }, 400)
  }

  // Validação básica de formato de e-mail — continua obrigatório mesmo quando
  // o titular também informa telefone: é o único jeito de entregar o link de
  // confirmação (nenhum canal de WhatsApp genérico, não-ligado a uma org
  // específica, existe pra confirmar por telefone). Exclui também `,` e `)`
  // — Ultimate Code Review 4.1: eram os metacaracteres que permitiam escapar
  // do `.or()` usado no handleGet (removido abaixo, mas a validação fica
  // como defesa em profundidade pros outros usos do e-mail nesta function).
  if (!email || !/^[^\s@<>",)]+@[^\s@<>",)]+\.[^\s@<>",)]+$/.test(email)) {
    return jsonResponse({ error: 'E-mail inválido' }, 400)
  }
  if (requestType === 'rectify' && !details) {
    return jsonResponse({ error: 'Descreva o que precisa ser corrigido' }, 400)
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
    .insert({ email, phone, token, expires_at: expiresAt, processed: false, request_type: requestType, details })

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
      request_type: requestType,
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
    .select('id, email, phone, expires_at, processed, request_type, details')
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
  const phone: string | null = request.phone
  const requestType: RequestType = (request.request_type as RequestType) ?? 'erase'

  // Ultimate Code Review 4.1: a versão anterior interpolava email/phone num
  // único `.or(email.eq.X,phone.eq.Y)` — dois problemas. (1) injeção de
  // filtro: `,`/`)` no e-mail escapavam a sintaxe do `.or()` do PostgREST.
  // (2) mais grave: o token de confirmação só prova posse do e-mail, nunca
  // do telefone — um atacante podia submeter o PRÓPRIO e-mail (recebe e
  // confirma o link normalmente) junto com o TELEFONE de um estranho, e o
  // `.or()` apagava/anonimizava qualquer lead cujo telefone batesse, em
  // qualquer org, sem o titular real daquele telefone ter pedido nada.
  //
  // Fix: duas buscas separadas (sem interpolação em filtro nenhuma — `.eq()`
  // do supabase-js é parametrizado). Match por e-mail é sempre aceito (é o
  // único identificador cuja posse foi de fato confirmada pelo clique no
  // link). Match por telefone só é aceito quando o lead correspondente NÃO
  // tem e-mail próprio (o caso legítimo documentado abaixo: lead raspado do
  // Maps só com telefone) — um lead com email+phone só é alcançável pelo
  // e-mail que o titular de fato confirmou.
  const { data: emailLeads, error: emailFindErr } = await adminClient
    .from('leads').select('id, org_id').eq('email', email)

  let phoneLeads: { id: string; org_id: string }[] = []
  let phoneFindErr = null
  if (phone) {
    const phoneRes = await adminClient
      .from('leads').select('id, org_id, email').eq('phone', phone)
    phoneFindErr = phoneRes.error
    phoneLeads = (phoneRes.data ?? []).filter(l => !l.email)
  }

  const findErr = emailFindErr ?? phoneFindErr
  if (findErr) {
    console.error('[data-subject-request] erro ao buscar leads:', findErr.message)
    await adminClient.from('data_subject_requests').update({
      processed: true, processed_at: new Date().toISOString(), error: findErr.message,
    }).eq('id', request.id)
    return htmlResponse(errorPage('Erro interno ao processar a solicitação. Tente novamente.'), 500)
  }

  const matchingLeads = [
    ...(emailLeads ?? []),
    ...phoneLeads.filter(pl => !(emailLeads ?? []).some(el => el.id === pl.id)),
  ]

  // Fase 4.1 da auditoria: o fluxo só sabia eliminar (Art. 18 IV). object/revoke
  // chamam a RPC correspondente por lead encontrado (mesmo padrão de
  // ownership-check de erase_lead_data). rectify não muda dado automaticamente
  // (não há como o titular indicar QUAIS campos corrigir por este canal
  // anônimo) — em vez disso, notifica o responsável pela org com o texto
  // livre que o titular forneceu, pra correção manual.
  let affectedCount = 0
  const rpcErrors: string[] = []

  if (requestType === 'rectify') {
    const orgIds = [...new Set((matchingLeads ?? []).map(l => l.org_id))]
    for (const orgId of orgIds) {
      const { error: notifyErr } = await adminClient.from('notifications').insert({
        org_id: orgId,
        title: 'Solicitação de correção de dados (LGPD Art. 18, III)',
        body: `O titular ${email} solicitou correção dos seus dados: "${request.details ?? '(sem detalhes)'}"`,
        type: 'warning',
        link: '/leads',
      })
      if (notifyErr) { rpcErrors.push(`org ${orgId}: ${notifyErr.message}`); continue }
      await adminClient.rpc('log_org_event', {
        p_org_id: orgId, p_actor_id: null, p_event_type: 'lgpd_rectification_requested',
        p_entity_name: email, p_metadata: { details: request.details },
      })
      affectedCount++
    }
  } else {
    const rpcName = requestType === 'erase' ? 'erase_lead_data'
      : requestType === 'object' ? 'object_to_lead_processing'
      : 'revoke_lead_consent'
    // Achado (Fase 6 da mega-auditoria): erase/object/revoke nunca geravam
    // log_org_event, diferente de rectify (acima) — o dono da org não tinha
    // rastro nenhum de por que um lead sumiu/foi desinscrito via LGPD.
    const eventType = requestType === 'erase' ? 'lgpd_erasure_processed'
      : requestType === 'object' ? 'lgpd_objection_processed'
      : 'lgpd_consent_revoked'
    for (const lead of matchingLeads ?? []) {
      const { data: result, error: rpcErr } = await adminClient.rpc(rpcName, {
        p_lead_id: lead.id,
        p_requesting_org_id: lead.org_id,
      })
      if (rpcErr) {
        // Erro de infra (RPC não executou) — falha real, registrada abaixo.
        rpcErrors.push(`${lead.id}: ${rpcErr.message}`)
        continue
      }
      // ok:false é esperado (ex.: lead já apagado antes) — não é falha, só no-op.
      if ((result as { ok?: boolean } | null)?.ok) {
        affectedCount++
        await adminClient.rpc('log_org_event', {
          p_org_id: lead.org_id, p_actor_id: null, p_event_type: eventType,
          p_entity_name: email, p_metadata: { lead_id: lead.id },
        })
      }
    }
  }

  // Marca a solicitação como processada SEMPRE — sucesso ou falha — pra nunca
  // mais deixar um token "nem processado, sem rastro do que aconteceu"
  // (achado real da Fase 3.1: o fluxo anterior falhava em 100% das chamadas
  // e o token ficava processed=false pra sempre, indistinguível de "usuário
  // nunca clicou"). `leads_erased_count` é reaproveitada pros outros 3 tipos
  // como "quantos leads/orgs foram afetados" — nome da coluna ficou datado,
  // mas criar uma nova só pra isso não justificaria o churn de schema.
  await adminClient.from('data_subject_requests').update({
    processed: true,
    processed_at: new Date().toISOString(),
    leads_erased_count: affectedCount,
    error: rpcErrors.length > 0 ? rpcErrors.join('; ').slice(0, 2000) : null,
  }).eq('id', request.id)

  if (rpcErrors.length > 0) {
    console.error(`[data-subject-request] falha ao processar (${requestType}) ${rpcErrors.length} item(ns) para ${email.slice(0, 3)}***:`, rpcErrors.join('; '))
  }
  console.log(`[data-subject-request] (${requestType}) ${affectedCount} item(ns) afetados para: ${email.slice(0, 3)}***`)

  return htmlResponse(confirmationPage(email, requestType))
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
