// send-terms-notice — aviso por e-mail de mudança dos Termos/Política (seção 10 da Política: 30 dias antes da vigência).
//
// Só server-to-server (X-Internal-Token, falha fechada) — NÃO é chamada pelo navegador. O fluxo e as regras estão em
// `_shared/terms-notice-run.ts` (testado sem rede); aqui só ligamos Supabase e o send-transactional-email.
//   dry_run: true            -> só conta e mostra e-mails MASCARADOS (nada é enviado nem gravado)
//   test_recipient: "a@b.c"  -> UMA mensagem rotulada [TESTE] a esse endereço (nada é gravado, nenhum usuário real é tocado)
//   (nenhum dos dois)        -> envio real; exige TERMS_NOTICE_TEXT_APPROVED=yes (o texto do e-mail precisa de advogado humano)
// Uma chamada processa até ~50 s; se sobrar gente, `pending` > 0 e uma nova chamada continua de onde parou.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { logError } from '../_shared/log-error.ts'
import { checkApprovedRelease, parseNoticeRequest, runNotice, runTestSend, type NoticeDeps, type NoticeRequest } from '../_shared/terms-notice-run.ts'

const FN = 'send-terms-notice'
const USERS_LIMIT = 1000
const STALE_CLAIM_MS = 10 * 60 * 1000
const EMAIL_FETCH_TIMEOUT_MS = 20_000

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

