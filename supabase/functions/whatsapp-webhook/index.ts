import { createClient, SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { reportToSentry } from '../_shared/sentry-report.ts'
import { detectOptOutSignal } from '../_shared/optOutDetection.ts'
import { checkAndConsumeAiQuota } from '../_shared/aiQuota.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const SUPABASE_URL = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const INTERNAL_FUNCTION_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
const WEBHOOK_SECRET = Deno.env.get('EVOLUTION_WEBHOOK_SECRET') ?? Deno.env.get('EVOLUTION_API_KEY') ?? ''
const EVO_URL = (Deno.env.get('EVOLUTION_API_URL') ?? 'https://api-evolution-api.d1bqam.easypanel.host').replace(/\/$/, '')
const EVO_KEY = Deno.env.get('EVOLUTION_API_KEY') ?? ''
const OPENAI_API_KEY = Deno.env.get('OPENAI_API_KEY') ?? ''

interface EvoMessageKey {
  id: string
  remoteJid: string
  fromMe: boolean
}

interface EvoAudioMessage {
  url?: string
  mimetype?: string
  seconds?: number
  ptt?: boolean
  base64?: string // presente se webhookBase64=true na instância
}

interface EvoMessage {
  key: EvoMessageKey
  message?: {
    conversation?: string
    extendedTextMessage?: { text: string }
    imageMessage?: { caption?: string }
    videoMessage?: { caption?: string }
    documentMessage?: { title?: string }
    audioMessage?: EvoAudioMessage
    pttMessage?: EvoAudioMessage
  }
  pushName?: string
  messageTimestamp?: number
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') {
    return new Response('Method not allowed', { status: 405, headers: CORS })
  }

  // Validar segredo do webhook enviado pela Evolution API.
  // Fail-closed: se o segredo não estiver configurado, recusa TODA requisição.
  // Configure EVOLUTION_WEBHOOK_SECRET no painel do Supabase → Edge Functions → Secrets.
  // No painel da Evolution API, inclua o token na URL do webhook: ?token=<segredo>.
  if (!WEBHOOK_SECRET) {
    console.error('[whatsapp-webhook] EVOLUTION_WEBHOOK_SECRET não configurado — recusando requisição. Configure o segredo no painel do Supabase.')
    return new Response('Service misconfigured', { status: 503, headers: CORS })
  }

  // Fail-closed: quando WEBHOOK_SECRET está configurado, TODA requisição deve
  // apresentar a credencial correta. Sem essa correção, uma requisição sem token
  // nenhum bypassa completamente a verificação (o if(hasCredential) era ignorado).
  const urlToken = new URL(req.url).searchParams.get('token') ?? ''
  const incomingKey = req.headers.get('apikey') ?? req.headers.get('x-api-key') ?? ''
  const isAuthorized = incomingKey === WEBHOOK_SECRET || urlToken === WEBHOOK_SECRET
  if (!isAuthorized) {
    console.error('[whatsapp-webhook] AUTH FAIL — credencial ausente ou inválida.')
    return new Response('Unauthorized', { status: 401, headers: CORS })
  }

  try {
    const payload = await req.json()
    const { event, instance: instanceName, data } = payload

    if (!event || !instanceName) {
      return new Response('Invalid payload', { status: 400, headers: CORS })
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

    // Resolve instance_name → row
    const { data: instanceRow } = await supabase
      .from('whatsapp_instances')
      .select('id, org_id, status')
      .eq('instance_name', instanceName)
      .maybeSingle()

    if (!instanceRow) {
      // Instância desconhecida — ignora (pode ser de outro tenant)
      console.warn(`[whatsapp-webhook] instância '${instanceName}' não encontrada no banco — webhook ignorado. Verifique se a instância está cadastrada em whatsapp_instances.`)
      return new Response(JSON.stringify({ ok: true }), {
        headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    const { id: instanceId, org_id } = instanceRow

    // Rate limit: 120 requests/minuto por instância — fail-closed: RPC falha = bloqueia
    const { data: rateOk, error: rateErr } = await supabase.rpc('check_webhook_rate_limit', {
      p_instance_id: instanceId,
      p_limit: 120,
    })
    if (rateErr) {
      console.error(`[whatsapp-webhook] rate limit RPC erro — instance=${instanceId}:`, rateErr.message)
      return new Response(JSON.stringify({ ok: true, rate_limited: true }), {
        headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }
    if (rateOk === false) {
      console.warn(`[whatsapp-webhook] rate limit atingido — instance=${instanceId}`)
      return new Response(JSON.stringify({ ok: true, rate_limited: true }), {
        headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    // Normaliza: "messages.upsert" → "MESSAGES_UPSERT"
    const eventNorm = event.toUpperCase().replace(/\./g, '_')

    if (eventNorm === 'MESSAGES_UPSERT') {
      const messages: EvoMessage[] = Array.isArray(data) ? data : [data]
      await handleMessages(supabase, messages, instanceId, org_id, instanceName)
    } else if (eventNorm === 'CONNECTION_UPDATE') {
      await handleConnectionUpdate(supabase, instanceId, data)
    }

    return new Response(JSON.stringify({ ok: true }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    console.error('whatsapp-webhook error:', err)
    await reportToSentry(err, { functionName: 'whatsapp-webhook' })
    return new Response(JSON.stringify({ error: 'Erro interno' }), {
      status: 500,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})

// ── Mensagens recebidas → dispara automações ────────────────────────────────
async function handleMessages(
  supabase: ReturnType<typeof createClient>,
  messages: EvoMessage[],
  instanceId: string,
  org_id: string,
  instanceName: string,
) {
  for (const msg of messages) {
    const phone = normalizePhone(msg.key?.remoteJid ?? '')
    if (!phone) continue // ignora grupos

    // Dedup: ignora mensagem já processada (retry do Evolution API com mesmo messageId).
    // Se Evolution não enviar key.id (null), gera ID derivado de conteúdo para garantir
    // dedup mesmo com payloads malformados — evita consumir quota de IA 3x pela mesma msg.
    const rawExternalId = msg.key?.id ?? null
    // Fallback: hash SHA-256 do conteúdo completo — mais robusto que truncar 20 chars
    // (evita colisões entre mensagens simultâneas com o mesmo início de texto)
    let externalId: string
    if (rawExternalId) {
      externalId = rawExternalId
    } else {
      const raw = `${phone}_${msg.messageTimestamp ?? 0}_${extractBody(msg) ?? ''}`
      const hashBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))
      externalId = `fallback_${[...new Uint8Array(hashBuf)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32)}`
    }
    {
      const { data: dupCheck } = await supabase
        .from('whatsapp_messages')
        .select('id')
        .eq('org_id', org_id)
        .eq('external_id', externalId)
        .limit(1)
        .maybeSingle()
      if (dupCheck) {
        console.log(`[whatsapp-webhook] mensagem duplicada ignorada: external_id=${externalId}`)
        continue
      }
    }

    // Mensagens enviadas pela empresa (eco Evolution API) →
    // salva no histórico para o AI ter contexto completo, mas NÃO dispara automações.
    if (msg.key?.fromMe) {
      const rawBody = extractBody(msg)
      const body = (rawBody || '[mídia]').slice(0, 4000)
      const outboundLead = await findLead(supabase, phone, org_id)
      const leadId = outboundLead?.id ?? null
      if (leadId) {
        const sentAt = msg.messageTimestamp
          ? new Date(msg.messageTimestamp * 1000).toISOString()
          : new Date().toISOString()
        const { error: outErr } = await supabase.from('whatsapp_messages').insert({
          org_id,
          instance_id: instanceId,
          lead_id: leadId,
          phone,
          direction: 'outbound',
          body,
          external_id: externalId,
          status: 'delivered',   // válido: pending|delivered|read|failed
          sent_at: sentAt,
        })
        if (outErr) console.error('[whatsapp-webhook] falha ao salvar msg outbound:', outErr.message)
        else console.log(`[whatsapp-webhook] msg outbound salva — lead=${leadId} body="${body.slice(0, 60)}"`)
      }
      continue // NÃO dispara automações para mensagens enviadas por nós
    }

    // Tenta encontrar o lead pelo telefone
    const leadData = await findLead(supabase, phone, org_id)
    if (!leadData) continue

    const leadId = leadData.id

    const rawBody = extractBody(msg)
    const inboundSentAt = msg.messageTimestamp
      ? new Date(msg.messageTimestamp * 1000).toISOString()
      : new Date().toISOString()

    // ── Opt-out detection (LGPD) ────────────────────────────────────────────
    // Verificado ANTES da transcrição para não gastar créditos Whisper em opt-outs.
    // "0" removido do regex: dígito sozinho é comum em menus numerados e causaria
    // opt-out involuntário quando o lead responde a um menu (ex: "0 para voltar").
    const OPT_OUT = /^(sair|stop|parar|descadastrar|cancelar|unsubscribe|remover|nao quero|não quero)$/i
    if (OPT_OUT.test((rawBody ?? '').trim())) {
      await supabase.from('leads').update({
        unsubscribed_whatsapp: true,
        unsubscribed_at: new Date().toISOString(),
        unsubscribed_reason: 'opt_out',
      }).eq('id', leadId)
      try {
        await supabase.from('whatsapp_messages').insert({
          org_id, instance_id: instanceId, lead_id: leadId, phone,
          direction: 'inbound', body: rawBody, external_id: externalId,
          status: 'delivered', sent_at: inboundSentAt,
        })
      } catch (e) {
        console.error('[opt-out] falha ao salvar mensagem de opt-out:', e)
      }
      continue // Do NOT trigger automations for opt-out
    }

    // Guard LGPD: revalidar opt-out direto no banco para evitar race condition
    // (leadData pode estar stale se opt-out ocorreu em requisição paralela)
    const { data: freshLead } = await supabase
      .from('leads').select('unsubscribed_whatsapp').eq('id', leadId).single()
    if (freshLead?.unsubscribed_whatsapp) {
      console.log(`[whatsapp-webhook] lead ${leadId} opted-out (revalidado) — sem automação`)
      const { error: optOutFreshErr } = await supabase.from('whatsapp_messages').insert({
        org_id, instance_id: instanceId, lead_id: leadId, phone,
        direction: 'inbound', body: rawBody || '[mídia]', external_id: externalId,
        status: 'delivered', sent_at: inboundSentAt,
      })
      if (optOutFreshErr) console.error('[whatsapp-webhook] erro ao salvar msg opted-out (fresh):', optOutFreshErr.message)
      continue
    }

    if (leadData.unsubscribed_whatsapp) {
      console.log(`[whatsapp-webhook] lead ${leadId} opted-out — mensagem registrada sem automação`)
      const auditBody = rawBody || (isAudioMessage(msg) ? '[áudio]' : '[mídia]')
      const { error: optOutErr } = await supabase.from('whatsapp_messages').insert({
        org_id, instance_id: instanceId, lead_id: leadId, phone,
        direction: 'inbound', body: auditBody, external_id: externalId,
        status: 'delivered', sent_at: inboundSentAt,
      })
      if (optOutErr) console.error('[whatsapp-webhook] erro ao salvar msg opted-out:', optOutErr.message)
      continue
    }

    // ── Detecção determinística de pedido de parada (Fase 2.4) ──────────────
    // Complementa o OPT_OUT exato acima (regex `^...$`) captando frases mais
    // longas, erro de escrita e agressividade. NÃO substitui o opt-out
    // definitivo — grava um estado de "pausa"/"sinalização" à parte, que o
    // humano confirma ou descarta depois (LeadDetailModal). Nunca deixa uma
    // falha aqui bloquear o processamento da mensagem em si.
    let signal: ReturnType<typeof detectOptOutSignal> = null
    try {
      signal = detectOptOutSignal(rawBody ?? '')
      if (signal?.confidence === 'alta') {
        await supabase.from('leads').update({
          contact_pause_at: new Date().toISOString(),
          contact_pause_reason: `${signal.category}: "${signal.matchedPhrase}"`,
        }).eq('id', leadId)
        const { data: pausedLead } = await supabase
          .from('leads').select('name, org_id').eq('id', leadId).maybeSingle()
        if (pausedLead) {
          const { error: notifErr } = await supabase.from('notifications').insert({
            org_id: pausedLead.org_id,
            title: `⏸️ ${pausedLead.name} pode ter pedido pra parar`,
            body: `Mensagem sinalizada (${signal.category}). Envio de WhatsApp pausado até confirmação.`,
            type: 'warning',
            link: `/leads?id=${leadId}`,
            category: 'leads',
            metadata: { action_kind: 'confirm_optout', lead_id: leadId },
          })
          if (notifErr) console.warn('[opt-out-detection] notif falhou:', notifErr.message)
        }
      } else if (signal?.confidence === 'media') {
        await supabase.from('leads').update({
          contact_flag_at: new Date().toISOString(),
          contact_flag_reason: `${signal.category}: "${signal.matchedPhrase}"`,
        }).eq('id', leadId)
      }
    } catch (e) {
      console.error('[opt-out-detection] falha na detecção (não bloqueia a mensagem):', e)
    }

    // Verifica se a última campanha enviada para este lead nesta instância é do tipo
    // 'marketing' — se sim, salva mensagem sem transcrição e sai sem disparar automações.
    // Feito ANTES da transcrição para não gastar créditos Whisper em respostas de marketing.
    //
    // Para campanhas normais a instância fica em campaigns.whatsapp_instance_id.
    // Para campanhas de sequência a instância fica em campaign_steps.whatsapp_instance_id
    // (a campanha pai pode ter whatsapp_instance_id = null). Por isso buscamos ambos os casos:
    // 1) recipient sem step_id (campanha simples): filtra pela instância da campanha pai
    // 2) recipient com step_id (sequência): filtra pela instância do step
    const { data: lastRecipientSimple } = await supabase
      .from('campaign_recipients')
      .select('id, sent_at, campaign_id, campaigns!inner(id, campaign_type, whatsapp_instance_id)')
      .eq('lead_id', leadId)
      .eq('campaigns.whatsapp_instance_id', instanceId)
      .is('step_id', null)
      .in('status', ['enviado', 'abriu', 'clicou'])
      .order('sent_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    const { data: lastRecipientStep } = await supabase
      .from('campaign_recipients')
      .select('id, sent_at, campaign_id, campaigns!inner(id, campaign_type), campaign_steps!inner(whatsapp_instance_id)')
      .eq('lead_id', leadId)
      .eq('campaign_steps.whatsapp_instance_id', instanceId)
      .not('step_id', 'is', null)
      .in('status', ['enviado', 'abriu', 'clicou'])
      .order('sent_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    // Determina qual recipient é mais recente entre os dois resultados
    type RecipientSimple = { id?: string; sent_at?: string; campaign_id?: string; campaigns?: { id?: string; campaign_type?: string } } | null
    type RecipientStep   = { id?: string; sent_at?: string; campaign_id?: string; campaigns?: { id?: string; campaign_type?: string } } | null
    const sentAtSimple = (lastRecipientSimple as RecipientSimple)?.sent_at ?? ''
    const sentAtStep   = (lastRecipientStep   as RecipientStep)?.sent_at   ?? ''
    const lastRecipient = sentAtSimple >= sentAtStep ? lastRecipientSimple : lastRecipientStep

    // Sentinela de engajamento (A5): grava replied_at no recipient
    // correspondente à resposta do lead — feito ANTES do early-continue de
    // campanhas 'marketing' logo abaixo, pois são exatamente essas campanhas
    // de disparo em massa que a sentinela protege contra shadow-ban.
    const recipientId = (lastRecipient as { id?: string } | null)?.id ?? null
    if (recipientId) {
      supabase
        .from('campaign_recipients')
        .update({ replied_at: new Date().toISOString() })
        .eq('id', recipientId)
        .is('replied_at', null)
        .then(
          () => {},
          (e: unknown) => console.error(`[whatsapp-webhook] falha ao gravar replied_at — recipient=${recipientId}:`, e),
        )
    }

    // Fase 8.1 — responder no WhatsApp é o sinal mais forte de interesse que
    // existe e antes não pontuava nada, porque ninguém lia whatsapp_messages.
    // Nunca soma quando a mensagem foi sinalizada como pedido de parada
    // (detecção acima, alta ou média confiança) — isso não é engajamento.
    if (!signal) {
      supabase.rpc('increment_lead_score', { p_lead_id: leadId, p_delta: 20, p_factor: 'whatsapp_replied' })
        .then(() => {}, (e: unknown) => console.error('[whatsapp-webhook] increment_lead_score falhou:', e))
    }

    const isMarketingCampaign =
      (lastRecipient as { campaigns?: { campaign_type?: string } } | null)?.campaigns?.campaign_type === 'marketing'

    if (isMarketingCampaign) {
      // Salva para auditoria/histórico sem transcrição (sem custo Whisper)
      const marketingBody = rawBody || (isAudioMessage(msg) ? '[áudio]' : '[mídia]')
      const { error: mktErr } = await supabase.from('whatsapp_messages').insert({
        org_id, instance_id: instanceId, lead_id: leadId, phone,
        direction: 'inbound', body: marketingBody, external_id: externalId,
        status: 'delivered', sent_at: inboundSentAt,
      })
      if (mktErr) console.error('[whatsapp-webhook] erro ao salvar msg marketing:', mktErr.message)
      console.log(`[whatsapp-webhook] campanha marketing — automações bloqueadas lead=${leadId} instance=${instanceId}`)
      continue
    }

    // Resolve body: texto > transcrição de áudio > placeholder de mídia.
    // Transcrito aqui, após todos os guards (opt-out, unsubscribed, marketing), para não
    // gastar créditos Whisper em mensagens que não entrarão em automação.
    let body: string
    if (!rawBody && isAudioMessage(msg)) {
      const transcript = await transcribeAudio(supabase, org_id, msg, instanceName)
      body = transcript
        ? `🎵 [áudio]: ${transcript}`.slice(0, 4000)
        : '[áudio]'
    } else {
      body = (rawBody || '[mídia]').slice(0, 4000)
    }

    // Salva mensagem inbound ANTES de chamar trigger-processor para que
    // ai_qualify_lead já encontre a mensagem ao buscar o histórico da conversa.
    const { error: inErr } = await supabase.from('whatsapp_messages').insert({
      org_id,
      instance_id: instanceId,
      lead_id: leadId,
      phone,
      direction: 'inbound',
      body,
      external_id: externalId,
      status: 'delivered',
      sent_at: inboundSentAt,
    })
    if (inErr) {
      console.error('[whatsapp-webhook] falha ao salvar mensagem inbound — abortando trigger:', inErr.message)
      continue // Não disparar automações sem mensagem no histórico
    }

    // Marca a mensagem como lida na Evolution API com um delay aleatório
    // (2-8s) para simular tempo humano de leitura — sinal de conta ativa e
    // engajada, em vez de silêncio total do lado do número. Best-effort:
    // só quando temos o id real da Evolution (rawExternalId) — o fallback
    // SHA-256 usado para dedup nunca é um id reconhecido pela Evolution.
    // Fire-and-forget: uma falha aqui nunca deve interromper o processamento
    // do webhook.
    if (rawExternalId) {
      const remoteJid = msg.key?.remoteJid ?? ''
      const readDelayMs = 2000 + Math.floor(Math.random() * 6000)
      const markAsReadTask = (async () => {
        await new Promise(r => setTimeout(r, readDelayMs))
        try {
          await fetch(`${EVO_URL}/chat/markMessageAsRead/${instanceName}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'apikey': EVO_KEY },
            body: JSON.stringify({
              read_messages: [{ remoteJid, fromMe: false, id: rawExternalId }],
            }),
            signal: AbortSignal.timeout(10_000),
          })
        } catch {
          // Best-effort — nunca deve afetar o processamento do webhook
        }
      })()
      // EdgeRuntime.waitUntil mantém o background task rodando após a
      // resposta HTTP já ter sido enviada (sem isso, o runtime pode
      // derrubar o isolate e matar o timer/fetch antes de completar).
      // deno-lint-ignore no-explicit-any
      const edgeRuntime = (globalThis as any).EdgeRuntime as { waitUntil?: (p: Promise<unknown>) => void } | undefined
      if (edgeRuntime?.waitUntil) {
        edgeRuntime.waitUntil(markAsReadTask)
      } else {
        markAsReadTask.catch(() => {})
      }
    }

    // Busca mensagens das últimas 72h desta instância.
    // Exclui mensagens com lead_id null (leads deletados/recriados) para não
    // contaminar o histórico da IA com sinais de sessões órfãs.
    const since72h = new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString()
    const { data: recentMsgs } = await supabase
      .from('whatsapp_messages')
      .select('direction, body, sent_at')
      .eq('instance_id', instanceId)
      .eq('phone', phone)
      .eq('org_id', org_id)
      .gte('sent_at', since72h)
      .not('lead_id', 'is', null)
      .order('sent_at', { ascending: false })
      .limit(10)

    // Guard anti-flood: verifica se já houve mensagem processada deste lead nos últimos 10s.
    // Atacante com acesso à instância WhatsApp poderia enviar rafaga e esgotar quota de IA.
    // 10s é suficiente para conversas humanas normais (ninguém digita em < 10s).
    const tenSecsAgo = new Date(Date.now() - 10_000).toISOString()
    const { count: recentCount } = await supabase
      .from('whatsapp_messages')
      .select('*', { count: 'exact', head: true })
      .eq('lead_id', leadId)
      .eq('instance_id', instanceId)
      .eq('direction', 'inbound')
      .gte('created_at', tenSecsAgo)
    if ((recentCount ?? 0) > 3) {
      console.warn(`[whatsapp-webhook] flood detectado — lead=${leadId} ${recentCount} msgs em 10s — trigger bloqueado`)
      continue
    }

    console.log(`[whatsapp-webhook] inbound lead=${leadId} instance=${instanceId} body="${body.slice(0, 60)}" histórico=${recentMsgs?.length ?? 0} msgs`)

    // Dispara trigger-processor (awaited — fire-and-forget pode ser encerrado antes de completar)
    await fetch(`${SUPABASE_URL}/functions/v1/trigger-processor`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-token': INTERNAL_FUNCTION_TOKEN,
      },
      body: JSON.stringify({
        event: 'message_received',
        lead_id: leadId,
        org_id,
        instance_id: instanceId,
        message_body: body,
        message_history: recentMsgs ?? [],
      }),
      signal: AbortSignal.timeout(30_000),
    }).then(async r => {
      if (!r.ok) {
        const errText = await r.text().catch(() => '')
        console.error(`[whatsapp-webhook] trigger-processor retornou ${r.status}: ${errText.slice(0, 300)}`)
      } else {
        console.log(`[whatsapp-webhook] trigger-processor OK (${r.status}) lead=${leadId}`)
      }
    }).catch(e => console.error('[whatsapp-webhook] trigger-processor call failed:', e))

    // Se havia campanha não-marketing recente, dispara campaign_replied
    const recentCampaignId = (lastRecipient as { campaign_id?: string } | null)?.campaign_id
    if (recentCampaignId && !isMarketingCampaign) {
      fetch(`${SUPABASE_URL}/functions/v1/trigger-processor`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-internal-token': INTERNAL_FUNCTION_TOKEN },
        body: JSON.stringify({
          event: 'campaign_replied',
          lead_id: leadId,
          org_id,
          campaign_id: recentCampaignId,
          message_body: body,
        }),
        signal: AbortSignal.timeout(15_000),
      }).catch(e => console.error('[whatsapp-webhook] campaign_replied call failed:', e))
    }
  }
}

// ── Mudança de estado da instância → atualiza banco ────────────────────────
async function handleConnectionUpdate(
  supabase: ReturnType<typeof createClient>,
  instanceId: string,
  data: Record<string, unknown>,
) {
  // Evolution API v2 envia { state: "open" | "close" | "connecting" }
  const state = (data?.state ?? data?.instance?.state ?? '') as string

  const statusMap: Record<string, string> = {
    open: 'connected',
    close: 'disconnected',
    closed: 'disconnected',
    connecting: 'qr_pending',
  }

  const newStatus = statusMap[state.toLowerCase()]
  if (!newStatus) return

  const { data: inst } = await supabase
    .from('whatsapp_instances')
    .select('org_id, instance_name, status')
    .eq('id', instanceId)
    .maybeSingle()

  const update: Record<string, unknown> = { status: newStatus }
  if (newStatus === 'disconnected') {
    update.qr_code = null
    update.phone_number = null
    // Alinha com check-whatsapp-status/manage-whatsapp-instance, que já
    // limpam webhook_registered ao desconectar.
    update.webhook_registered = false
  }

  await supabase
    .from('whatsapp_instances')
    .update(update)
    .eq('id', instanceId)

  // Notifica o usuário só na transição PARA desconectado (evita spam se o
  // mesmo evento chegar mais de uma vez) — antes a queda era silenciosa até
  // o usuário abrir Conexões ou disparar uma campanha.
  if (newStatus === 'disconnected' && inst && inst.status !== 'disconnected') {
    await supabase.from('notifications').insert({
      org_id: inst.org_id,
      title: `WhatsApp "${inst.instance_name}" desconectado`,
      body: `A instância "${inst.instance_name}" caiu. Reconecte em "Conexões" para continuar enviando mensagens.`,
      type: 'error',
      link: '/connections',
    })
  }

  console.log(`Instance ${instanceId} status updated to ${newStatus} (state: ${state})`)
}

// ── Helpers ─────────────────────────────────────────────────────────────────
function normalizePhone(jid: string): string | null {
  if (!jid) return null
  if (jid.endsWith('@g.us')) return null // ignora grupos
  return jid.replace('@s.whatsapp.net', '').replace(/\D/g, '') || null
}

function isAudioMessage(msg: EvoMessage): boolean {
  return !!(msg.message?.audioMessage || msg.message?.pttMessage)
}

function extractBody(msg: EvoMessage): string {
  const m = msg.message
  if (!m) return ''
  return (
    m.conversation ??
    m.extendedTextMessage?.text ??
    m.imageMessage?.caption ??
    m.videoMessage?.caption ??
    m.documentMessage?.title ??
    ''
  )
}

// Transcreve áudio de uma mensagem WhatsApp usando OpenAI Whisper.
// Tenta usar o base64 inline do payload (se webhookBase64=true na instância),
// caso contrário busca via Evolution API. Retorna null se falhar (sem quebrar o fluxo).
//
// Fase 7.3 — consome 0,2 unidade da cota de IA da org ANTES de chamar o
// Whisper (nunca depois). Diferente dos outros consumidores, esta chamada é
// disparada pelo LEAD (mandando áudio), não por um clique da org — decisão
// explícita do usuário: mesmo assim consome a mesma cota compartilhada, sem
// exceção. Se a cota estiver esgotada, retorna null e o chamador (linha
// ~393) já trata null salvando a mensagem sem transcrição — sem custo
// Whisper e sem quebrar o recebimento da mensagem.
async function transcribeAudio(sb: SupabaseClient, orgId: string, msg: EvoMessage, instanceName: string): Promise<string | null> {
  if (!OPENAI_API_KEY) {
    console.warn('[transcribe] OPENAI_API_KEY não configurado — áudio ignorado')
    return null
  }

  const quota = await checkAndConsumeAiQuota(sb, orgId, 0.2)
  if (!quota.ok) {
    console.warn(`[transcribe] cota de IA esgotada — org=${orgId} reason=${quota.reason} — salvando mensagem sem transcrição`)
    return null
  }

  try {
    const audioMsg = msg.message?.audioMessage ?? msg.message?.pttMessage
    let base64Data = audioMsg?.base64 ?? null

    // Fallback: busca base64 via Evolution API se não veio no payload
    if (!base64Data) {
      const fetchRes = await fetch(
        `${EVO_URL}/chat/getBase64FromMediaMessage/${encodeURIComponent(instanceName)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'apikey': EVO_KEY },
          body: JSON.stringify({
            message: { key: msg.key, message: msg.message },
            convertToMp4: false,
          }),
          signal: AbortSignal.timeout(15_000),
        },
      )
      if (!fetchRes.ok) {
        console.warn(`[transcribe] Evolution API retornou ${fetchRes.status} ao buscar mídia`)
        return null
      }
      const fetchJson = await fetchRes.json() as { base64?: string }
      base64Data = fetchJson.base64 ?? null
    }

    if (!base64Data) {
      console.warn('[transcribe] base64 não disponível — áudio ignorado')
      return null
    }

    // Limite de tamanho: 5MB em base64 ≈ 6.666.667 caracteres.
    // Sem este limite, atacante pode enviar áudio de 25MB e custar ~$15 por arquivo na API Whisper.
    const MAX_BASE64_SIZE = 6_666_667 // 5MB
    if (base64Data.length > MAX_BASE64_SIZE) {
      console.warn(`[transcribe] base64 excede 5MB (${base64Data.length} chars) — áudio ignorado para evitar custo excessivo`)
      return null
    }

    // Decodifica base64 → Blob com MIME type real do áudio
    const binaryStr = atob(base64Data.replace(/^data:[^;]+;base64,/, ''))
    const bytes = new Uint8Array(binaryStr.length)
    for (let i = 0; i < binaryStr.length; i++) bytes[i] = binaryStr.charCodeAt(i)
    // Usa o mimetype real (ex: 'audio/mp4' para áudios encaminhados) para que o
    // Whisper não rejeite o arquivo por extensão/tipo incorreto.
    const rawMime = audioMsg.mimetype ?? 'audio/ogg'
    const cleanMime = rawMime.split(';')[0].trim() // remove codec params (ex: '; codecs=opus')
    const ext = cleanMime.split('/')[1] ?? 'ogg'
    const audioBlob = new Blob([bytes], { type: cleanMime })

    const form = new FormData()
    form.append('file', audioBlob, `audio.${ext}`)
    form.append('model', 'whisper-1')
    form.append('language', 'pt') // português — melhora acurácia e reduz custo de inferência

    const whisperRes = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${OPENAI_API_KEY}` },
      body: form,
      signal: AbortSignal.timeout(30_000),
    })

    if (!whisperRes.ok) {
      const errText = await whisperRes.text().catch(() => '')
      console.error(`[transcribe] Whisper retornou ${whisperRes.status}: ${errText.slice(0, 200)}`)
      return null
    }

    const whisperJson = await whisperRes.json() as { text?: string }
    const transcript = whisperJson.text?.trim() ?? ''
    console.log(`[transcribe] áudio transcrito (${transcript.length} chars): "${transcript.slice(0, 80)}"`)
    return transcript || null
  } catch (err) {
    console.error('[transcribe] erro inesperado:', err instanceof Error ? err.message : String(err))
    return null
  }
}

async function findLead(
  supabase: ReturnType<typeof createClient>,
  phone: string,
  org_id: string,
): Promise<{ id: string; unsubscribed_whatsapp: boolean } | null> {
  // Busca pelos últimos 8 dígitos para cobrir variações de código de país
  // Escapar caracteres especiais do ILIKE para evitar injeção de wildcard
  const suffix = phone.slice(-8).replace(/[%_\\]/g, '\\$&')
  const { data } = await supabase
    .from('leads')
    .select('id, unsubscribed_whatsapp')
    .eq('org_id', org_id)
    .ilike('phone', `%${suffix}`)
    .order('created_at', { ascending: false }) // mais recente em caso de colisão de sufixo
    .limit(1)
    .maybeSingle()

  if (!data) return null
  return { id: data.id, unsubscribed_whatsapp: data.unsubscribed_whatsapp ?? false }
}
