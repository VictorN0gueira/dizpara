// Webhook de entrada da API oficial do WhatsApp (Meta Cloud API). Espelha o
// contrato observável de whatsapp-webhook/index.ts (canal Evolution) --
// mesmas linhas em whatsapp_messages, mesmas 3 camadas de opt-out, mesmas
// chamadas ao trigger-processor -- mas o payload/autenticação são
// completamente diferentes (ver extract-meta.ts e _shared/whatsapp/verify-signature.ts).
//
// Autenticação em 2 mecanismos:
//   GET  -- handshake de configuração do webhook no painel da Meta
//           (hub.mode/hub.verify_token/hub.challenge)
//   POST -- toda entrega real de evento, assinada com HMAC-SHA256
//           (X-Hub-Signature-256), corpo inteiro, com o App Secret.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { verifyMetaSignature, timingSafeEqual } from '../_shared/whatsapp/verify-signature.ts'
import { markMetaMessageAsRead } from '../_shared/whatsapp/provider.ts'
import { detectOptOutSignal } from '../_shared/optOut/detect.ts'
import { applyOptOutSignal } from '../_shared/optOut/apply.ts'
import { logError } from '../_shared/log-error.ts'
import { reportToSentry } from '../_shared/sentry-report.ts'
import {
  extractMessageBody, extractMediaInfo, isStructuredReply,
  extractInteractiveReply, parseDizparaPayload,
  type MetaMessage, type MetaStatus,
} from './extract-meta.ts'
import {
  getInteractiveOptionLabels, applyDeclaredIntentUpdate,
} from '../_shared/interactive-intent.ts'
import { resolveClickDeclaredIntent } from './resolve-click-intent.ts'
import { handleAccountUpdate } from './account-update.ts'
import { handleTemplateStatusUpdate } from './template-status-update.ts'
import { capItemsPerChange, MAX_ITEMS_PER_CHANGE } from './cap-items-per-change.ts'
import { handleMessageEcho } from './handle-echo.ts'
import { handleContactSync } from './handle-contact-sync.ts'
import { handleHistorySync } from './handle-history-sync.ts'
import { handleStatuses } from './handle-statuses.ts'
import { metaGraphGet, fetchBinaryWithBearer } from '../_shared/whatsapp/meta.ts'
import { checkAndConsumeAiQuota } from '../_shared/aiQuota.ts'
import { logAiUsage } from '../_shared/log-ai-usage.ts'
import { formatBrtDateTime } from '../_shared/brt-time.ts'
import { bsuidCaptureStatusesEnabled, bsuidSupportEnabled } from '../_shared/whatsapp/bsuid-flags.ts'
import { captureStatusPairs } from './capture-status-pairs.ts'
import { findLeadByIdentity, linkIdentities, sanitizeBsuid, type LinkParams } from '../_shared/whatsapp/lead-identity.ts'
import { handleSystemMessage } from './handle-system-message.ts'
import { handleUserIdUpdate } from './handle-user-id-update.ts'
import { notifyUnidentifiedStopRequest } from './unidentified-stop-request.ts'
import { stringifyForLog } from '../_shared/whatsapp/log-redact.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const META_APP_SECRET = Deno.env.get('META_APP_SECRET')
const META_WEBHOOK_VERIFY_TOKEN = Deno.env.get('META_WEBHOOK_VERIFY_TOKEN')

// Corpo acima disso é rejeitado ANTES de qualquer processamento -- defesa
// contra amplificação de custo/DoS num endpoint público sem autenticação
// prévia. Achado real da revisão de segurança da Task 6 (Bloco A): um guard
// baseado só no header Content-Length (o padrão originalmente copiado de
// whatsapp-webhook/index.ts:59-62) é contornável via Transfer-Encoding:
// chunked -- mesma classe de bug já encontrada e corrigida 2x neste projeto
// (collect-leads/index.ts, submit-capture-form/index.ts). Por isso o corpo é
// lido em stream contando bytes reais (readBodyLimited abaixo), nunca
// confiando no header declarado pelo cliente.
const MAX_BODY_BYTES = 256_000

// Teto de eventos processados por requisição -- achado real da revisão de
// segurança da Task 6: mesmo dentro de MAX_BODY_BYTES, um payload com muitos
// `changes[]` pequenos gera 1 SELECT + 1 RPC por item, sem limite, num loop
// sequencial. Generoso o bastante pra qualquer lote real que a Meta envia
// (raramente mais de uma dezena de eventos por entrega), mas fecha a
// amplificação antes que a Task 7 torne cada iteração muito mais cara
// (grava em banco, pode chamar Whisper/OpenAI).
const MAX_CHANGES_PER_REQUEST = 200

// Lê o corpo em stream, contando bytes reais, e aborta assim que ultrapassa
// maxBytes -- nunca confia no header Content-Length (ver comentário de
// MAX_BODY_BYTES acima). Mesmo padrão já usado em collect-leads/index.ts e
// submit-capture-form/index.ts.
async function readBodyLimited(req: Request, maxBytes: number): Promise<string> {
  const reader = req.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new Error('PAYLOAD_TOO_LARGE')
      }
      chunks.push(value)
    }
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(merged)
}

// Shape estável da Meta Cloud API pra qualquer tipo de evento de webhook --
// `field` diz qual sub-shape `value` tem (messages, statuses, account_update,
// message_template_status_update). Ver tabela completa na Task 7.
interface MetaWebhookValue {
  messaging_product?: string
  metadata?: { display_phone_number?: string; phone_number_id?: string }
  // BSUID (Meta, desde abril/2026): `wa_id` é opcional; `user_id`/`parent_user_id`
  // identificam o usuário; `username` vem DENTRO de `profile`.
  contacts?: Array<{ profile?: { name?: string; username?: string }; wa_id?: string; user_id?: string; parent_user_id?: string }>
  messages?: unknown[]
  statuses?: unknown[]
  [key: string]: unknown
}
interface MetaWebhookChange {
  value: MetaWebhookValue
  field: string
}
interface MetaWebhookEntry {
  id: string
  changes?: MetaWebhookChange[]
}

// Regex EXATA da Camada 1 do webhook Evolution (whatsapp-webhook/index.ts:347)
// -- mantida idêntica de propósito, não uma versão "equivalente". Foi
// cogitado usar `\b...\b` (match por substring) durante a escrita deste
// arquivo, mas descartado na revisão: "cancela minha reunião amanhã" contém
// a palavra "cancela" e dispararia opt-out PERMANENTE (unsubscribed_whatsapp
// = true, irreversível sem ação manual) sem nenhuma relação com o WhatsApp
// da empresa. Por isso o match exige que a mensagem INTEIRA (trimmed) seja
// EXATAMENTE uma destas palavras -- qualquer coisa mais ambígua cai pra
// Camada 3 (detectOptOutSignal), que só PAUSA (reversível, exige confirmação
// humana) em vez de descadastrar de vez.
const OPT_OUT = /^(sair|stop|parar|descadastrar|cancelar|unsubscribe|remover|nao quero|não quero)$/i

const OPENAI_API_KEY = Deno.env.get('OPENAI_API_KEY')
// Limite sobre os BYTES DECODIFICADOS do áudio -- equivalente ao teto de
// whatsapp-webhook/index.ts:990 (5MB), que lá é aplicado sobre o tamanho da
// STRING base64 (6.666.667 chars ≈ 5MB decodificado) porque a Evolution
// manda o áudio inline em base64. Aqui o binário já chega puro via
// fetchBinaryWithBearer, então o limite é direto em bytes, sem conversão.
const MAX_AUDIO_BYTES = 5 * 1024 * 1024