// deno-lint-ignore no-explicit-any
function buildDeps(supabase: any, req: NoticeRequest): NoticeDeps {
  const url = Deno.env.get('SUPABASE_URL')!
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const internalToken = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
  return {
    async listUsers() {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, name, terms_version, email_marketing_opt_in')
        .not('terms_version', 'is', null)
        .order('created_at', { ascending: true })
        .limit(USERS_LIMIT + 1)
      if (error) throw new Error(`profiles: ${error.message}`)
      const rows = data ?? []
      return { users: rows.slice(0, USERS_LIMIT), truncated: rows.length > USERS_LIMIT }
    },
    async notifiedUserIds() {
      const { data, error } = await supabase
        .from('terms_notices')
        .select('user_id')
        .eq('version', req.version)
        .in('status', ['sending', 'sent'])
      if (error) throw new Error(`terms_notices: ${error.message}`)
      return new Set<string>((data ?? []).map((r: { user_id: string }) => r.user_id))
    },
    // Erro do auth LANÇA (falha passageira); `null` só quando a conta realmente não tem e-mail. O fluxo trata cada caso de um jeito.
    async getEmail(userId) {
      const { data, error } = await supabase.auth.admin.getUserById(userId)
      if (error) throw new Error(`auth.admin.getUserById: ${error.message}`)
      return data?.user?.email ?? null
    },
    async listStaleReservations() {
      const { data, error } = await supabase
        .from('terms_notices')
        .select('user_id, sent_at')
        .eq('version', req.version)
        .eq('status', 'sending')
        .lt('sent_at', new Date(Date.now() - STALE_CLAIM_MS).toISOString())
      if (error) throw new Error(`terms_notices (reservas vencidas): ${error.message}`)
      return (data ?? []).map((r: { user_id: string; sent_at: string }) => ({ userId: r.user_id, reservedAt: r.sent_at }))
    },
    async countSending() {
      const { count, error } = await supabase
        .from('terms_notices')
        .select('id', { count: 'exact', head: true })
        .eq('version', req.version)
        .eq('status', 'sending')
      if (error) throw new Error(`terms_notices (contagem de sending): ${error.message}`)
      return count ?? 0
    },
    // O e-mail saiu? O send-transactional-email grava cada envio aceito pelo SMTP em transactional_send_log (destinatário + hora).
    // Só vale envio REAL desta versão: o [TESTE] (is_test) e o de outra versão não contam como entrega. Erro (auth ou log) LANÇA:
    // "não sei" nunca vira "não saiu", senão a liberação reenviaria no escuro.
    async wasDelivered(userId, reservedAt) {
      const { data: auth, error: authError } = await supabase.auth.admin.getUserById(userId)
      if (authError) throw new Error(`auth.admin.getUserById: ${authError.message}`)
      const email = auth?.user?.email
      if (!email) return false
      const { data, error } = await supabase
        .from('transactional_send_log')
        .select('id')
        .eq('channel', 'email')
        .eq('send_type', 'terms_update_notice')
        .eq('status', 'sent')
        .eq('recipient', email)
        .eq('metadata->>is_test', 'false')
        .eq('metadata->>notice_version', req.version)
        .gte('created_at', reservedAt)
        .limit(1)
      if (error) throw new Error(`transactional_send_log: ${error.message}`)
      return (data ?? []).length > 0
    },
    async claim(userId) {
      const { error } = await supabase.from('terms_notices').insert({
        user_id: userId, version: req.version, effective_at: req.effectiveAt, status: 'sending',
      })
      if (!error) return 'claimed'
      if (error.code === '23505') return 'already'
      throw new Error(`terms_notices insert: ${error.message}`)
    },
    async send({ to, name, isTest }) {
      try {
        const res = await fetch(`${url}/functions/v1/send-transactional-email`, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${serviceKey}`, 'X-Internal-Token': internalToken, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'terms_update_notice', to_email: to, user_name: name,
            effective_at: req.effectiveAt, changes: req.changes, is_test: isTest, notice_version: req.version,
          }),
          signal: AbortSignal.timeout(EMAIL_FETCH_TIMEOUT_MS),
        })
        const body = await res.json().catch(() => ({}))
        // 5xx SEM o JSON da propria funcao (Kong/runtime cortando) pode ser DEPOIS de o SMTP aceitar: ambiguo. Com `ok:false` da funcao
        // (ela ja gravou failed no log) ou 4xx, e recusa definitiva.
        if (!res.ok) {
          return { ok: false as const, error: `HTTP ${res.status}: ${String(body?.error ?? '').slice(0, 200)}`, ambiguous: res.status >= 500 && body?.ok !== false }
        }
        return { ok: true as const, messageId: (body?.message_id as string | undefined) ?? null }
      } catch (e) {
        // timeout (AbortSignal) ou conexao caida: o e-mail pode ter saido.
        return { ok: false as const, error: e instanceof Error ? e.message.slice(0, 200) : 'erro de rede', ambiguous: true }
      }
    },
    async finish(userId, result) {
      const patch = result.status === 'sent'
        ? { status: 'sent', message_id: result.messageId, sent_at: new Date().toISOString(), error: null }
        : { status: 'failed', error: result.error.slice(0, 500) }
      const { error } = await supabase
        .from('terms_notices').update(patch)
        .eq('user_id', userId).eq('version', req.version).eq('status', 'sending')
      if (error) console.error(`[${FN}] finish falhou (${result.status}): ${error.message}`)
    },
    nowMs: () => Date.now(),
  }
}

Deno.serve(async (httpReq) => {
  if (httpReq.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const expected = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
  const got = httpReq.headers.get('X-Internal-Token') ?? ''
  if (!expected || got !== expected) {
    console.warn(`[${FN}] token rejeitado (len=${got.length})`)
    return json({ error: 'Forbidden — server-to-server only' }, 403)
  }

  const url = Deno.env.get('SUPABASE_URL')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !serviceKey) return json({ error: 'Ambiente incompleto' }, 503)
  const supabase = createClient(url, serviceKey)

  // Falha FECHADA: o token é estático e compartilhado; sem confirmação do limite, não envia.
  const { data: rateOk } = await supabase.rpc('check_rate_limit', { p_key: FN, p_max: 20, p_window_seconds: 3600 })
  if (rateOk !== true) return json({ error: 'Rate limit' }, 429)

  let body: unknown
  try { body = await httpReq.json() } catch { return json({ error: 'JSON inválido' }, 400) }

  const parsed = parseNoticeRequest(body, Date.now())
  if (!parsed.ok) return json({ error: parsed.error }, parsed.status)
  const req = parsed.value

  try {
    const deps = buildDeps(supabase, req)
    if (req.testRecipient) {
      const r = await runTestSend(req, deps)
      // 503, nunca 502/504: o Cloudflare reescreve esses dois por HTML (regra do projeto, vale mesmo para chamada interna).
      return json(r, r.ok ? 200 : 503)
    }
    if (!req.dryRun && Deno.env.get('TERMS_NOTICE_TEXT_APPROVED') !== 'yes') {
      return json({ error: 'Texto do e-mail ainda não aprovado (defina TERMS_NOTICE_TEXT_APPROVED=yes depois da aprovação do advogado)' }, 412)
    }
    // Envio REAL só da versão e da vigência aprovadas no ambiente (evita 2ª onda por erro de digitação e e-mail com data errada).
    if (!req.dryRun) {
      const approved = checkApprovedRelease(req, {
        version: Deno.env.get('TERMS_NOTICE_VERSION'),
        effectiveAt: Deno.env.get('TERMS_NOTICE_EFFECTIVE_AT'),
      })
      if (!approved.ok) return json({ error: approved.error }, 412)
    }
    return json(await runNotice(req, deps))
  } catch (e) {
    await logError(supabase, { functionName: FN, error: e })
    return json({ error: 'Falha interna' }, 500)
  }
})
