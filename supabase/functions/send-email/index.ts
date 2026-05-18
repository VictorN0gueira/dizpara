import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import nodemailer from 'npm:nodemailer'
import { Buffer } from 'node:buffer'
import { classifyEmailError } from '../_shared/send-errors.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const BATCH_SIZE = 50
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!

// Detecta erros de limite de envio do provedor SMTP (diário/semanal/mensal).
// Cobre respostas comuns de Gmail, Outlook, Hostinger, etc.
function isRateLimitError(msg: string): boolean {
  return /limit|limite|quota|exceed|too many|throttl|5\.4\.5|4\.2\.2/i.test(msg)
}

function scheduleNextBatch(campaign_id: string) {
  fetch(`${SUPABASE_URL}/functions/v1/send-email`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${SERVICE_KEY}`,
    },
    body: JSON.stringify({ campaign_id }),
  }).catch(() => {})
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  // ─── Autenticação: aceita SERVICE_KEY (interno) ou JWT de usuário ─────────
  const authHeader = req.headers.get('Authorization')
  if (!authHeader) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)

  const token = authHeader.replace('Bearer ', '')
  let callerOrgId: string | null = null

  if (token !== SERVICE_KEY) {
    const anonClient = createClient(SUPABASE_URL, ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    })
    const { data: { user }, error: authErr } = await anonClient.auth.getUser()
    if (authErr || !user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }
    const { data: profile } = await supabase
      .from('profiles').select('org_id').eq('id', user.id).single()
    if (!profile) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }
    callerOrgId = profile.org_id
  }

  const { campaign_id } = await req.json()
  if (!campaign_id) {
    return new Response(JSON.stringify({ error: 'campaign_id required' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const { data: campaign } = await supabase
    .from('campaigns')
    .select('*, email_configs(*)')
    .eq('id', campaign_id)
    .single()

  if (!campaign || campaign.channel !== 'email') {
    return new Response(JSON.stringify({ error: 'Campanha não encontrada' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Verificar que a campanha pertence ao org do chamador (para chamadas via JWT de usuário)
  if (callerOrgId !== null && campaign.org_id !== callerOrgId) {
    return new Response(JSON.stringify({ error: 'Campanha não encontrada' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const config = campaign.email_configs
  if (!config) {
    return new Response(JSON.stringify({ error: 'No email config linked to campaign' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Media fields
  const mediaUrl = (campaign as Record<string, unknown>).media_url as string | null ?? null
  const mediaType = (campaign as Record<string, unknown>).media_type as string | null ?? null

  // Pre-fetch media for attachment (avoids re-fetching per recipient)
  let attachmentBuffer: Uint8Array | null = null
  let attachmentFilename = 'anexo'
  let attachmentMime = 'application/octet-stream'

  if (mediaUrl) {
    try {
      const res = await fetch(mediaUrl)
      if (res.ok) {
        const arr = await res.arrayBuffer()
        attachmentBuffer = new Uint8Array(arr)
        attachmentMime = res.headers.get('content-type') ?? 'application/octet-stream'
        // Derive filename from URL
        const urlParts = mediaUrl.split('/')
        attachmentFilename = urlParts[urlParts.length - 1].split('?')[0] || 'anexo'
      }
    } catch {
      // Non-fatal: send email without attachment if fetch fails
    }
  }

  // Pausa cooperativa: se o status atual da campanha for 'pausada', interrompe
  // imediatamente sem mexer em status (admin pausou). started_at já foi setado
  // na primeira chamada — mantemos.
  const currentStatus = campaign.status as string
  if (currentStatus === 'pausada') {
    return new Response(JSON.stringify({ sent: 0, paused: true, message: 'Campanha pausada' }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  if (currentStatus === 'concluida' || currentStatus === 'erro') {
    return new Response(JSON.stringify({ sent: 0, message: `Campanha ${currentStatus}` }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Marca como 'enviando' apenas se ainda não estava (preserva started_at original
  // pra que retomadas não sobrescrevam o início real da campanha).
  if (currentStatus !== 'enviando') {
    await supabase.from('campaigns').update({
      status: 'enviando',
      started_at: campaign.started_at ?? new Date().toISOString(),
    }).eq('id', campaign_id)
  }

  const { data: recipients } = await supabase
    .from('campaign_recipients')
    .select('id, lead_id, leads(name, email, phone, city, category)')
    .eq('campaign_id', campaign_id)
    .eq('status', 'pendente')
    .limit(BATCH_SIZE)

  if (!recipients || recipients.length === 0) {
    await supabase.from('campaigns').update({ status: 'concluida', completed_at: new Date().toISOString() }).eq('id', campaign_id)
    return new Response(JSON.stringify({ sent: 0, message: 'No pending recipients' }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  let sent = 0
  let failed = 0
  let rateLimited = false

  for (const recipient of recipients) {
    const lead = recipient.leads as {
      name: string; email: string | null; phone?: string; city?: string; category?: string
    } | null

    if (!lead?.email) {
      await supabase.from('campaign_recipients').update({
        status: 'falhou',
        error_msg: 'Lead não tem e-mail cadastrado.',
        error_kind: 'missing_email',
      }).eq('id', recipient.id)
      failed++
      continue
    }

    try {
      const now = new Date()
      // Escapa $ porque .replace() trata $$, $&, $1 etc. como padrões especiais no replacement
      const esc = (s: string | null | undefined): string => (s ?? '').replace(/\$/g, '$$$$')
      const body = (campaign.body_text ?? '')
        .replace(/\{nome\}/g, esc(lead.name))
        .replace(/\{email\}/g, esc(lead.email))
        .replace(/\{telefone\}/g, esc(lead.phone))
        .replace(/\{cidade\}/g, esc(lead.city))
        .replace(/\{empresa\}/g, esc(lead.category))
        .replace(/\{data\}/g, now.toLocaleDateString('pt-BR'))
        .replace(/\{hora\}/g, now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }))

      await sendSmtp({
        host: config.smtp_host,
        port: config.smtp_port ?? 587,
        user: config.smtp_user,
        password: config.smtp_password,
        from: `${config.from_name} <${config.from_email}>`,
        to: lead.email,
        subject: campaign.subject ?? '(sem assunto)',
        text: body,
        attachment: attachmentBuffer
          ? { buffer: attachmentBuffer, filename: attachmentFilename, contentType: attachmentMime }
          : null,
      })

      await supabase.from('campaign_recipients').update({
        status: 'enviado',
        sent_at: new Date().toISOString(),
      }).eq('id', recipient.id)
      sent++
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err)
      if (isRateLimitError(rawMsg)) {
        // Limite de envio do provedor atingido — os próximos também falhariam
        rateLimited = true
        await supabase.from('campaign_recipients').update({
          status: 'falhou',
          error_msg: 'Limite de envios da conta SMTP atingido — o provedor recusou o envio.',
          error_kind: 'rate_limited',
        }).eq('id', recipient.id)
        failed++
        break
      }
      const classified = classifyEmailError(rawMsg)
      await supabase.from('campaign_recipients').update({
        status: 'falhou',
        error_msg: classified.message,
        error_kind: classified.kind,
      }).eq('id', recipient.id)
      failed++
    }

    await new Promise(r => setTimeout(r, 200))
  }

  // Limite de envio atingido → pausa a campanha e avisa o usuário
  if (rateLimited) {
    await supabase.from('campaigns').update({ status: 'pausada' }).eq('id', campaign_id)
    await supabase.from('notifications').insert({
      org_id: campaign.org_id,
      title: `Campanha "${campaign.name}" pausada — limite de e-mail atingido`,
      body: 'O provedor de e-mail recusou novos envios: o limite de envios da sua conta SMTP foi atingido (diário, semanal ou mensal). A campanha foi pausada automaticamente. Aguarde a renovação do limite pelo provedor ou conecte outra conta de e-mail em Conexões.',
      type: 'warning',
      link: `/campaigns/${campaign_id}`,
    })
    return new Response(JSON.stringify({ sent, failed, rateLimited: true }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const { count } = await supabase
    .from('campaign_recipients')
    .select('*', { count: 'exact', head: true })
    .eq('campaign_id', campaign_id)
    .eq('status', 'pendente')

  if (!count || count === 0) {
    await supabase.from('campaigns').update({
      status: 'concluida',
      completed_at: new Date().toISOString(),
    }).eq('id', campaign_id)
  } else {
    // More recipients pending — chain next batch invocation
    scheduleNextBatch(campaign_id)
  }

  return new Response(JSON.stringify({ sent, failed, remaining: count ?? 0 }), {
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
})

async function sendSmtp(opts: {
  host: string
  port: number
  user: string
  password: string
  from: string
  to: string
  subject: string
  text: string
  attachment: { buffer: Uint8Array; filename: string; contentType: string } | null
}) {
  const transporter = nodemailer.createTransport({
    host: opts.host,
    port: opts.port,
    secure: opts.port === 465,
    auth: { user: opts.user, pass: opts.password },
    tls: { rejectUnauthorized: false },
    connectionTimeout: 15000,
    greetingTimeout: 10000,
  })

  const mailOptions: Record<string, unknown> = {
    from: opts.from,
    to: opts.to,
    subject: opts.subject,
    text: opts.text,
  }

  if (opts.attachment) {
    mailOptions.attachments = [{
      filename: opts.attachment.filename,
      content: Buffer.from(opts.attachment.buffer),
      contentType: opts.attachment.contentType,
    }]
  }

  await transporter.sendMail(mailOptions)
}