// Clonado da parte reutilizável de transcribeAudio (whatsapp-webhook/index.ts:937-1048)
// -- cota de IA, chamada ao Whisper e log de custo são idênticos; só a
// OBTENÇÃO do áudio muda (Meta: GET /{media-id} -> URL temporária -> GET
// autenticado com Bearer NOS DOIS PASSOS -- armadilha real documentada no
// CLAUDE.md deste projeto: a URL temporária TAMBÉM exige
// Authorization: Bearer, nunca base64 inline como a Evolution manda).
//
// Peso fixo de 0.2 (mesmo piso mínimo usado pelo canal Evolution) -- ao
// contrário da Evolution, o payload de áudio da Meta (MetaAudioMessage em
// extract-meta.ts) não tem campo de duração, então não há como calibrar o
// peso pela duração real ANTES da chamada paga ao Whisper (a cota precisa
// ser reservada antes, nunca depois -- ver checkAndConsumeAiQuota em
// _shared/aiQuota.ts). Usar o piso é a opção conservadora: nunca subestima
// o custo de um áudio curto, mesmo sem capturar o custo real de áudios
// muito longos.
//
// Igual ao original: NÃO chama refundAiQuota em nenhum caminho de falha
// (confirmado por grep -- transcribeAudio original também nunca reembolsa;
// diferente de qualify-leads-manual/classify-lead-responses, que reembolsam
// desde a Fase 9.3). Clonado fielmente, não "corrigido" -- reembolsar aqui
// sem que o original reembolse criaria uma nova divergência de
// comportamento entre os dois canais, o oposto do objetivo desta task.
// deno-lint-ignore no-explicit-any
async function transcribeMetaAudio(supabase: any, orgId: string, instanceId: string, mediaId: string, mimeType: string): Promise<string | null> {
  if (!OPENAI_API_KEY) {
    console.warn('[meta-whatsapp-webhook][transcribe] OPENAI_API_KEY não configurado -- áudio ignorado')
    return null
  }

  // Pagamento em dia (2026-10-04): mesmo motivo do whatsapp-webhook — Whisper usa a chave OpenAI
  // da plataforma, então org cancelada/inadimplente não transcreve. Fail-closed.
  const { data: subStatus } = await supabase.rpc('check_subscription_active', { p_org_id: orgId })
  if (subStatus !== 'ok') {
    console.warn(`[meta-whatsapp-webhook][transcribe] assinatura não está em dia -- org=${orgId} status=${subStatus} -- salvando mensagem sem transcrição`)
    return null
  }

  const quota = await checkAndConsumeAiQuota(supabase, orgId, 0.2)
  if (!quota.ok) {
    console.warn(`[meta-whatsapp-webhook][transcribe] cota de IA esgotada -- org=${orgId} reason=${quota.reason} -- salvando mensagem sem transcrição`)
    return null
  }

  try {
    const { data: accessToken, error: tokenError } = await supabase.rpc('get_meta_token', { p_instance_id: instanceId })
    if (tokenError || !accessToken) {
      console.warn('[meta-whatsapp-webhook][transcribe] token da Meta indisponível')
      return null
    }

    const metaRes = await metaGraphGet(`/${encodeURIComponent(mediaId)}`, accessToken as string)
    if (!metaRes.ok) {
      console.warn(`[meta-whatsapp-webhook][transcribe] GET /{media-id} retornou ${metaRes.status}`)
      return null
    }
    const mediaMeta = JSON.parse(metaRes.rawBody) as { url?: string }
    if (!mediaMeta.url) {
      console.warn('[meta-whatsapp-webhook][transcribe] resposta de metadados sem url')
      return null
    }

    const binaryRes = await fetchBinaryWithBearer(mediaMeta.url, accessToken as string, MAX_AUDIO_BYTES)
    if (!binaryRes.ok || !binaryRes.bytes) {
      console.warn(`[meta-whatsapp-webhook][transcribe] download do áudio falhou: ${binaryRes.errorText}`)
      return null
    }

    // Mesmo tratamento de MIME de whatsapp-webhook/index.ts:1002-1004 --
    // remove parâmetros de codec (ex.: '; codecs=opus') pra extrair a
    // extensão real e não fazer o Whisper rejeitar o arquivo.
    const cleanMime = mimeType.split(';')[0].trim()
    const ext = cleanMime.split('/')[1] ?? 'ogg'
    // `binaryRes.bytes` é `Uint8Array<ArrayBufferLike>` (tipo declarado em
    // MetaBinaryResult) -- Blob exige `ArrayBufferView<ArrayBuffer>`. Copia
    // pra um Uint8Array novo (sempre `ArrayBuffer` puro) em vez de repassar
    // o buffer original, resolvendo o erro de tipo sem `as`/cast que
    // mascararia uma incompatibilidade real em runtime (SharedArrayBuffer).
    const audioBlob = new Blob([new Uint8Array(binaryRes.bytes)], { type: cleanMime })

    const form = new FormData()
    form.append('file', audioBlob, `audio.${ext}`)
    form.append('model', 'whisper-1')
    form.append('language', 'pt') // português -- melhora acurácia e reduz custo de inferência
    // verbose_json traz o campo `duration` (segundos) sem custo/latência
    // extra -- necessário só pro log de custo (logAiUsage), não pra cota
    // (que já foi reservada acima com peso fixo).
    form.append('response_format', 'verbose_json')

    const whisperRes = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${OPENAI_API_KEY}` },
      body: form,
      signal: AbortSignal.timeout(30_000),
    })
    if (!whisperRes.ok) {
      const errText = await whisperRes.text().catch(() => '')
      console.error(`[meta-whatsapp-webhook][transcribe] Whisper retornou ${whisperRes.status}: ${errText.slice(0, 200)}`)
      return null
    }

    const whisperJson = await whisperRes.json() as { text?: string; duration?: number }
    const transcript = whisperJson.text?.trim() ?? ''
    await logAiUsage(supabase, {
      orgId, usageSite: 'whatsapp_audio_transcription', provider: 'openai', model: 'whisper-1',
      audioSeconds: whisperJson.duration,
    })
    console.log(`[meta-whatsapp-webhook][transcribe] áudio transcrito (${transcript.length} chars): "${transcript.slice(0, 80)}"`)
    return transcript || null
  } catch (err) {
    await logError(supabase, { functionName: 'meta-whatsapp-webhook', error: err, orgId })
    console.error('[meta-whatsapp-webhook][transcribe] erro inesperado:', err instanceof Error ? err.message : String(err))
    return null
  }
}

// handleAccountUpdate mora em account-update.ts (Bloco E, Task 2) -- extraído
// pra fora deste arquivo porque index.ts chama `Deno.serve(...)` no escopo do
// módulo, e importar este arquivo diretamente num teste exigiria
// `--allow-net` (permissão que o comando de teste padrão deste projeto não
// concede). Ver comentário completo no topo de account-update.ts.

// handleTemplateStatusUpdate mora em template-status-update.ts (Bloco 7,
// Fase 2, achado de revisão HIGH pós-commit 252f21a) -- extraído pelo mesmo
// motivo de account-update.ts (Deno.serve no escopo do módulo exige
// --allow-net num teste que importe index.ts diretamente). Ver comentário
// completo no topo de template-status-update.ts, incluindo o bug real de
// resolução de org_id que motivou a extração.

// handleStatuses mora em handle-statuses.ts (achado real 2026-09-28: o
// branch 'failed' precisou de tratamento especial pra billing_not_configured
// assíncrono -- ver _shared/whatsapp/campaign-billing-pause.ts) -- extraído
// pelo mesmo motivo de account-update.ts/template-status-update.ts/etc.
// (Deno.serve no escopo do módulo exige --allow-net num teste que importe
// index.ts direto). Ver comentário completo no topo de handle-statuses.ts.

// asDeclaredIntent/resolveClickDeclaredIntent (Camada 5) moraram aqui e
// foram extraídos pra ./resolve-click-intent.ts (Bloco 7, Fase 3,
// Sub-tarefa 5.7) -- mesmo motivo de account-update.ts/
// template-status-update.ts/handle-echo.ts/etc.: index.ts chama
// Deno.serve(...) no escopo do módulo, então importar index.ts direto num
// teste exigiria --allow-net. Extrair essa lógica pura permite testá-la por
// import direto, sem essa permissão.

// Trata mensagens de texto/mídia/clique recebidas -- as 3 camadas de opt-out
// abaixo espelham whatsapp-webhook/index.ts linha por linha (ver comentário
// de cada camada). Áudio é transcrito via transcribeMetaAudio logo antes do
// INSERT canônico (ver comentário na seção correspondente abaixo, Task 8) --
// as demais mídias (imagem/vídeo/documento/sticker) continuam gravando só o
// placeholder '[mídia]', fora do escopo desta task.
async function handleMessages(
  // deno-lint-ignore no-explicit-any
  supabase: any, messages: MetaMessage[], instanceId: string, orgId: string, phoneNumberId: string,
  wabaId?: string, contacts?: MetaWebhookValue['contacts'],
): Promise<void> {
  // BSUID (Tasks 10-11): pares BSUID <-> lead a gravar DEPOIS de processar todas as
  // mensagens do payload (best-effort; nunca atrasa nem altera o processamento).
  const pendingLinks = new Map<string, LinkParams>()
  for (const msg of messages) {
    const phone = msg.from // já vem em E.164 sem "+" (ex.: "5581999999999") -- sem normalizePhone/@s.whatsapp.net como na Evolution
    // Interruptor BSUID_SUPPORT (desligado por padrão): desligado, tudo que é
    // BSUID abaixo some e o fluxo é exatamente o de antes do BSUID.
    const bsuidOn = bsuidSupportEnabled()
    // `hasBsuid` só alimenta o aviso de descarte (valor cru, para o log de sempre).
    const hasBsuid = Boolean(msg.from_user_id || msg.from_parent_user_id)
    // Identificadores VALIDADOS antes de qualquer uso (achado da revisão da Task 30): um
    // BSUID fora do padrão nunca pode derrubar o INSERT da mensagem (CHECK da 602; o
    // dedup já foi gravado e a Meta não reenvia) -- vira `null`. Desligado: sempre null.
    const fromBsuid = bsuidOn ? sanitizeBsuid(msg.from_user_id) : null
    const fromParentBsuid = bsuidOn ? sanitizeBsuid(msg.from_parent_user_id) : null
    // Mensagem `system` (usuário trocou de número => BSUID novo): SÓ com o
    // interruptor ligado deixa de ser tratada como inbound normal (linha vazia,
    // +score, automação) e passa a atualizar a identidade. Desligado: como hoje.
    if (bsuidOn && msg.type === 'system') {
      await handleSystemMessage(supabase, msg, { instanceId, orgId, wabaId }, {
        findLeadByPhone: p => findLead(supabase, p, orgId),
      })
      continue
    }
    // Sem telefone o contato só é identificável por `from_user_id` válido (o BSUID pai sozinho
    // nem entra: a mensagem não teria nem `phone` nem `contact_bsuid` e violaria o CHECK).
    if (!phone && !fromBsuid) {
      // `from` é opcional desde abril/2026 (BSUID). Sem telefone e sem suporte
      // a BSUID ligado: descarta como sempre, mas deixa de ser em silêncio.
      // NÃO logar o wamid nem o BSUID/username: o wamid do WhatsApp embute o
      // telefone do usuário em base64 (justamente o dado que a Meta ocultou) e
      // BSUID/username são dado pessoal em log persistente.
      console.warn(`[meta-whatsapp-webhook] mensagem sem telefone (from ausente) descartada -- instance=${instanceId} type=${String(msg.type).slice(0, 32)} com_bsuid=${hasBsuid}`)
      continue
    }

    // Dedup atômico -- mesma tabela/padrão do webhook Evolution
    // (whatsapp-webhook/index.ts:252-284). wamid é sempre presente na Meta
    // (diferente da Evolution, que às vezes manda key.id nulo).
    const { error: dedupErr } = await supabase.from('whatsapp_webhook_dedup').insert({ org_id: orgId, external_id: msg.id })
    if (dedupErr) continue // unique_violation = evento já processado

    // Telefone presente => caminho de HOJE (findLead por telefone, inalterado).
    // O BSUID só entra onde a mensagem seria descartada: sem telefone, ou com
    // telefone que não acha lead (ex.: o usuário trocou de número).
    const leadByPhone = phone ? await findLead(supabase, phone, orgId) : null
    let lead = leadByPhone
    if (!lead && (fromBsuid || fromParentBsuid)) {
      lead = await findLeadByIdentity(supabase, { orgId, bsuid: fromBsuid, parentBsuid: fromParentBsuid })
    }
    if (!lead) {
      if (!phone) {
        console.warn(`[meta-whatsapp-webhook] mensagem só com BSUID sem lead correspondente -- descartada instance=${instanceId}`)
        // Pedido de PARAR de quem não conseguimos identificar (o par BSUID <-> telefone ainda
        // não foi capturado): antes sumia em silêncio e o lead seguia contactável por telefone.
        // Agora a org é avisada, SEM nenhum dado pessoal na notificação (achado da Task 30).
        const stopText = extractMessageBody(msg)
        if (!isStructuredReply(msg) && (OPT_OUT.test(stopText.trim()) || detectOptOutSignal(stopText)?.level === 'optout')) {
          await notifyUnidentifiedStopRequest(supabase, orgId)
        }
      }
      continue // CRM de prospecção -- nunca cria lead a partir de mensagem recebida
    }

    // Colunas de contato gravadas junto com a mensagem: objeto VAZIO (nenhuma
    // chave nova nos INSERTs) com o interruptor desligado ou sem BSUID válido.
    const contactCols = (fromBsuid || fromParentBsuid)
      ? { contact_bsuid: fromBsuid, contact_parent_bsuid: fromParentBsuid }
      : {}
    // Vínculo oportunista: o TELEFONE achou o lead e o payload trouxe o BSUID.
    if (leadByPhone && fromBsuid) {
      pendingLinks.set(fromBsuid, {
        orgId, leadId: leadByPhone.id, wabaId: wabaId ?? null, bsuid: fromBsuid,
        parentBsuid: fromParentBsuid,
        username: contacts?.find(c => c.user_id === msg.from_user_id)?.profile?.username ?? null,
        via: 'inbound',
      })
    }

    const isStructured = isStructuredReply(msg)
    const body = extractMessageBody(msg)
    const mediaInfo = extractMediaInfo(msg)
    // Bloco 7 (Fase 3): clique estruturado (botão de template ou interativa
    // livre) extraído cedo -- usado mais abaixo pela cascata de resolução de
    // origem, pela intenção declarada (Camada 5) e pelo payload real mandado
    // ao trigger-processor. `dizparaPayload` só é não-null quando o clique
    // veio de um botão de TEMPLATE gerado pelo DizPara (payload
    // `dzp1.<indice>.<intent|->` -- ver _shared/whatsapp/template-send.ts);
    // clique em interativa livre nunca tem esse formato de id.
    const interactiveReply = extractInteractiveReply(msg)
    const dizparaPayload = interactiveReply ? parseDizparaPayload(interactiveReply.id) : null
    // Corpo "simples" -- usado nos early-continues abaixo (guard LGPD,
    // Camada 2, campanha marketing), que só gravam a mensagem para
    // auditoria/histórico e NUNCA disparam automação. Nunca transcreve
    // áudio aqui, de propósito -- ver o cálculo de `finalBody` (com
    // transcrição) logo antes do INSERT canônico mais abaixo, que só roda
    // depois desses guards terem passado (mesmo padrão do canal Evolution:
    // não gastar créditos Whisper numa mensagem que não vai virar
    // automação de qualquer forma).
    const simpleBody = body || (mediaInfo?.isAudio ? '[áudio]' : mediaInfo ? '[mídia]' : '')
    const sentAtIso = new Date(Number(msg.timestamp) * 1000).toISOString()

    // ─── Camada 1: regex direto de opt-out (só roda se NÃO for clique estruturado) ───
    // Mesma lógica de whatsapp-webhook/index.ts:348-401: preserva notas
    // existentes (nunca sobrescreve), grava unsubscribed_at/unsubscribed_reason
    // (lidos pelo módulo de direitos LGPD -- migrations 086/342), e notifica a
    // org com link pro lead (/leads?id=... -- única rota real; /leads/:id não
    // existe no router do app, confirmado em src/app/App.tsx).
    if (!isStructured && OPT_OUT.test(body.trim())) {
      const { data: optedOutLeadRaw } = await supabase
        .from('leads').select('name, notes').eq('id', lead.id).maybeSingle()
      const optedOutLead = optedOutLeadRaw as { name: string | null; notes: string | null } | null
      const now = new Date()
      // Nota lida pelo CLIENTE no lead: horário de Brasília, nunca UTC.
      const dateStr = formatBrtDateTime(now)
      const noteText = `Descadastrado via WhatsApp (API oficial) em ${dateStr} (horário de Brasília).\n\nO lead respondeu pedindo para parar de receber mensagens.`
      const existingNotes = (optedOutLead?.notes ?? '').trim()
      const updatedNotes = existingNotes ? `${existingNotes}\n${noteText}` : noteText

      await supabase.from('leads').update({
        unsubscribed_whatsapp: true,
        unsubscribed_at: new Date().toISOString(),
        unsubscribed_reason: 'opt_out',
        notes: updatedNotes,
      }).eq('id', lead.id)
      const { error: optOutMsgErr } = await supabase.from('whatsapp_messages').insert({
        org_id: orgId, instance_id: instanceId, lead_id: lead.id, phone, ...contactCols,
        direction: 'inbound', body, external_id: msg.id, status: 'delivered', sent_at: sentAtIso,
      })
      if (optOutMsgErr) console.error('[meta-whatsapp-webhook][opt-out] falha ao salvar mensagem de opt-out:', optOutMsgErr.message)
      const { error: optOutNotifErr } = await supabase.from('notifications').insert({
        org_id: orgId,
        title: `🚫 ${optedOutLead?.name ?? 'Lead'} se descadastrou do WhatsApp`,
        body: 'Respondeu pedindo para parar de receber mensagens. Envios futuros para este contato foram bloqueados automaticamente.',
        type: 'warning',
        link: `/leads?id=${lead.id}`,
        category: 'leads',
      })
      if (optOutNotifErr) console.warn('[meta-whatsapp-webhook][opt-out] notificação falhou:', optOutNotifErr.message)
      continue
    }

    // ─── Guard LGPD: revalidar opt-out direto no banco (whatsapp-webhook/index.ts:403-416) ───
    // `lead.unsubscribed_whatsapp` veio do findLead no início do loop -- pode
    // estar stale se um opt-out ocorreu em requisição paralela (ex.: um
    // segundo wamid do mesmo lead processado por uma invocação concorrente
    // desta função, ou opt-out manual pela UI entre o findLead e aqui).
    const { data: freshLead } = await supabase
      .from('leads').select('unsubscribed_whatsapp').eq('id', lead.id).single()
    if (freshLead?.unsubscribed_whatsapp) {
      await supabase.from('whatsapp_messages').insert({
        org_id: orgId, instance_id: instanceId, lead_id: lead.id, phone, ...contactCols,
        direction: 'inbound', body: simpleBody, external_id: msg.id, status: 'delivered', sent_at: sentAtIso,
      })
      continue
    }

    // ─── Camada 2: já estava opt-out (evita reprocessar automação em race condition) ───
    if (lead.unsubscribed_whatsapp) {
      await supabase.from('whatsapp_messages').insert({
        org_id: orgId, instance_id: instanceId, lead_id: lead.id, phone, ...contactCols,
        direction: 'inbound', body: simpleBody, external_id: msg.id, status: 'delivered', sent_at: sentAtIso,
      })
      continue
    }

    // ─── Camada 3: heurística sem regex exato (detectOptOutSignal) ───
    // Envolvida em try/catch (whatsapp-webhook/index.ts:440-470) -- uma
    // falha aqui (ex.: erro de rede num insert) nunca deve abortar o
    // processamento do resto das mensagens deste payload, que pode conter
    // entries de várias orgs/instâncias na mesma entrega da Meta.
    // Detector novo (3 níveis). applyOptOutSignal CHECA o `error` do PostgREST
    // e nunca lança. `signal` fica no escopo externo porque a sentinela de
    // engajamento (abaixo) precisa saber se já detectamos um pedido de parar
    // para não pontuar.
    const signal = !isStructured ? detectOptOutSignal(body) : null
    if (signal) {
      const r = await applyOptOutSignal({ supabase, signal, leadId: lead.id, orgId, channel: 'whatsapp' })
      if (r.error) {
        await logError(supabase, { functionName: 'meta-whatsapp-webhook', error: r.error, orgId })
        console.error('[meta-whatsapp-webhook][opt-out-detection] falha ao aplicar sinal:', r.error.message)
      }
    }

    // ─── Correlação com campanha -- cascata de resolução de origem em 3
    // níveis (Bloco 7, Fase 3), na ordem, parando no primeiro que resolver:
    //
    // Nível 1 -- rápido, via `context.id` (wamid da mensagem ORIGINAL que o
    // lead respondeu). Cobre tanto campanha simples quanto sequência (step),
    // porque `wa_message_id` é gravado no recipient em ambos os casos.
    //
    // Nível 2 -- automações/fluxos, via `whatsapp_messages.external_id` +
    // `interactive_sent` (trigger-processor/flow-processor mandando
    // interativa direto, fora de campaign_recipients). Só alimenta
    // declaredIntent/interactive_options -- nunca grava campaign_button_events
    // (que exige campaign_id NOT NULL, migration 307).
    //
    // Nível 3 -- heurística existente (fallback): mesmo padrão de 2 queries
    // (recipient direto + sequência via step) + "mais recente por sent_at"
    // que o Evolution já usa (whatsapp-webhook/index.ts:510-542) -- antes
    // desta task só a variante "simples" existia aqui (comentário antigo:
    // "sequência/interativa via Meta ainda não existe"). Esta query SEMPRE
    // roda, mesmo quando o Nível 1/2 já resolveu, porque `lastRecipient`
    // também alimenta a sentinela de engajamento e o gate de campanha
    // 'marketing' logo abaixo -- não é só fallback de origem.
    let originCampaignId: string | null = null
    let originRecipientId: string | null = null
    let originInteractiveJson: unknown = null

    const contextId = msg.context?.id ?? null
    if (contextId) {
      const { data: recipientByWaId } = await supabase
        .from('campaign_recipients')
        .select('id, campaign_id, campaigns(interactive), campaign_steps(interactive)')
        .eq('wa_message_id', contextId)
        .eq('org_id', orgId)
        .maybeSingle()
      if (recipientByWaId) {
        originCampaignId = recipientByWaId.campaign_id
        originRecipientId = recipientByWaId.id
        originInteractiveJson = recipientByWaId.campaign_steps?.interactive ?? recipientByWaId.campaigns?.interactive ?? null
      }
    }

    if (!originCampaignId && contextId) {
      const { data: msgByExternalId } = await supabase
        .from('whatsapp_messages')
        .select('interactive_sent')
        .eq('external_id', contextId)
        .eq('org_id', orgId)
        .maybeSingle()
      if (msgByExternalId?.interactive_sent) {
        originInteractiveJson = msgByExternalId.interactive_sent
      }
    }

    const { data: recentRecipientsSimple } = await supabase
      .from('campaign_recipients')
      .select('id, sent_at, campaign_id, whatsapp_instance_id, campaigns!inner(id, campaign_type, whatsapp_instance_id, interactive)')
      .eq('lead_id', lead.id)
      .is('step_id', null)
      .in('status', ['enviado', 'abriu', 'clicou'])
      .order('sent_at', { ascending: false })
      .limit(5)
    const { data: lastRecipientStepRaw } = await supabase
      .from('campaign_recipients')
      .select('id, sent_at, campaign_id, campaigns!inner(id, campaign_type), campaign_steps!inner(whatsapp_instance_id, interactive)')
      .eq('lead_id', lead.id)
      .eq('campaign_steps.whatsapp_instance_id', instanceId)
      .not('step_id', 'is', null)
      .in('status', ['enviado', 'abriu', 'clicou'])
      .order('sent_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    type RecipientSimple = { id?: string; sent_at?: string; campaign_id?: string; whatsapp_instance_id?: string | null; campaigns?: { id?: string; campaign_type?: string; whatsapp_instance_id?: string | null; interactive?: unknown } } | null
    type RecipientStep = { id?: string; sent_at?: string; campaign_id?: string; campaigns?: { id?: string; campaign_type?: string }; campaign_steps?: { whatsapp_instance_id?: string | null; interactive?: unknown } } | null

    // Resolve em JS: usa o chip do recipient quando setado (multi-instância),
    // cai pro da campanha quando não (legado). Mesmo padrão de
    // whatsapp-webhook/index.ts:534-542.
    const lastRecipientSimple = ((recentRecipientsSimple ?? []) as RecipientSimple[]).find(r =>
      (r?.whatsapp_instance_id ?? r?.campaigns?.whatsapp_instance_id) === instanceId
    ) ?? null
    const lastRecipientStep = (lastRecipientStepRaw as RecipientStep) ?? null
    const sentAtSimple = lastRecipientSimple?.sent_at ?? ''
    const sentAtStep = lastRecipientStep?.sent_at ?? ''
    const lastRecipient = sentAtSimple >= sentAtStep ? lastRecipientSimple : lastRecipientStep

    const heuristicInteractiveJson = lastRecipient === lastRecipientStep
      ? (lastRecipientStep as RecipientStep)?.campaign_steps?.interactive
      : (lastRecipientSimple as RecipientSimple)?.campaigns?.interactive

    if (!originCampaignId && !originInteractiveJson && lastRecipient) {
      originCampaignId = (lastRecipient as { campaign_id?: string })?.campaign_id ?? null
      originRecipientId = (lastRecipient as { id?: string })?.id ?? null
      originInteractiveJson = heuristicInteractiveJson ?? null
    }

    // ─── Camada 5 -- intenção declarada no clique. Lógica pura extraída pra
    // ./resolve-click-intent.ts (testável sem --allow-net, ver comentário lá).
    const declaredIntent = resolveClickDeclaredIntent(interactiveReply, dizparaPayload, originInteractiveJson)

    // Populado sempre que há clique com origem de CAMPANHA conhecida (nível
    // 1 ou 3 -- nunca nível 2, que é automação/fluxo sem campaign_id).
    // Inclusive quando a intenção é 'parar' (métrica de clique nunca deve
    // escamotear o próprio opt-out).
    if (interactiveReply && originCampaignId) {
      const { error: btnEventErr } = await supabase.from('campaign_button_events').insert({
        org_id: orgId, campaign_id: originCampaignId, recipient_id: originRecipientId,
        button_id: interactiveReply.id, button_label: interactiveReply.label,
        declared_intent: declaredIntent,
      })
      if (btnEventErr) console.error('[meta-whatsapp-webhook] falha ao gravar campaign_button_events:', btnEventErr.message)
    }

    // intent:'parar' declarado explicitamente no botão -- único caminho de
    // opt-out por clique (Camada 6). Mesma escrita da Camada 1 (opt-out por
    // texto) acima.
    if (declaredIntent === 'parar') {
      await supabase.from('leads').update({
        unsubscribed_whatsapp: true,
        unsubscribed_at: new Date().toISOString(),
        unsubscribed_reason: 'opt_out',
      }).eq('id', lead.id)
      const { error: optOutBtnErr } = await supabase.from('whatsapp_messages').insert({
        org_id: orgId, instance_id: instanceId, lead_id: lead.id, phone, ...contactCols,
        direction: 'inbound', body: simpleBody || interactiveReply?.label || '[mídia]', external_id: msg.id,
        status: 'delivered', sent_at: sentAtIso,
      })
      if (optOutBtnErr) console.error('[meta-whatsapp-webhook][opt-out] falha ao salvar mensagem de opt-out por botão:', optOutBtnErr.message)
      continue
    }

    // Intenções mapeadas que não são 'parar' qualificam direto -- grátis,
    // instantâneo, sem cota de IA (Camada 5). 'talvez' só sinaliza.
    if (declaredIntent) {
      await applyDeclaredIntentUpdate(supabase, lead.id, orgId, declaredIntent)
    }

    // ─── Sentinela de engajamento (A5): replied_at ANTES do early-continue
    // de campanhas 'marketing' abaixo -- é exatamente essas campanhas de
    // disparo em massa que a sentinela protege contra shadow-ban. ───
    const recipientId = lastRecipient?.id ?? null
    if (recipientId) {
      supabase.from('campaign_recipients').update({ replied_at: new Date().toISOString() })
        .eq('id', recipientId).is('replied_at', null)
        .then(() => {}, (e: unknown) => console.error(`[meta-whatsapp-webhook] falha ao gravar replied_at — recipient=${recipientId}:`, e))
    }

    // ─── Sentinela de engajamento: pontua resposta, exceto clique estruturado
    // ou mensagem já sinalizada como pedido de parada (não é engajamento). ───
    if (!isStructured && !signal) {
      supabase.rpc('increment_lead_score', { p_lead_id: lead.id, p_delta: 20, p_factor: 'whatsapp_replied' })
        .then(() => {}, (e: unknown) => console.error('[meta-whatsapp-webhook] increment_lead_score falhou:', e))
    }

    const isMarketingCampaign = lastRecipient?.campaigns?.campaign_type === 'marketing'

    // ─── Exceção do marketing: campanhas 'marketing' bloqueiam TODA automação
    // pra resposta em texto (whatsapp-webhook/index.ts:620-640) -- protege
    // contra shadow-ban por parecer bot respondendo disparo em massa. ───
    if (isMarketingCampaign && !isStructured) {
      const { error: mktErr } = await supabase.from('whatsapp_messages').insert({
        org_id: orgId, instance_id: instanceId, lead_id: lead.id, phone, ...contactCols,
        direction: 'inbound', body: simpleBody, external_id: msg.id, status: 'delivered', sent_at: sentAtIso,
      })
      if (mktErr) console.error('[meta-whatsapp-webhook] erro ao salvar msg marketing:', mktErr.message)
      console.log(`[meta-whatsapp-webhook] campanha marketing — automações bloqueadas lead=${lead.id} instance=${instanceId}`)
      continue
    }

    // ─── Transcrição de áudio (Task 8) -- roda só agora, depois de TODOS os
    // guards acima que fazem `continue` sem processar automação (opt-out
    // Camada 1, guard LGPD, Camada 2, campanha marketing). Mesmo padrão do
    // canal Evolution (whatsapp-webhook/index.ts:642-644): nunca gastar
    // créditos Whisper numa mensagem que não vai virar automação de
    // qualquer forma. `body` é sempre '' pra mensagens de áudio
    // (extractMessageBody não tem case 'audio'), então a condição abaixo
    // dispara pra toda mensagem de áudio real. Formato do resultado espelha
    // o caller original (whatsapp-webhook/index.ts:645-653): prefixo 🎵 e
    // corte em 4000 chars. ───
    let finalBody = simpleBody
    if (!body && mediaInfo?.isAudio) {
      const transcript = await transcribeMetaAudio(supabase, orgId, instanceId, mediaInfo.mediaId, mediaInfo.mimeType)
      finalBody = transcript ? `🎵 [áudio]: ${transcript}`.slice(0, 4000) : '[áudio]'
    }

    // ─── INSERT canônico (mesmo shape de whatsapp-webhook/index.ts:657-667).
    // Igual ao original (:668-671): aborta com `continue` em erro -- nunca
    // dispara automação sobre uma mensagem que não ficou no histórico
    // (rastro de auditoria quebrado + retentativa futura da Meta descartada
    // pelo dedup sem nunca ter sido persistida). ───
    const { error: inErr } = await supabase.from('whatsapp_messages').insert({
      org_id: orgId, instance_id: instanceId, lead_id: lead.id, phone, ...contactCols,
      direction: 'inbound', body: finalBody, external_id: msg.id, status: 'delivered', sent_at: sentAtIso,
    })
    if (inErr) {
      console.error('[meta-whatsapp-webhook] falha ao salvar mensagem inbound — abortando trigger:', inErr.message)
      continue
    }

    // ─── Guard anti-flood -- mesmo padrão de whatsapp-webhook/index.ts:725-739.
    // `created_at` (timestamp real de inserção no banco), não `sent_at`
    // (timestamp que a própria mensagem declara ter -- numa entrega
    // atrasada/em lote da Meta isso enfraqueceria o guard). ───
    const tenSecondsAgo = new Date(Date.now() - 10_000).toISOString()
    const { count: recentInboundCount } = await supabase
      .from('whatsapp_messages')
      .select('id', { count: 'exact', head: true })
      .eq('lead_id', lead.id).eq('instance_id', instanceId)
      .eq('direction', 'inbound').gte('created_at', tenSecondsAgo)
    if ((recentInboundCount ?? 0) > 3) continue

    // ─── Histórico das últimas 72h (whatsapp-webhook/index.ts:710-723) --
    // alimenta o agente de IA qualificador com as duas direções. ───
    const since72h = new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString()
    // Telefone que ACHOU o lead: o MESMO filtro de sempre (`phone`). Lead resolvido só pelo
    // BSUID (sem telefone, ou com telefone novo que não casou ninguém): por `lead_id` -- filtrar
    // por contact_bsuid perdia as mensagens enviadas POR TELEFONE (campanha, que não grava o
    // BSUID) e a IA/`hasRecentCampaign` ficavam sem o contexto (achado MEDIUM da Task 30).
    const contactFilter = leadByPhone && phone
      ? { col: 'phone', val: phone }
      : { col: 'lead_id', val: lead.id }
    const { data: recentMsgs } = await supabase
      .from('whatsapp_messages')
      .select('direction, body, sent_at')
      .eq('instance_id', instanceId).eq(contactFilter.col, contactFilter.val).eq('org_id', orgId)
      .gte('sent_at', since72h).not('lead_id', 'is', null)
      .order('sent_at', { ascending: false })
      .limit(10)

    // ─── Chamada ao trigger-processor (message_received, awaited) ───
    // `message_body` (não `message`) -- trigger-processor/index.ts:132 só
    // reconhece esse nome de campo; qualquer outro é descartado em silêncio
    // no destructuring. `instance_id` isola o histórico por conexão (comentário
    // de trigger-processor/index.ts:138) e evita cross-contaminação entre
    // canais do mesmo lead. Bloco 7 (Fase 3): interactive_reply/
    // interactive_options/declared_intent passam a mandar os valores REAIS
    // resolvidos pela cascata acima -- antes eram sempre null/[]/null
    // hardcoded, então a IA nunca via o clique nem a intenção já resolvida
    // (trigger-processor já sabia usar os 3 campos desde o lado Evolution,
    // só faltava o lado Meta mandar de verdade -- ver actionAiQualifyLead).
    const internalToken = Deno.env.get('INTERNAL_FUNCTION_TOKEN')
    if (internalToken) {
      try {
        await fetch(`${SUPABASE_URL}/functions/v1/trigger-processor`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-internal-token': internalToken },
          body: JSON.stringify({
            event: 'message_received', lead_id: lead.id, org_id: orgId, instance_id: instanceId,
            message_body: finalBody, message_history: recentMsgs ?? [],
            interactive_reply: interactiveReply,
            interactive_options: getInteractiveOptionLabels(originInteractiveJson),
            declared_intent: declaredIntent,
          }),
          signal: AbortSignal.timeout(20_000),
        })
      } catch (e) {
        console.error('[meta-whatsapp-webhook] chamada a trigger-processor (message_received) falhou:', e)
      }
    } else {
      // Sem isto, INTERNAL_FUNCTION_TOKEN ausente faz o canal Meta ficar sem
      // NENHUMA automação de resposta, sem nenhum log apontando a causa.
      console.warn('[meta-whatsapp-webhook] INTERNAL_FUNCTION_TOKEN não configurado — trigger-processor não foi chamado')
    }

    // ─── Se havia campanha não-marketing recente, dispara campaign_replied
    // (whatsapp-webhook/index.ts:776-791), fire-and-forget. ───
    const recentCampaignId = lastRecipient?.campaign_id
    if (internalToken && recentCampaignId && !isMarketingCampaign) {
      fetch(`${SUPABASE_URL}/functions/v1/trigger-processor`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-internal-token': internalToken },
        body: JSON.stringify({ event: 'campaign_replied', lead_id: lead.id, org_id: orgId, campaign_id: recentCampaignId, message_body: finalBody }),
        signal: AbortSignal.timeout(15_000),
      }).catch(e => console.error('[meta-whatsapp-webhook] campaign_replied call failed:', e))
    }

    // ─── Marcar como lida (fire-and-forget, delay 2-8s) ───
    const readDelayMs = 2000 + Math.floor(Math.random() * 6000)
    const markAsReadTask = (async () => {
      await new Promise(r => setTimeout(r, readDelayMs))
      try {
        await markMetaMessageAsRead(supabase, instanceId, phoneNumberId, msg.id)
      } catch { /* best-effort */ }
    })()
    // deno-lint-ignore no-explicit-any
    const edgeRuntime = (globalThis as any).EdgeRuntime as { waitUntil?: (p: Promise<unknown>) => void } | undefined
    if (edgeRuntime?.waitUntil) edgeRuntime.waitUntil(markAsReadTask)
    else markAsReadTask.catch(() => {})
  }

  // BSUID (Task 11): vínculos par BSUID <-> lead, DEPOIS de todo o processamento
  // das mensagens. Best-effort: linkIdentity nunca lança e desiste em 2 s;
  // com BSUID_SUPPORT desligado a fila fica vazia e nada acontece.
  await linkIdentities(supabase, Array.from(pendingLinks.values()))
}

// deno-lint-ignore no-explicit-any
async function routeChange(supabase: any, instanceId: string, orgId: string, phoneNumberId: string, change: MetaWebhookChange, wabaId?: string): Promise<void> {
  // account_update e message_template_status_update NUNCA chegam aqui --
  // são WABA-wide, não trazem metadata.phone_number_id, e por isso são
  // interceptados no laço principal (Deno.serve) ANTES do gate que resolve
  // phoneNumberId, com sua própria resolução de instância (ver comentário
  // lá). Ver achado real da revisão de segurança da Task 11: até essa
  // correção, o gate de phoneNumberId descartava os dois em silêncio antes
  // de routeChange sequer ser chamado -- os handlers nunca executavam.
  if (change.field !== 'messages') {
    console.log(`[meta-whatsapp-webhook] change field=${change.field} instance=${instanceId} (ignorado -- fora do escopo do Bloco A)`)
    return
  }
  const value = change.value

  // Achado 1 (auditoria de robustez, 2026-09-23): teto por change, além do
  // teto de changes[] por requisição (MAX_CHANGES_PER_REQUEST acima) -- ver
  // comentário completo em cap-items-per-change.ts. Itens além do orçamento
  // são ignorados nesta requisição e a resposta continua 200 (a Meta não
  // reentrega em 200), então o excesso é perdido de vez -- aceitável porque
  // um `value.messages[]`/`value.statuses[]` deste tamanho num único change
  // é sempre sinal de erro de configuração ou abuso, nunca tráfego legítimo.
  const { messages: cappedMessages, statuses: cappedStatuses, droppedCount } =
    capItemsPerChange(value.messages, value.statuses, MAX_ITEMS_PER_CHANGE)
  if (droppedCount > 0) {
    console.warn(`[meta-whatsapp-webhook] change instance=${instanceId} excede MAX_ITEMS_PER_CHANGE=${MAX_ITEMS_PER_CHANGE} (messages=${value.messages?.length ?? 0}, statuses=${value.statuses?.length ?? 0}) -- ${droppedCount} item(ns) ignorado(s) nesta requisição`)
  }

  if (cappedMessages.length > 0) {
    await handleMessages(supabase, cappedMessages as MetaMessage[], instanceId, orgId, phoneNumberId, wabaId, value.contacts)
  }
  if (cappedStatuses.length > 0) {
    await handleStatuses(supabase, cappedStatuses as MetaStatus[], orgId, instanceId)
    // BSUID (Task 18): captura de pares BSUID <-> lead pelos status, DEPOIS do
    // processamento de sempre. Interruptor PRÓPRIO (BSUID_CAPTURE_STATUSES, que
    // ainda exige BSUID_SUPPORT): desligado, não faz nada nem consulta nada.
    if (bsuidCaptureStatusesEnabled()) {
      await captureStatusPairs(supabase, { orgId, wabaId }, cappedStatuses as MetaStatus[], {
        findLeadByPhone: p => findLead(supabase, p, orgId),
      })
    }
  }
}

// Copiado de whatsapp-webhook/index.ts:1050-1102 (não exportado de lá --
// Edge Functions self-hosted não importam entre si). Puro em termos de
// payload (recebe telefone já normalizado + org_id), reusável sem alteração.
async function findLead(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  phone: string,
  orgId: string,
): Promise<{ id: string; unsubscribed_whatsapp: boolean } | null> {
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
    .eq('org_id', orgId)
    .in('phone_digits', Array.from(candidates))
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (!data) {
    console.warn(`[meta-whatsapp-webhook] findLead: nenhum lead encontrado para org=${orgId} (número não cadastrado ou formato não coberto)`)
    return null
  }
  return { id: data.id, unsubscribed_whatsapp: data.unsubscribed_whatsapp ?? false }
}

// applyDeclaredIntentUpdate morava aqui como CÓPIA MORTA (sem nenhum call
// site -- confirmado por grep antes desta remoção). Bloco 7 (Fase 3):
// eliminada, substituída pelo import compartilhado de
// ../_shared/interactive-intent.ts (mesmo módulo que whatsapp-webhook/index.ts
// já usa) -- usado de verdade a partir da Task 5 deste bloco, que religa a
// cascata de resolução de origem de clique.

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: CORS })
  }

  // ─── GET: handshake de verificação do webhook (configurado 1x no painel da Meta) ───
  if (req.method === 'GET') {
    const url = new URL(req.url)
    const mode = url.searchParams.get('hub.mode')
    const token = url.searchParams.get('hub.verify_token') ?? ''
    const challenge = url.searchParams.get('hub.challenge') ?? ''

    if (!META_WEBHOOK_VERIFY_TOKEN) {
      console.error('[meta-whatsapp-webhook] META_WEBHOOK_VERIFY_TOKEN não configurado')
      return new Response('Server misconfigured', { status: 500 })
    }
    // timingSafeEqual por consistência com o resto do bloco -- achado da
    // revisão de segurança da Task 5: o raio de explosão real aqui é quase
    // nulo (o verify_token só completa o handshake de configuração no
    // painel da Meta, não assina eventos de produção -- quem faz isso é o
    // META_APP_SECRET, já comparado em tempo constante), mas não custa nada
    // manter o mesmo padrão em toda comparação de segredo deste arquivo.
    if (mode === 'subscribe' && timingSafeEqual(token, META_WEBHOOK_VERIFY_TOKEN)) {
      return new Response(challenge, { status: 200, headers: { 'Content-Type': 'text/plain' } })
    }
    // Token errado ou mode diferente -- nunca revelar o motivo específico.
    return new Response('Forbidden', { status: 403 })
  }

  if (req.method !== 'POST') {
    return new Response('Method not allowed', { status: 405 })
  }

  if (!META_APP_SECRET) {
    console.error('[meta-whatsapp-webhook] META_APP_SECRET não configurado')
    return new Response('Server misconfigured', { status: 500 })
  }

  // ─── Guard de tamanho ANTES de qualquer outra coisa (lido em stream, ver
  // comentário de MAX_BODY_BYTES acima) -- a assinatura é sobre os bytes
  // exatos recebidos, nunca sobre um JSON re-serializado (reordenar chaves
  // invalida o HMAC).
  let rawBody: string
  try {
    rawBody = await readBodyLimited(req, MAX_BODY_BYTES)
  } catch {
    return new Response('Payload too large', { status: 413 })
  }
  const signatureHeader = req.headers.get('x-hub-signature-256')
  const isValid = await verifyMetaSignature(rawBody, signatureHeader, META_APP_SECRET)
  if (!isValid) {
    // Mesma decisão do webhook Evolution (index.ts:107-126): nunca revelar
    // que a assinatura estava errada -- responde 200 "silencioso" igual ao
    // caso de instância não encontrada, pra não dar sinal a quem só está
    // testando a URL.
    return new Response(JSON.stringify({ ok: true }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
  }

  let payload: unknown
  try {
    payload = JSON.parse(rawBody)
  } catch {
    return new Response(JSON.stringify({ error: 'invalid JSON' }), { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } })
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  try {
    const entries = (payload as { entry?: MetaWebhookEntry[] }).entry ?? []

    // Memoização por requisição -- evita SELECT/RPC repetidos pro mesmo
    // phone_number_id quando o payload traz vários `changes[]` do mesmo
    // número (ex.: uma mensagem + um status na mesma entrega). Achado da
    // revisão de segurança da Task 6, junto com o teto abaixo.
    const instanceCache = new Map<string, { id: string; org_id: string } | null>()
    const rateLimitedInstanceIds = new Set<string>()
    let processedCount = 0

    outer: for (const entry of entries) {
      for (const change of entry.changes ?? []) {
        if (processedCount >= MAX_CHANGES_PER_REQUEST) {
          console.warn(`[meta-whatsapp-webhook] payload excede ${MAX_CHANGES_PER_REQUEST} changes -- restante ignorado nesta requisição`)
          break outer
        }
        processedCount++

        // message_template_status_update e account_update são WABA-wide --
        // não trazem metadata.phone_number_id (só messages/statuses têm) e
        // por isso precisam ser interceptados AQUI, antes do gate de
        // phoneNumberId abaixo. Achado real da revisão de segurança da
        // Task 11: antes desta correção, esse gate descartava os dois em
        // silêncio, e routeChange (que tinha os branches pra eles) nunca
        // chegava a ser chamado -- a Task 11 inteira era código morto.
        if (change.field === 'message_template_status_update') {
          await handleTemplateStatusUpdate(supabase, change.value)
          continue
        }
        if (change.field === 'account_update' || change.field === 'phone_number_quality_update') {
          // Achado real confirmado ao vivo na Task 14 (2026-09-20): a Meta
          // assina os dois fields como DISTINTOS na configuração automática
          // do webhook -- `phone_number_quality_update` é o field real de
          // mudança de qualidade/limite por número, `account_update` é outra
          // coisa (alertas/restrição a nível de WABA, shape ainda não visto).
          // Roteia os dois pro mesmo handler tolerante: ele só aplica
          // qualquer coisa se achar quality_rating/current_limit no payload,
          // e não faz nada (só loga) se não achar -- seguro tratar os dois
          // pelo mesmo caminho sem sub-endereçar shape que ainda não vimos.
          await handleAccountUpdate(supabase, entry.id, change.value)
          continue
        }

        const value = change.value
        const phoneNumberId = value?.metadata?.phone_number_id

        // Bloco D: echo de mensagem enviada pelo dono direto do celular
        // (coexistência). Interceptado AQUI, antes do gate de phoneNumberId
        // logo abaixo, com resolução de instância própria e independente do
        // fluxo padrão de messages/statuses (sem instanceCache/rate limit --
        // NÃO existe uma função `resolveInstanceByPhoneNumberId` extraída
        // neste arquivo, como o plano original assumia; a resolução aqui é
        // inline, mesmo padrão já usado em account-update.ts). Deliberado:
        // mantém este caminho ainda-não-confirmado-ao-vivo isolado do
        // roteamento principal (rate limit via check_webhook_rate_limit seria
        // redundante aqui -- MAX_CHANGES_PER_REQUEST já limita o volume por
        // requisição, e o payload inteiro já passou pela verificação HMAC).
        if (change.field === 'smb_message_echoes') {
          if (phoneNumberId) {
            const { data: echoInstance } = await supabase
              .from('whatsapp_instances')
              .select('id, org_id')
              .eq('phone_number_id', phoneNumberId)
              .eq('provider', 'meta_official')
              .maybeSingle()
            if (echoInstance) {
              await handleMessageEcho(supabase, echoInstance.id, echoInstance.org_id, value, entry.id)
            }
          } else {
            // `?? null`: JSON.stringify(undefined) retorna o valor `undefined`
            // (não a string "undefined") -- evita `.slice` estourar se
            // `change.value` vier ausente num payload malformado.
            console.warn('[meta-whatsapp-webhook] smb_message_echoes sem metadata.phone_number_id reconhecível -- payload real:', stringifyForLog(value, 500))
          }
          continue
        }

        // Bloco D (Task 5): smb_app_state_sync -- contatos sincronizados da
        // agenda do celular (coexistência). Mesmo padrão de interceptação
        // isolada de smb_message_echoes logo acima: resolução de instância
        // própria e independente do instanceCache/rate-limit do roteamento
        // principal (mesmo raciocínio -- ver comentário acima).
        if (change.field === 'smb_app_state_sync') {
          if (phoneNumberId) {
            const { data: syncInstance } = await supabase
              .from('whatsapp_instances')
              .select('id, org_id')
              .eq('phone_number_id', phoneNumberId)
              .eq('provider', 'meta_official')
              .maybeSingle()
            if (syncInstance) {
              await handleContactSync(supabase, syncInstance.id, syncInstance.org_id, value, entry.id)
            }
          } else {
            console.warn('[meta-whatsapp-webhook] smb_app_state_sync sem metadata.phone_number_id reconhecível -- payload real:', stringifyForLog(value, 500))
          }
          continue
        }

        // Bloco D (Task 6): history -- sincronização de histórico de
        // mensagem (coexistência), assíncrona em 3 fases. Mesmo padrão de
        // interceptação isolada de smb_message_echoes/smb_app_state_sync
        // logo acima: resolução de instância própria, independente do
        // instanceCache/rate-limit do roteamento principal.
        if (change.field === 'history') {
          if (phoneNumberId) {
            const { data: histInstance } = await supabase
              .from('whatsapp_instances')
              .select('id, org_id')
              .eq('phone_number_id', phoneNumberId)
              .eq('provider', 'meta_official')
              .maybeSingle()
            if (histInstance) {
              await handleHistorySync(supabase, histInstance.id, histInstance.org_id, value, entry.id)
            }
          } else {
            console.warn('[meta-whatsapp-webhook] history sem metadata.phone_number_id reconhecível -- payload real:', stringifyForLog(value, 500))
          }
          continue
        }

        // BSUID (Task 14): `user_id_update` -- a Meta avisa que o BSUID de um
        // usuário mudou. SÓ com o interruptor ligado (desligado, cai no caminho
        // de sempre abaixo). Interceptado ANTES do gate de phoneNumberId, com
        // resolução de instância própria (mesmo padrão dos fields acima). Sem
        // dump do payload no log: ele carrega BSUID, telefone e nome.
        if (change.field === 'user_id_update' && bsuidSupportEnabled()) {
          if (phoneNumberId) {
            const { data: uidInstance } = await supabase
              .from('whatsapp_instances')
              .select('id, org_id')
              .eq('phone_number_id', phoneNumberId)
              .eq('provider', 'meta_official')
              .maybeSingle()
            if (uidInstance) {
              await handleUserIdUpdate(supabase, { orgId: uidInstance.org_id, wabaId: entry.id }, value, {
                findLeadByPhone: p => findLead(supabase, p, uidInstance.org_id),
              })
            }
          } else {
            console.warn('[meta-whatsapp-webhook] user_id_update sem metadata.phone_number_id reconhecível -- ignorado')
          }
          continue
        }

        if (!phoneNumberId) continue // qualquer outro field desconhecido, fora do escopo do Bloco A

        let instance = instanceCache.get(phoneNumberId)
        if (instance === undefined) {
          const { data } = await supabase
            .from('whatsapp_instances')
            .select('id, org_id, phone_number_id')
            .eq('phone_number_id', phoneNumberId)
            .eq('provider', 'meta_official')
            .maybeSingle()
          instance = data
          instanceCache.set(phoneNumberId, instance)
        }

        // Instância não encontrada -- nunca revelar isso na resposta (mesmo
        // padrão do webhook Evolution: silencioso, sem indicar existência).
        if (!instance) continue

        // Já rate-limitada nesta mesma requisição -- pula sem chamar a RPC
        // de novo (o resultado não muda dentro da mesma janela de tempo).
        if (rateLimitedInstanceIds.has(instance.id)) continue

        // Rate limit por instância -- reusa check_webhook_rate_limit, mesma
        // RPC do webhook Evolution, bucket próprio pra não competir com
        // Evolution numa instalação híbrida (não deveria colidir de qualquer
        // forma, já que instance_id é diferente, mas o nome do bucket deixa
        // explícito qual canal gerou o tráfego em métricas futuras).
        const { data: rateOk, error: rateErr } = await supabase.rpc('check_webhook_rate_limit', {
          p_instance_id: instance.id, p_kind: 'meta_message', p_limit: 120,
        })
        if (rateErr) {
          console.error('[meta-whatsapp-webhook] check_webhook_rate_limit falhou:', rateErr.message)
          return new Response(JSON.stringify({ error: 'rate limit check failed' }), { status: 503, headers: { ...CORS, 'Content-Type': 'application/json' } })
        }
        if (rateOk === false) {
          rateLimitedInstanceIds.add(instance.id)
          continue // não processa este change, mas responde 200 no final (não aciona retry da Meta)
        }

        await routeChange(supabase, instance.id, instance.org_id, phoneNumberId, change, entry.id)
      }
    }

    return new Response(JSON.stringify({ ok: true }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
  } catch (err) {
    await reportToSentry(err, { functionName: 'meta-whatsapp-webhook' })
    await logError(supabase, { functionName: 'meta-whatsapp-webhook', error: err })
    return new Response(JSON.stringify({ error: 'internal error' }), { status: 500, headers: { ...CORS, 'Content-Type': 'application/json' } })
  }
})
