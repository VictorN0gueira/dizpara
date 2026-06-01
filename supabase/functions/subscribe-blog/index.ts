// Edge Function: subscribe-blog
// Pública (deploy com --no-verify-jwt) — chamada pelo formulário de newsletter no Blog.
//
// Recebe: POST { email: string }
// Ações:
//   1. Valida o email
//   2. Salva em blog_subscribers (upsert — re-inscrição não gera erro)
//   3. Envia email de confirmação via SMTP (Hostinger)
//
// Secrets necessários (supabase secrets set):
//   BLOG_SMTP_USER     → noreply@vnone.com.br
//   BLOG_SMTP_PASSWORD → <senha>
//   BLOG_SMTP_HOST     → smtp.hostinger.com  (opcional, já é o default)
//   BLOG_SMTP_PORT     → 465                 (opcional, já é o default)
//   BLOG_FROM_EMAIL    → noreply@vnone.com.br (opcional)

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import nodemailer from 'npm:nodemailer'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const SMTP_HOST  = Deno.env.get('BLOG_SMTP_HOST')     ?? Deno.env.get('SMTP_HOST')     ?? 'smtp.hostinger.com'
const SMTP_PORT  = parseInt(Deno.env.get('BLOG_SMTP_PORT') ?? Deno.env.get('SMTP_PORT') ?? '465', 10)
const SMTP_USER  = Deno.env.get('BLOG_SMTP_USER')     ?? Deno.env.get('SMTP_USER')     ?? ''
const SMTP_PASS  = Deno.env.get('BLOG_SMTP_PASSWORD') ?? Deno.env.get('SMTP_PASSWORD') ?? ''
const FROM_EMAIL = Deno.env.get('BLOG_FROM_EMAIL')    ?? 'noreply@vnone.com.br'
const FROM_NAME  = 'Blog DizPara'

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  let email: string
  try {
    const body = await req.json()
    email = (body.email ?? '').trim().toLowerCase()
  } catch {
    return json({ error: 'JSON inválido' }, 400)
  }

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ error: 'Email inválido' }, 400)
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // Rate limit por IP — endpoint público. Sem isso, abuso spamma blog_subscribers E
  // dispara muitos e-mails de noreply@vnone.com.br pra endereços aleatórios, manchando
  // a reputação do domínio (que também envia os transacionais). 10/min por IP é folgado.
  const clientIp = req.headers.get('cf-connecting-ip')
    ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? 'unknown'
  const { data: rateOk } = await supabase.rpc('check_rate_limit', {
    p_key: `blog:${clientIp}`, p_max: 10, p_window_seconds: 60,
  })
  if (rateOk === false) {
    return json({ error: 'Muitas solicitações. Aguarde um minuto e tente novamente.' }, 429)
  }

  const { error: dbErr } = await supabase
    .from('blog_subscribers')
    .upsert(
      { email, subscribed_at: new Date().toISOString(), unsubscribed: false },
      { onConflict: 'email' },
    )

  if (dbErr) {
    console.error('[subscribe-blog] db error:', dbErr.message)
    return json({ error: 'Erro interno ao registrar inscrição' }, 500)
  }

  // Envia email de confirmação se SMTP configurado
  if (SMTP_USER && SMTP_PASS) {
    try {
      const transporter = nodemailer.createTransport({
        host: SMTP_HOST,
        port: SMTP_PORT,
        secure: SMTP_PORT === 465,
        auth: { user: SMTP_USER, pass: SMTP_PASS },
        tls: { rejectUnauthorized: false },
        connectionTimeout: 15000,
        greetingTimeout: 15000,
      })

      await transporter.sendMail({
        from: `"${FROM_NAME}" <${FROM_EMAIL}>`,
        to: email,
        subject: 'Você está inscrito no Blog DizPara ✅',
        html: confirmationHtml(email),
      })

      console.log('[subscribe-blog] confirmação enviada')
    } catch (smtpErr) {
      // Não falha a inscrição por erro de email — assinante já está salvo
      console.error('[subscribe-blog] smtp error:', smtpErr instanceof Error ? smtpErr.message : smtpErr)
    }
  } else {
    console.warn('[subscribe-blog] SMTP não configurado — email de confirmação pulado')
  }

  return json({ ok: true })
})

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]!))
}

function confirmationHtml(email: string): string {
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
      <h1 style="margin:0 0 6px;font-size:22px;font-weight:800;color:#0A0A93;">Blog DizPara</h1>
      <p style="margin:0 0 28px;font-size:13px;color:#888;">dizpara.com/blog</p>

      <h2 style="margin:0 0 12px;font-size:18px;font-weight:700;color:#111;">Inscrição confirmada! 🎉</h2>
      <p style="margin:0 0 16px;font-size:15px;color:#444;line-height:1.6;">
        Olá! Você está inscrito na newsletter do Blog DizPara com o e-mail
        <strong style="color:#0A0A93;">${safeEmail}</strong>.
      </p>
      <p style="margin:0 0 28px;font-size:15px;color:#444;line-height:1.6;">
        A partir de agora você receberá novos artigos sobre prospecção B2B,
        captura de leads do Google Maps, WhatsApp marketing e automação de vendas
        diretamente na sua caixa de entrada.
      </p>

      <a href="https://dizpara.com/blog"
         style="display:inline-block;background:linear-gradient(135deg,#0A0A93,#008BFE);color:#fff;
                text-decoration:none;padding:12px 28px;border-radius:10px;font-weight:700;font-size:14px;">
        Ver artigos publicados →
      </a>
    </div>

    <div style="padding:20px 32px;border-top:1px solid #f0f0f0;background:#fafafa;">
      <p style="margin:0;font-size:12px;color:#aaa;line-height:1.6;">
        Não quer mais receber nossos e-mails?
        <a href="mailto:contato@vnone.com.br?subject=Descadastro%20newsletter&body=Quero%20me%20descadastrar%3A%20${urlEmail}"
           style="color:#0A0A93;text-decoration:underline;">Clique aqui para se descadastrar</a>.
        <br>DizPara — ns.lab · CNPJ 62.924.262/0001-08
      </p>
    </div>
  </div>
</body>
</html>`
}
