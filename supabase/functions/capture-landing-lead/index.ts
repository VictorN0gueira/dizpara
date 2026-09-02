// Edge Function: capture-landing-lead
// Pública (deploy com --no-verify-jwt) — chamada pelo formulário de contato
// no rodapé da Landing (src/features/landing/Landing.tsx).
//
// Recebe: POST { email: string, hp?: string }  (hp = campo honeypot)
// Ações:
//   1. Se hp vier preenchido, trata como bot: responde ok sem tocar em nada.
//   2. Valida formato do email.
//   3. Valida que o domínio do email tem registro MX real (não aceita
//      domínios inventados/digitados errado).
//   4. Rate limit por IP (10/min).
//   5. Upsert em landing_leads (sem resetar subscribed_newsletter/unsubscribed
//      se a pessoa já existia).
//   6. Envia e-mail de boas-vindas via SMTP Hostinger.
//
// Secrets necessários (mesmos já configurados pra subscribe-blog):
//   SMTP_USER, SMTP_PASSWORD, SMTP_HOST (opcional), SMTP_PORT (opcional)
//   LANDING_FROM_EMAIL (opcional, default noreply@vnone.com.br)

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import nodemailer from 'npm:nodemailer'
import { logError } from '../_shared/log-error.ts'
import { isValidEmailFormat } from './validation.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}

const SMTP_HOST  = Deno.env.get('LANDING_SMTP_HOST')     ?? Deno.env.get('SMTP_HOST')     ?? 'smtp.hostinger.com'
const SMTP_PORT  = parseInt(Deno.env.get('LANDING_SMTP_PORT') ?? Deno.env.get('SMTP_PORT') ?? '465', 10)
const SMTP_USER  = Deno.env.get('LANDING_SMTP_USER')     ?? Deno.env.get('SMTP_USER')     ?? ''
const SMTP_PASS  = Deno.env.get('LANDING_SMTP_PASSWORD') ?? Deno.env.get('SMTP_PASSWORD') ?? ''
const FROM_EMAIL = Deno.env.get('LANDING_FROM_EMAIL')    ?? 'noreply@vnone.com.br'
const FROM_NAME  = 'DizPara'

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

// Confere se o domínio do email tem registro MX real. Impura (I/O de DNS),
// não testada por unit test — coberta pela verificação ao vivo.
async function domainHasMx(email: string): Promise<boolean> {
  const domain = email.split('@')[1]
  if (!domain) return false
  try {
    const records = await Deno.resolveDns(domain, 'MX')
    return records.length > 0
  } catch {
    return false
  }
}

