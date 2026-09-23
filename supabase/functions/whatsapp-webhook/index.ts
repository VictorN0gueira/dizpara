import { createClient, SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { reportToSentry } from '../_shared/sentry-report.ts'
import { logError } from '../_shared/log-error.ts'
import { logAiUsage } from '../_shared/log-ai-usage.ts'
import { detectOptOutSignal } from '../_shared/optOutDetection.ts'
import { checkAndConsumeAiQuota } from '../_shared/aiQuota.ts'
import { blockIfDuplicatePhone } from '../_shared/wa-duplicate-phone.ts'
import {
  normalizePhone,
  isAudioMessage,
  extractBody,
  extractInteractiveReply,
  resolveButtonIntent,
  getInteractiveOptionLabels,
  resolveDegradedNumericReply,
  type EvoMessage,
  type EvoMessageUpdate,
  type InteractiveReply,
} from './extract.ts'
import { MAX_BODY_BYTES, readBodyLimited } from './body-limit.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// Comparação em tempo constante — achado BAIXO da Fase 5 da mega-auditoria
// (impraticável de explorar remotamente pela internet, mas defesa em
// profundidade barata). `===` de string sai fora no primeiro char diferente,
// criando um side-channel de timing teórico; XOR acumulado sem early-exit
// evita isso.
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

const SUPABASE_URL = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const INTERNAL_FUNCTION_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
const EVO_URL = (Deno.env.get('EVOLUTION_API_URL') ?? 'https://api-evolution-api.d1bqam.easypanel.host').replace(/\/$/, '')
const EVO_KEY = Deno.env.get('EVOLUTION_API_KEY') ?? ''
const OPENAI_API_KEY = Deno.env.get('OPENAI_API_KEY') ?? ''

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') {
    return new Response('Method not allowed', { status: 405, headers: CORS })
  }

  // Fase 5 da mega-auditoria (ALTO): este endpoint é PÚBLICO — a checagem
  // de segredo (linha ~95) só roda depois de um SELECT em whatsapp_instances,
  // e o rate limit por instância só depois disso. Um payload anormalmente
  // grande antes de qualquer autenticação amplifica o custo de cada
  // requisição não autenticada (parse de JSON + I/O). A Evolution nunca
  // manda mais que poucos KB por evento real. Lido em stream contando bytes
  // reais (readBodyLimited, ver comentário de MAX_BODY_BYTES acima) -- nunca
  // confiando só no header Content-Length, que é contornável via
  // Transfer-Encoding: chunked.
  let rawBody: string
  try {
    rawBody = await readBodyLimited(req, MAX_BODY_BYTES)
  } catch {
    return new Response('Payload too large', { status: 413, headers: CORS })
  }

  // Achado de carona (2026-09-23, verificação de deploy): um corpo vazio ou
  // JSON malformado fazia JSON.parse lançar SyntaxError, que caía no catch
  // genérico lá embaixo (:186) e virava 500 -- pré-existente desde antes
  // desta sessão (confirmado no backup de 2026-07-31), não introduzido pela
  // troca de req.json() por JSON.parse(rawBody) desta correção. JSON
  // malformado é erro do CLIENTE (payload inválido), não erro nosso -- 400,
  // não 500.
  let payload: unknown
  try {
    payload = JSON.parse(rawBody)
  } catch {
    return new Response('Invalid JSON payload', { status: 400, headers: CORS })
  }

  try {
    const { event, instance: instanceName, data } = payload as { event?: string; instance?: string; data?: unknown }

    if (!event || !instanceName) {
      return new Response('Invalid payload', { status: 400, headers: CORS })
    }

    // Normaliza: "messages.upsert" → "MESSAGES_UPSERT"
    const eventNorm = event.toUpperCase().replace(/\./g, '_')

    // Descarta eventos que não processamos. MESSAGES_UPDATE (recibos de
    // entrega/leitura) passou a ser processado na Fase 2 do Anti-ban v3 —
    // é o melhor sinal antecipado de shadow-ban que existe (cai ANTES do
    // ban). Continua fora do orçamento de rate-limit das mensagens reais
    // (ver check_webhook_rate_limit abaixo, kind='ack') pelo mesmo motivo
    // já documentado: uma rajada de recibos não pode consumir o mesmo
    // orçamento de MESSAGES_UPSERT, senão cliques em massa em campanha com
    // botões podem ser descartados pelo limite, e a sentinela de
    // engajamento do send-whatsapp interpretaria como falso shadow-ban.
    if (eventNorm !== 'MESSAGES_UPSERT' && eventNorm !== 'CONNECTION_UPDATE' && eventNorm !== 'MESSAGES_UPDATE') {
      return new Response(JSON.stringify({ ok: true }), {
        headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

    // Resolve instance_name → row
    const { data: instanceRow } = await supabase
      .from('whatsapp_instances')
      .select('id, org_id, status, webhook_secret')
      .eq('instance_name', instanceName)
      .maybeSingle()

    if (!instanceRow) {
      // Instância desconhecida — ignora (pode ser de outro tenant)
      console.warn(`[whatsapp-webhook] instância '${instanceName}' não encontrada no banco — webhook ignorado. Verifique se a instância está cadastrada em whatsapp_instances.`)
      return new Response(JSON.stringify({ ok: true }), {
        headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    const { id: instanceId, org_id, webhook_secret: instanceWebhookSecret } = instanceRow

    // Fase 7.3 da auditoria: valida o segredo ESPECÍFICO desta instância
    // (coluna gerada aleatoriamente, migration 323) — antes disto era um
    // único segredo estático pra toda a plataforma, e qualquer chamador que
    // o possuísse conseguia forjar eventos pra QUALQUER org só sabendo o
    // instance_name (que não é secreto, aparece na UI de Conexões). Só dá
    // pra validar depois de resolver a instância porque o segredo agora
    // depende de qual instância o payload diz ser — mesma resposta {ok:true}
    // tanto pra instância desconhecida quanto pra segredo errado, pra não
    // dar sinal de que um instance_name existe via diferença de resposta.
    const urlToken = new URL(req.url).searchParams.get('token') ?? ''
    const incomingKey = req.headers.get('apikey') ?? req.headers.get('x-api-key') ?? ''
    const isAuthorized = timingSafeEqual(incomingKey, instanceWebhookSecret) || timingSafeEqual(urlToken, instanceWebhookSecret)
    if (!isAuthorized) {
      console.error(`[whatsapp-webhook] AUTH FAIL instance=${instanceName} — credencial ausente ou inválida.`)
      return new Response(JSON.stringify({ ok: true }), {
        headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    // Rate limit: 120 requests/minuto por instância — fail-closed: RPC falha = bloqueia.
    // MESSAGES_UPDATE usa kind='ack', orçamento separado de MESSAGES_UPSERT/
    // CONNECTION_UPDATE (kind='message' — default da RPC) — ver migration 347.
    //
    // Fase 9.1 (Ultimate Code Review, ALTO): um MESSAGES_UPSERT só de ecos
    // `fromMe` (nossas próprias campanhas sendo confirmadas pela Evolution)
    // consumia o MESMO orçamento de 120/min que mensagens reais de clientes —
    // uma campanha ativa podia esgotar o orçamento e derrubar respostas
    // legítimas. Batch 100% `fromMe` usa um bucket separado ('echo'); qualquer
    // mensagem real no lote (mesmo misturado) mantém o bucket 'message'.
    const upsertMessagesForRateCheck: EvoMessage[] = eventNorm === 'MESSAGES_UPSERT'
      ? (Array.isArray(data) ? data : [data])
      : []
    const isPureEchoBatch = upsertMessagesForRateCheck.length > 0 &&
      upsertMessagesForRateCheck.every((m) => m?.key?.fromMe === true)
    const rateLimitKind = eventNorm === 'MESSAGES_UPDATE' ? 'ack' : (isPureEchoBatch ? 'echo' : 'message')
    const { data: rateOk, error: rateErr } = await supabase.rpc('check_webhook_rate_limit', {
      p_instance_id: instanceId,
      p_kind: rateLimitKind,
      p_limit: 120,
    })
    if (rateErr) {
      // Fase 9.1: antes retornava 200 aqui — a Evolution nunca reenviava, e uma
      // indisponibilidade momentânea do Postgres perdia a mensagem do cliente
      // pra sempre. 5xx aciona o retry da Evolution (já existe dedup por
      // messageId, linha ~205, pensado exatamente pra esse retry).
      console.error(`[whatsapp-webhook] rate limit RPC erro — instance=${instanceId}:`, rateErr.message)
      return new Response(JSON.stringify({ ok: false, error: 'rate_limit_check_failed' }), {
        status: 503, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }
    if (rateOk === false) {
      console.warn(`[whatsapp-webhook] rate limit atingido — instance=${instanceId} kind=${rateLimitKind}`)
      return new Response(JSON.stringify({ ok: true, rate_limited: true }), {
        headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    // eventNorm já foi validado acima (só chega aqui MESSAGES_UPSERT, MESSAGES_UPDATE ou CONNECTION_UPDATE)
    if (eventNorm === 'MESSAGES_UPSERT') {
      const messages: EvoMessage[] = Array.isArray(data) ? data : [data]
      await handleMessages(supabase, messages, instanceId, org_id, instanceName)
    } else if (eventNorm === 'MESSAGES_UPDATE') {
      const updates: EvoMessageUpdate[] = Array.isArray(data) ? data : [data]
      await handleMessagesUpdate(supabase, updates, org_id)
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

// ── Recibos de entrega/leitura → taxa de entrega real (Fase 2, Anti-ban v3) ──
// Correlaciona pelo `keyId` (campo confirmado no main.js real da Evolution —
// ver comentário em extract.ts) com `campaign_recipients.wa_message_id`,
// gravado no momento do envio (send-whatsapp/index.ts). Nunca lança: um
// update que não casa com nenhum recipient (mensagem fora de campanha, ou
// enviada antes deste deploy) é só um no-op silencioso.
async function handleMessagesUpdate(
  supabase: ReturnType<typeof createClient>,
  updates: EvoMessageUpdate[],
  orgId: string,
) {
  for (const upd of updates) {
    const keyId = upd.keyId
    const status = upd.status?.toUpperCase()
    if (!keyId || !status || upd.fromMe === false) continue

    const nowIso = new Date().toISOString()
    const patch: Record<string, string> = {}
    if (status === 'DELIVERY_ACK' || status === 'READ' || status === 'PLAYED') {
      patch.delivered_at = nowIso // .is('delivered_at', null) abaixo evita sobrescrever um ack anterior
    }
    if (status === 'READ' || status === 'PLAYED') {
      patch.read_at = nowIso
    }
    if (Object.keys(patch).length === 0) continue

    try {
      // Fase 8.9 (Ultimate Code Review, ALTO): `wa_message_id` sozinho não é
      // um identificador seguro entre orgs — sem o `.eq('org_id', orgId)`
      // (campaign_recipients tem a coluna desde a migration 336), uma
      // colisão de keyId entre instâncias de orgs diferentes deixaria o
      // recibo de entrega/leitura de uma org atualizar a mensagem de outra.
      if (patch.delivered_at) {
        await supabase.from('campaign_recipients').update({ delivered_at: patch.delivered_at })
          .eq('wa_message_id', keyId).eq('org_id', orgId).is('delivered_at', null)
      }
      if (patch.read_at) {
        await supabase.from('campaign_recipients').update({ read_at: patch.read_at })
          .eq('wa_message_id', keyId).eq('org_id', orgId).is('read_at', null)
      }
    } catch (e) {
      await logError(supabase, { functionName: 'whatsapp-webhook', error: e, orgId: orgId })
      console.error('[whatsapp-webhook] falha ao processar messages.update (ignorado):', e)
    }
  }
}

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
      // Achado (Fase 5 da mega-auditoria): antes disto era um SELECT de
      // verificação seguido, bem mais adiante, do INSERT "de verdade" em
      // whatsapp_messages — uma retentativa genuína da Evolution (timeout do
      // lado dela) chegando quase ao mesmo tempo passava pelo MESMO SELECT
      // duas vezes (nenhuma tinha gravado ainda) e rodava os efeitos
      // colaterais caros (transcrição de áudio via Whisper, incremento de
      // score, etc.) em dobro, mesmo o disparo de automação em si já sendo
      // protegido por um índice único. Trava atômica dedicada
      // (whatsapp_webhook_dedup, migration 489) reivindicada AGORA, antes de
      // qualquer efeito colateral — INSERT falha com unique_violation pra
      // quem perder a corrida, sem depender de nenhum dado só conhecido
      // depois (corpo transcrito, direção, etc., que o INSERT completo de
      // whatsapp_messages precisa).
      const { error: claimErr } = await supabase
        .from('whatsapp_webhook_dedup')
        .insert({ org_id, external_id: externalId })
      if (claimErr) {
        console.log(`[whatsapp-webhook] mensagem duplicada ignorada (claim atômico): external_id=${externalId}`)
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

    // `let`, não `const`: Camada 7 (abaixo, depois de lastRecipient) pode
    // reescrever pro rótulo resolvido quando for uma resposta numérica a uma
    // interativa degradada — os usos ANTERIORES a essa reescrita (opt-out por
    // texto, detecção de sinal) sempre veem o texto original do lead, intacto.
    let rawBody = extractBody(msg)
    // Clique estruturado em botão/lista de uma interativa — NUNCA dentro do
    // body (Camada 2 do contexto de IA). Presença deste valor também é o gate
    // da Camada 6 abaixo: o texto legível que extractBody() agora produz para
    // cliques (ex.: "❌ Cancelar") é exatamente o que armaria o opt-out por
    // regex se um botão sem intent:'parar' explícito casasse com a palavra.
    const interactiveReply: InteractiveReply | null = extractInteractiveReply(msg)
    const inboundSentAt = msg.messageTimestamp
      ? new Date(msg.messageTimestamp * 1000).toISOString()
      : new Date().toISOString()

    // ── Opt-out detection (LGPD) ────────────────────────────────────────────
    // Verificado ANTES da transcrição para não gastar créditos Whisper em opt-outs.
    // "0" removido do regex: dígito sozinho é comum em menus numerados e causaria
    // opt-out involuntário quando o lead responde a um menu (ex: "0 para voltar").
    //
    // Camada 6 (feature de interativas): quando há clique (interactiveReply),
    // este regex de texto NUNCA roda — opt-out por clique só pode vir de
    // intent:'parar' declarado explicitamente no botão pelo criador da
    // campanha (resolvido mais abaixo, depois de lastRecipient). Sem este
    // gate, um botão rotulado "Parar" ou "Cancelar" (os rótulos mais naturais
    // em pt-BR) descadastraria o lead permanentemente ao ser clicado, mesmo
    // que a campanha nunca tenha marcado essa intenção nele.
    const OPT_OUT = /^(sair|stop|parar|descadastrar|cancelar|unsubscribe|remover|nao quero|não quero)$/i
    if (!interactiveReply && OPT_OUT.test((rawBody ?? '').trim())) {
      // Achado real (relatado pelo usuário, 2026-08-03): o opt-out por e-mail
      // (track/index.ts) grava uma nota em leads.notes explicando o motivo do
      // descadastro; este caminho (opt-out por WhatsApp) nunca fazia isso —
      // mesmo evento de negócio (lead exercendo o direito de oposição da
      // LGPD), tratamento inconsistente entre os dois canais. Busca nome e
      // notas ANTES do update pra poder anexar sem sobrescrever notas
      // existentes, e reaproveita esse mesmo select pro título da notificação
      // abaixo (evita uma segunda consulta).
      const { data: optedOutLeadRaw } = await supabase
        .from('leads').select('name, notes').eq('id', leadId).maybeSingle()
      const optedOutLead = optedOutLeadRaw as { name: string | null; notes: string | null } | null
      const now = new Date()
      const dateStr = `${now.getUTCDate().toString().padStart(2, '0')}/${(now.getUTCMonth() + 1).toString().padStart(2, '0')}/${now.getUTCFullYear()} ${now.getUTCHours().toString().padStart(2, '0')}:${now.getUTCMinutes().toString().padStart(2, '0')}`
      const noteText = `Descadastrado via WhatsApp em ${dateStr} UTC.\n\nO lead respondeu pedindo para parar de receber mensagens.`
      const existingNotes = (optedOutLead?.notes ?? '').trim()
      const updatedNotes = existingNotes ? `${existingNotes}\n${noteText}` : noteText

      await supabase.from('leads').update({
        unsubscribed_whatsapp: true,
        unsubscribed_at: new Date().toISOString(),
        unsubscribed_reason: 'opt_out',
        notes: updatedNotes,
      }).eq('id', leadId)
      try {
        await supabase.from('whatsapp_messages').insert({
          org_id, instance_id: instanceId, lead_id: leadId, phone,
          direction: 'inbound', body: rawBody, external_id: externalId,
          status: 'delivered', sent_at: inboundSentAt,
        })
      } catch (e) {
        await logError(supabase, { functionName: 'whatsapp-webhook', error: e, orgId: org_id })
        console.error('[opt-out] falha ao salvar mensagem de opt-out:', e)
      }
      // Achado real (relatado pelo usuário, 2026-07-31): este é o caminho de
      // MAIOR confiança (match exato de "PARAR"/"STOP"/etc, sem precisar de
      // confirmação humana) — mas era o único que não avisava ninguém. O
      // caminho de confiança MÉDIA (detectOptOutSignal, mais abaixo) já
      // notificava a org. Sem isso, quem testasse o opt-out não via nenhuma
      // confirmação em lugar nenhum do sistema, mesmo o backend tendo
      // funcionado corretamente (unsubscribed_whatsapp já protegia os envios
      // via pode_contatar() em send-whatsapp — isto é só visibilidade).
      await supabase.from('notifications').insert({
        org_id,
        title: `🚫 ${optedOutLead?.name ?? 'Lead'} se descadastrou do WhatsApp`,
        body: 'Respondeu pedindo para parar de receber mensagens. Envios futuros para este contato foram bloqueados automaticamente.',
        type: 'warning',
        link: `/leads?id=${leadId}`,
        category: 'leads',
      }).then(({ error }) => {
        if (error) console.warn('[opt-out] notificação falhou:', error.message)
      })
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
    // Camada 6: mesma razão do OPT_OUT acima — detecção heurística de frase
    // interpreta texto livre; um clique não tem texto livre pra interpretar,
    // então nunca deve ser lido por este detector.
    try {
      signal = interactiveReply ? null : detectOptOutSignal(rawBody ?? '')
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
      await logError(supabase, { functionName: 'whatsapp-webhook', error: e, orgId: org_id })
      console.error('[opt-out-detection] falha na detecção (não bloqueia a mensagem):', e)
    }

    // Verifica se a última campanha enviada para este lead nesta instância é do tipo
    // 'marketing' — se sim, salva mensagem sem transcrição e sai sem disparar automações.
    // Feito ANTES da transcrição para não gastar créditos Whisper em respostas de marketing.
    //
    // Para campanhas normais a instância fica em campaigns.whatsapp_instance_id —
    // EXCETO em modo multi-instância (migration 199), onde cada recipient carrega
    // o próprio chip em campaign_recipients.whatsapp_instance_id e a campanha
    // fica com whatsapp_instance_id = NULL de propósito. Pra campanha legada
    // (single-instance) é o oposto: o recipient nunca recebe esse campo (fica
    // NULL pra sempre) e a instância real está em campaigns.whatsapp_instance_id.
    // Por isso os dois casos abaixo:
    // 1) recipient sem step_id (campanha simples): resolve a instância efetiva
    //    como whatsapp_instance_id do recipient OU, se nulo, da campanha pai —
    //    em JS (ver comentário abaixo), não dá pra fazer OR entre coluna
    //    própria e coluna de recurso embutido no filtro do PostgREST.
    // 2) recipient com step_id (sequência): filtra pela instância do step
    //    (sequência não faz split por chip — um step usa uma instância fixa).
    // `interactive` (jsonb do payload enviado) incluído no select — usado só
    // pra resolver a intenção declarada de um clique (Camada 5), abaixo.
    const { data: recentRecipientsSimple } = await supabase
      .from('campaign_recipients')
      .select('id, sent_at, campaign_id, interactive_degraded, whatsapp_instance_id, campaigns!inner(id, campaign_type, whatsapp_instance_id, interactive)')
      .eq('lead_id', leadId)
      .is('step_id', null)
      .in('status', ['enviado', 'abriu', 'clicou'])
      .order('sent_at', { ascending: false })
      .limit(5)

    const { data: lastRecipientStep } = await supabase
      .from('campaign_recipients')
      .select('id, sent_at, campaign_id, interactive_degraded, campaigns!inner(id, campaign_type), campaign_steps!inner(whatsapp_instance_id, interactive)')
      .eq('lead_id', leadId)
      .eq('campaign_steps.whatsapp_instance_id', instanceId)
      .not('step_id', 'is', null)
      .in('status', ['enviado', 'abriu', 'clicou'])
      .order('sent_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    // Determina qual recipient é mais recente entre os dois resultados
    type RecipientSimple = { id?: string; sent_at?: string; campaign_id?: string; interactive_degraded?: boolean; whatsapp_instance_id?: string | null; campaigns?: { id?: string; campaign_type?: string; whatsapp_instance_id?: string | null; interactive?: unknown } } | null
    type RecipientStep   = { id?: string; sent_at?: string; campaign_id?: string; interactive_degraded?: boolean; campaigns?: { id?: string; campaign_type?: string }; campaign_steps?: { interactive?: unknown } } | null

    // Resolve em JS: usa o chip do recipient quando setado (multi-instância),
    // cai pro da campanha quando não (legado). O array já vem ordenado por
    // sent_at desc — o primeiro que bater com a instância atual é o mais recente.
    const lastRecipientSimple = ((recentRecipientsSimple ?? []) as RecipientSimple[]).find(r =>
      (r?.whatsapp_instance_id ?? r?.campaigns?.whatsapp_instance_id) === instanceId
    ) ?? null
    const sentAtSimple = (lastRecipientSimple as RecipientSimple)?.sent_at ?? ''
    const sentAtStep   = (lastRecipientStep   as RecipientStep)?.sent_at   ?? ''
    const lastRecipient = sentAtSimple >= sentAtStep ? lastRecipientSimple : lastRecipientStep

    // `interactive` da campanha OU do step que gerou este clique — usado tanto
    // pra resolver a intenção declarada (Camada 5) quanto pra montar a linha
    // compacta de opções oferecidas (Camada 3), abaixo.
    const interactiveJson = lastRecipient === lastRecipientStep
      ? (lastRecipientStep as RecipientStep)?.campaign_steps?.interactive
      : (lastRecipientSimple as RecipientSimple)?.campaigns?.interactive

    // ── Camada 7 — resposta numérica a uma interativa degradada ──────────────
    // Fechada agora que a Fase 7 (envio) faz degradação de verdade e grava
    // `interactive_degraded` no recipient. Se a última interativa deste lead
    // caiu pro texto de fallback numerado (buildFallbackText) e o lead
    // respondeu só um número, resolve contra a MESMA ordem de opções antes da
    // IA ver — sem isto "3" é inclassificável. Nunca roda pra um clique real
    // (interactiveReply já veio estruturado nesse caso, não precisa resolver nada).
    if (!interactiveReply && lastRecipient?.interactive_degraded && /^\d+$/.test(rawBody.trim())) {
      const resolvedLabel = resolveDegradedNumericReply(interactiveJson, rawBody.trim())
      if (resolvedLabel) {
        console.log(`[whatsapp-webhook] resposta numérica "${rawBody.trim()}" resolvida pra "${resolvedLabel}" (interativa degradada) — lead=${leadId}`)
        rawBody = resolvedLabel
      }
    }

    // ── Camada 5 — intenção declarada no botão (Fase 6 da feature de interativas) ──
    // Só reply tem `intent` (ver src/shared/lib/interactive/types.ts ReplyButton.intent) —
    // list rows não têm.
    const declaredIntent: 'interessado' | 'sem_interesse' | 'talvez' | 'falar_humano' | 'parar' | null =
      interactiveReply?.kind === 'reply' ? resolveButtonIntent(interactiveJson, interactiveReply.id) : null

    // Populado sempre que há clique com recipient conhecido — inclusive
    // quando a intenção é 'parar' (métrica de clique nunca deve escamotear
    // o próprio opt-out; ver Fase 8).
    const clickCampaignId = (lastRecipient as { campaign_id?: string } | null)?.campaign_id
    const clickRecipientId = (lastRecipient as { id?: string } | null)?.id ?? null
    if (interactiveReply && clickCampaignId) {
      const { error: btnEventErr } = await supabase.from('campaign_button_events').insert({
        org_id, campaign_id: clickCampaignId, recipient_id: clickRecipientId,
        button_id: interactiveReply.id, button_label: interactiveReply.label,
        declared_intent: declaredIntent,
      })
      if (btnEventErr) console.error('[whatsapp-webhook] falha ao gravar campaign_button_events:', btnEventErr.message)
    }

    // intent:'parar' declarado explicitamente no botão — único caminho de
    // opt-out por clique (Camada 6). Mesma escrita do OPT_OUT por texto acima.
    if (declaredIntent === 'parar') {
      await supabase.from('leads').update({
        unsubscribed_whatsapp: true,
        unsubscribed_at: new Date().toISOString(),
        unsubscribed_reason: 'opt_out',
      }).eq('id', leadId)
      const { error: optOutBtnErr } = await supabase.from('whatsapp_messages').insert({
        org_id, instance_id: instanceId, lead_id: leadId, phone,
        direction: 'inbound', body: rawBody || interactiveReply?.label || '[mídia]', external_id: externalId,
        status: 'delivered', sent_at: inboundSentAt,
      })
      if (optOutBtnErr) console.error('[opt-out] falha ao salvar mensagem de opt-out por botão:', optOutBtnErr.message)
      continue
    }

    // Intenções mapeadas que não são 'parar' qualificam direto — grátis,
    // instantâneo, sem cota de IA (Camada 5). 'talvez' só sinaliza (nenhuma
    // mudança de status é segura o suficiente pra ser automática).
    if (declaredIntent) {
      await applyDeclaredIntentUpdate(supabase, leadId, org_id, declaredIntent)
    }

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
    // Nunca soma por CLIQUE — carrossel/lista podem gerar vários inbounds pro
    // mesmo lead (um por card/linha tocado), e cada um somaria +20, inflando
    // o score (3 toques = +60) sem representar 3x mais engajamento real.
    if (!signal && !interactiveReply) {
      supabase.rpc('increment_lead_score', { p_lead_id: leadId, p_delta: 20, p_factor: 'whatsapp_replied' })
        .then(() => {}, (e: unknown) => console.error('[whatsapp-webhook] increment_lead_score falhou:', e))
    }

    const isMarketingCampaign =
      (lastRecipient as { campaigns?: { campaign_type?: string } } | null)?.campaigns?.campaign_type === 'marketing'

    // Exceção do marketing (Camada 6): campanhas 'marketing' hoje bloqueiam
    // TODA automação pra resposta em texto — mas clique em botão é dado
    // estruturado, não risco de banimento por resposta "aparentar bot", e
    // sem esta exceção nenhuma automação/IA jamais veria um clique em
    // campanha de marketing (justamente onde a maioria das interativas roda,
    // por decisão do usuário de restringir a feature a marketing+sequência).
    if (isMarketingCampaign && !interactiveReply) {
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
        // Camadas 2-5 do contexto de IA: clique estruturado (nunca dentro de
        // message_body), a lista compacta de opções que foram oferecidas
        // (Camada 3) e a intenção já resolvida (se houver — evita que
        // actionAiQualifyLead gaste cota reclassificando o que o botão já
        // disse de forma exata).
        interactive_reply: interactiveReply,
        interactive_options: getInteractiveOptionLabels(interactiveJson),
        declared_intent: declaredIntent,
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

  // Achado real (pedido do usuário, 2026-07-31): um número não pode ficar
  // 'connected' em duas instâncias ao mesmo tempo — nem na mesma org, nem em
  // orgs diferentes. Essa checagem já existia em check-whatsapp-status (o
  // polling da tela de QR), mas este webhook — o caminho em tempo real que a
  // Evolution usa de verdade pra avisar de uma conexão — marcava 'connected'
  // sem checar nada. Ver _shared/wa-duplicate-phone.ts.
  if (newStatus === 'connected' && inst) {
    const result = await blockIfDuplicatePhone(supabase, EVO_URL, EVO_KEY, {
      instanceId, instanceName: inst.instance_name, orgId: inst.org_id,
    })
    if (result.isDuplicate) {
      console.warn(`[whatsapp-webhook] instância ${instanceId} bloqueada — número duplicado (já conectado em "${result.duplicateInstanceName}")`)
      return
    }
  }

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

  // Fase 7 do plano Anti-ban v3 — linha do tempo do chip. Só em transição
  // real de status (evita ruído se a Evolution reenviar o mesmo evento).
  if (inst && inst.status !== newStatus) {
    supabase.rpc('log_wa_instance_event', {
      p_org_id: inst.org_id, p_instance_id: instanceId,
      p_event_type: newStatus === 'connected' ? 'connection_established' : newStatus === 'disconnected' ? 'connection_lost' : 'connection_state_changed',
      p_detail: { from: inst.status, to: newStatus, evolution_state: state },
    }).then(() => {}, (e: unknown) => console.error('[antiban] log_wa_instance_event falhou:', e))
  }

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
// normalizePhone / isAudioMessage / extractBody / extractInteractiveReply
// movidos pra ./extract.ts (Fase 6 da feature de interativas).

// resolveButtonIntent / getInteractiveOptionLabels / resolveDegradedNumericReply
// movidos pra ./extract.ts (são puros — sem Deno.serve, testáveis por import direto).

// Qualificação determinística por clique (Camada 5) — sem chamar a IA, sem
// gastar cota. Mesma regra de irreversibilidade do actionAiQualifyLead em
// trigger-processor: 'descartado'/'vendido' só mudam por ação humana.
// 'talvez' deliberadamente não muda status — é hesitação, não sinal forte o
// bastante pra qualificar ou descartar automaticamente (ver Camada 4).
async function applyDeclaredIntentUpdate(
  supabase: ReturnType<typeof createClient>,
  leadId: string,
  orgId: string,
  intent: 'interessado' | 'sem_interesse' | 'talvez' | 'falar_humano',
) {
  try {
    if (intent === 'interessado') {
      await supabase.from('leads').update({ status: 'qualificado' })
        .eq('id', leadId).neq('status', 'descartado').neq('status', 'vendido')
      await supabase.rpc('increment_lead_score', { p_lead_id: leadId, p_delta: 30, p_factor: 'botao_interessado' })
        .then(() => {}, (e: unknown) => console.error('[declared-intent] increment_lead_score falhou:', e))
    } else if (intent === 'sem_interesse') {
      // Fase 8.7 (Ultimate Code Review, ALTO): faltava a mesma guarda que o
      // ramo 'interessado' já tem — sem ela, um clique em "sem interesse"
      // sobrescrevia um lead já marcado 'vendido', contrariando a regra de
      // irreversibilidade documentada acima da função.
      await supabase.from('leads').update({ status: 'descartado' })
        .eq('id', leadId).neq('status', 'vendido')
    } else if (intent === 'falar_humano') {
      const { data: leadRow } = await supabase.from('leads').select('name').eq('id', leadId).maybeSingle()
      const { error: notifErr } = await supabase.from('notifications').insert({
        org_id: orgId,
        title: `💬 ${leadRow?.name ?? 'Lead'} quer falar com um humano`,
        body: 'Clicou em um botão de "falar com atendente" numa campanha de WhatsApp.',
        type: 'info',
        link: `/leads?id=${leadId}`,
        category: 'leads',
      })
      if (notifErr) console.error('[declared-intent] falha ao notificar falar_humano:', notifErr.message)
    }
    // 'talvez': sem escrita — clique já registrado em campaign_button_events.
  } catch (e) {
    await logError(supabase, { functionName: 'whatsapp-webhook', error: e, orgId: orgId })
    console.error(`[declared-intent] falha ao aplicar intent=${intent} lead=${leadId}:`, e)
  }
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

  const audioMsg = msg.message?.audioMessage ?? msg.message?.pttMessage
  // Fase 9.2 (ALTO): o custo real da API Whisper escala com a duração do
  // áudio (~US$0,006/min), mas o peso cobrado era 0.2 fixo pra qualquer
  // duração — um áudio de 40 minutos custava o mesmo que um de 5 segundos.
  // `audioMessage.seconds` já vem no payload da Evolution; usa como base do
  // peso (piso de 0.2, cobrindo o custo mínimo de qualquer chamada).
  const durationSeconds = audioMsg?.seconds ?? 0
  const weight = Math.max(0.2, 0.2 * Math.ceil(durationSeconds / 30))

  const quota = await checkAndConsumeAiQuota(sb, orgId, weight)
  if (!quota.ok) {
    console.warn(`[transcribe] cota de IA esgotada — org=${orgId} reason=${quota.reason} — salvando mensagem sem transcrição`)
    return null
  }

  try {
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
    // verbose_json traz o campo `duration` (segundos) sem custo/latência
    // extra — necessário pra calcular o gasto real do Whisper, que cobra
    // por minuto de áudio, não por token. Ver ai-pricing.ts.
    form.append('response_format', 'verbose_json')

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

    const whisperJson = await whisperRes.json() as { text?: string; duration?: number }
    const transcript = whisperJson.text?.trim() ?? ''
    // Duração vem em segundos (float) — custo é proporcional ao segundo,
    // nunca arredondado pra minuto cheio (a maioria dos áudios reais dura
    // segundos, não minutos — arredondar pra cima infla o custo real).
    await logAiUsage(sb, {
      orgId,
      usageSite: 'whatsapp_audio_transcription',
      provider: 'openai',
      model: 'whisper-1',
      audioSeconds: whisperJson.duration,
    })
    console.log(`[transcribe] áudio transcrito (${transcript.length} chars): "${transcript.slice(0, 80)}"`)
    return transcript || null
  } catch (err) {
    await logError(sb, { functionName: 'whatsapp-webhook', error: err, orgId: orgId })
    console.error('[transcribe] erro inesperado:', err instanceof Error ? err.message : String(err))
    return null
  }
}

async function findLead(
  supabase: ReturnType<typeof createClient>,
  phone: string,
  org_id: string,
): Promise<{ id: string; unsubscribed_whatsapp: boolean } | null> {
  // Fase 9.4 (Ultimate Code Review — achado piorou pra CRÍTICO na verificação
  // ao vivo): o código antigo comparava um sufixo de DÍGITOS PUROS contra a
  // coluna `leads.phone`, que em produção é gravada com pontuação humana
  // ("+55 81 98767-8250" — confirmado em 110 de 111 leads). O hífen do
  // celular cai dentro da janela dos últimos 8 caracteres, então
  // `ILIKE '%87678250'` NUNCA batia pra esse formato — confirmado ao vivo
  // (`SELECT '+55 81 98767-8250' ILIKE '%87678250'` retorna false). Na
  // prática, quase toda resposta real de cliente era descartada em silêncio.
  //
  // Fix: compara contra `leads.phone_digits` (coluna gerada, migration 389,
  // sempre dígitos puros) usando candidatos EXATOS — com/sem DDI, com/sem o
  // 9º dígito do celular — em vez do sufixo fuzzy de 8 dígitos, que também
  // colidia números de DDDs diferentes que só coincidiam no final (segunda
  // metade do achado 9.4).
  const digits = phone.replace(/\D/g, '')
  const withoutDDI = digits.length >= 12 && digits.startsWith('55') ? digits.slice(2) : digits
  const ddd = withoutDDI.slice(0, 2)
  const subscriber = withoutDDI.slice(2)
  const candidates = new Set<string>([digits, withoutDDI])
  if (subscriber.length === 9 && subscriber.startsWith('9')) {
    const without9 = subscriber.slice(1)
    candidates.add(`55${ddd}${without9}`)
    candidates.add(`${ddd}${without9}`)
  } else if (subscriber.length === 8) {
    const with9 = `9${subscriber}`
    candidates.add(`55${ddd}${with9}`)
    candidates.add(`${ddd}${with9}`)
  }

  const { data } = await supabase
    .from('leads')
    .select('id, unsubscribed_whatsapp')
    .eq('org_id', org_id)
    .in('phone_digits', Array.from(candidates))
    .order('created_at', { ascending: false }) // mais recente em caso de duplicata legítima
    .limit(1)
    .maybeSingle()

  if (!data) {
    // Fase 9.4: antes descartado sem nenhum rastro — pelo menos loga, pra
    // dar visibilidade em caso de investigação (número realmente não
    // cadastrado, ou um formato de telefone ainda não coberto pelos
    // candidatos acima).
    console.warn(`[whatsapp-webhook] findLead: nenhum lead encontrado para org=${org_id} (número não cadastrado ou formato não coberto)`)
    return null
  }
  return { id: data.id, unsubscribed_whatsapp: data.unsubscribed_whatsapp ?? false }
}