async function handleUnsubscribe(email: string): Promise<Response> {
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )
  try {
    await supabase.from('landing_leads').update({ unsubscribed: true }).eq('email', email)
  } catch (err) {
    // Sem isso, uma exceção aqui escapava do Deno.serve sem os headers de
    // CORS definidos abaixo, quebrando a chamada do navegador com erro de
    // CORS em vez de uma resposta tratável.
    await logError(supabase, { functionName: 'capture-landing-lead', error: err, context: { stage: 'unsubscribe' } })
    return json({ error: 'Erro ao processar descadastro' }, 500)
  }

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Descadastro confirmado — DizPara</title>
<style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f1f5f9}.card{background:#fff;border-radius:16px;box-shadow:0 2px 16px rgba(0,0,0,.08);padding:48px 40px;max-width:420px;text-align:center}h1{font-size:1.25rem;color:#0f172a;margin:0 0 12px}p{font-size:.875rem;color:#64748b;line-height:1.6;margin:0}</style>
</head>
<body><div class="card">
<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#16a34a" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="margin:0 auto 20px"><polyline points="20 6 9 17 4 12"/></svg>
<h1>Descadastro confirmado</h1>
<p>Você não receberá mais e-mails do DizPara neste endereço.</p>
</div></body></html>`
  return new Response(html, { status: 200, headers: { ...CORS, 'Content-Type': 'text/html; charset=utf-8' } })
}

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]!))
}

function welcomeHtml(email: string): string {
  const safeEmail = escHtml(email)
  const urlEmail  = encodeURIComponent(email)
  return `
<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f8f9ff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <div style="max-width:480px;margin:40px auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.07);">
    <div style="height:4px;background:linear-gradient(90deg,#0A0A93,#09C0E0,#BCE34F);"></div>
    <div style="padding:40px 32px;">
      <h1 style="margin:0 0 6px;font-size:22px;font-weight:800;color:#0A0A93;">DizPara</h1>
      <p style="margin:0 0 28px;font-size:13px;color:#888;">dizpara.com</p>

      <h2 style="margin:0 0 12px;font-size:18px;font-weight:700;color:#111;">Obrigado pelo interesse! 🎉</h2>
      <p style="margin:0 0 16px;font-size:15px;color:#444;line-height:1.6;">
        Recebemos seu contato em <strong style="color:#0A0A93;">${safeEmail}</strong>.
        O DizPara captura empresas direto do Google Maps e dispara campanhas
        personalizadas por e-mail e WhatsApp — sem planilhas, sem complicação.
      </p>
      <div style="margin:0 0 24px;">
        <a href="https://dizpara.com/auth?tab=signup"
           style="display:inline-block;background:linear-gradient(135deg,#0A0A93,#008BFE);color:#fff;
                  text-decoration:none;padding:12px 28px;border-radius:10px;font-weight:700;font-size:14px;">
          Criar conta →
        </a>
      </div>
      <p style="margin:0;font-size:13px;color:#888;line-height:1.6;">
        Ficou com alguma dúvida? Manda uma mensagem pra gente em
        <strong>contato@vnone.com.br</strong> ou pelo WhatsApp
        <strong>(81) 98445-1243</strong>.
      </p>
    </div>

    <div style="padding:20px 32px;border-top:1px solid #f0f0f0;background:#fafafa;">
      <p style="margin:0;font-size:12px;color:#aaa;line-height:1.6;">
        Não quer mais receber nossos e-mails?
        <a href="${Deno.env.get('PUBLIC_API_URL') ?? 'https://api.dizpara.com'}/functions/v1/capture-landing-lead?unsubscribe=${urlEmail}"
           style="color:#0A0A93;text-decoration:underline;">Clique aqui para se descadastrar</a>.
        <br>DizPara — VN One · CNPJ 62.924.262/0001-08
      </p>
    </div>
  </div>
</body>
</html>`
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  if (req.method === 'GET') {
    const url = new URL(req.url)
    const unsubEmail = (url.searchParams.get('unsubscribe') ?? '').trim().toLowerCase()
    if (!unsubEmail || !isValidEmailFormat(unsubEmail)) {
      return json({ error: 'Email inválido' }, 400)
    }
    return handleUnsubscribe(unsubEmail)
  }

  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  let email: string
  let honeypot: string
  try {
    const body = await req.json()
    email = (body.email ?? '').trim().toLowerCase()
    honeypot = (body.hp ?? '').trim()
  } catch {
    return json({ error: 'JSON inválido' }, 400)
  }

  // Honeypot preenchido = bot. Responde sucesso sem salvar nada nem
  // revelar que foi bloqueado (não dá sinal útil pro bot se adaptar).
  if (honeypot) {
    return json({ ok: true })
  }

  if (!email || !isValidEmailFormat(email)) {
    return json({ error: 'Email inválido' }, 400)
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // Rate limit por IP — endpoint público. Mesmo raciocínio do subscribe-blog:
  // sem isso, abuso spamma landing_leads E dispara e-mails de noreply@vnone.com.br
  // pra endereços aleatórios, manchando a reputação do domínio.
  const clientIp = req.headers.get('cf-connecting-ip')
    ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? 'unknown'
  const { data: rateOk, error: rateErr } = await supabase.rpc('check_rate_limit', {
    p_key: `landing_lead:${clientIp}`, p_max: 10, p_window_seconds: 60,
  })
  if (rateErr) {
    // Não bloqueia a captura por uma falha da própria checagem (fail-open
    // proposital, mesmo padrão de subscribe-blog) — mas loga, senão uma RPC
    // ausente/quebrada desativaria o rate limit pra sempre, silenciosamente.
    await logError(supabase, { functionName: 'capture-landing-lead', error: rateErr, context: { stage: 'rate-limit' } })
  }
  if (rateOk === false) {
    return json({ error: 'Muitas solicitações. Aguarde um minuto e tente novamente.' }, 429)
  }

  const hasMx = await domainHasMx(email)
  if (!hasMx) {
    return json({ error: 'O domínio deste e-mail não existe ou não recebe mensagens.' }, 400)
  }

  // Upsert só com `email` — em conflito, o UPDATE toca apenas a própria coluna
  // de conflito (no-op) e preserva subscribed_newsletter/unsubscribed/source já
  // gravados. Em INSERT novo, os defaults da migration 440 entram em vigor.
  // .select() devolve o valor final de `unsubscribed` (preservado ou default)
  // pra decidir se manda o e-mail — achado do code review final: sem isso, o
  // e-mail era reenviado até pra quem já tinha se descadastrado.
  const { data: leadRow, error: dbErr } = await supabase
    .from('landing_leads')
    .upsert(
      { email },
      { onConflict: 'email', ignoreDuplicates: false },
    )
    .select('unsubscribed')
    .single()

  if (dbErr) {
    console.error('[capture-landing-lead] db error:', dbErr.message)
    return json({ error: 'Erro interno ao registrar contato' }, 500)
  }

  if (leadRow?.unsubscribed) {
    console.log('[capture-landing-lead] e-mail já descadastrado, pulando envio')
    return json({ ok: true })
  }

  if (SMTP_USER && SMTP_PASS) {
    try {
      const transporter = nodemailer.createTransport({
        host: SMTP_HOST,
        port: SMTP_PORT,
        secure: SMTP_PORT === 465,
        auth: { user: SMTP_USER, pass: SMTP_PASS },
        tls: { rejectUnauthorized: true },
        connectionTimeout: 15000,
        greetingTimeout: 15000,
      })

      await transporter.sendMail({
        from: `"${FROM_NAME}" <${FROM_EMAIL}>`,
        to: email,
        subject: 'Obrigado pelo interesse no DizPara! 🎉',
        html: welcomeHtml(email),
      })

      console.log('[capture-landing-lead] boas-vindas enviado')
    } catch (smtpErr) {
      // Não falha a captura por erro de email — lead já está salvo
      await logError(supabase, { functionName: 'capture-landing-lead', error: smtpErr })
      console.error('[capture-landing-lead] smtp error:', smtpErr instanceof Error ? smtpErr.message : smtpErr)
    }
  } else {
    console.warn('[capture-landing-lead] SMTP não configurado — email pulado')
  }

  return json({ ok: true })
})
