// Edge Function: track
// Pública (deploy com --no-verify-jwt) — chamada por clientes de e-mail.
//
// Rotas:
//   GET .../track/p/{recipient_id}  → pixel GIF 1×1, registra abertura
//   GET .../track/c/{link_id}       → redireciona para URL original, registra clique
//
// Efeitos colaterais por evento:
//   - Atualiza campaign_recipients.status ('abriu' / 'clicou')
//   - Incrementa leads.lead_score (+15 abertura / +25 clique)
//   - Cria notificação "lead quente" para o operador

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { logError } from '../_shared/log-error.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

// 1×1 GIF transparente (43 bytes)
const PIXEL_GIF = new Uint8Array([
  0x47,0x49,0x46,0x38,0x39,0x61,0x01,0x00,0x01,0x00,0x80,0x00,0x00,
  0xFF,0xFF,0xFF,0x00,0x00,0x00,0x21,0xF9,0x04,0x00,0x00,0x00,0x00,
  0x00,0x2C,0x00,0x00,0x00,0x00,0x01,0x00,0x01,0x00,0x00,0x02,0x02,
  0x44,0x01,0x00,0x3B,
])

const PIXEL_HEADERS = {
  'Content-Type': 'image/gif',
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
  'Pragma': 'no-cache',
  'Expires': '0',
}

// Fase 12.1 (ALTO): scanners de segurança corporativos (Microsoft SafeLinks,
// Proofpoint, Barracuda, Mimecast, Symantec/Broadcom, Trend Micro,
// Forcepoint, Cisco IronPort) pré-buscam TODO pixel/link de um e-mail
// segundos depois do envio, pra escanear malware antes de o destinatário
// humano sequer abrir a caixa de entrada. Sem filtro, isso contava como
// abertura/clique real: somava pontos de score, qualificava o lead
// automaticamente (qualifyByEmailScore), e "envenenava" as condições
// if_not_opened/if_not_clicked de sequência (que nunca disparavam pra
// nenhum lead atrás de proteção corporativa). User-Agent é a defesa mais
// confiável; a janela mínima de tempo é defesa em profundidade pra
// scanners que não se identificam.
const BOT_USER_AGENT_PATTERNS = [
  /safelinks/i, /proofpoint/i, /barracuda/i, /mimecast/i, /symantec/i, /broadcom/i,
  /trendmicro/i, /forcepoint/i, /ironport/i, /googleimageproxy/i, /msoffice/i,
  /bot\b|crawler|spider|scanner/i,
]
const MIN_MS_SINCE_SENT = 5_000

function isLikelyBotUserAgent(userAgent: string | null): boolean {
  if (!userAgent) return false // UA ausente não é, sozinho, sinal de bot — vários clientes de e-mail legítimos omitem
  return BOT_USER_AGENT_PATTERNS.some((p) => p.test(userAgent))
}

function isTooSoonAfterSent(sentAt: string | null): boolean {
  if (!sentAt) return false
  return Date.now() - new Date(sentAt).getTime() < MIN_MS_SINCE_SENT
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204 })

  // Fase 20.3: função pública (chamada por qualquer cliente de e-mail abrindo
  // qualquer campanha) sem try/catch global — uma falha transiente em
  // qualquer chamada ao banco (ex.: check_rate_limit abaixo) derrubava o
  // handler inteiro sem resposta controlada. Fallback pro pixel: é o
  // caminho de maior volume e o menos arriscado (GIF 1x1 invisível) — não
  // revela detalhes internos e não quebra a renderização do e-mail.
  try {
  const sb   = createClient(SUPABASE_URL, SERVICE_KEY)
  const clientIp = req.headers.get('cf-connecting-ip')
    ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? 'unknown'
  const path = new URL(req.url).pathname

  // Ultimate Code Review 4.2: o rate limit rodava ANTES de rotear — um POST
  // de descadastro (opt-out, RFC 8058) vindo de um IP que já tinha estourado
  // o limite de abertura/clique (100/min, fácil de bater atrás de um NAT
  // corporativo/CGNAT compartilhado com quem só abre e-mails) recebia
  // silenciosamente 200 + pixel GIF — o cliente de e-mail (Gmail/Yahoo)
  // interpreta 200 como "descadastro confirmado" e o titular nunca mais é
  // avisado, mas nada é de fato gravado: o opt-out se perde sem rastro.
  //
  // Fix: rotear primeiro; abertura/clique (só telemetria, sem obrigação
  // legal) seguem limitados a 100/min/IP com fallback silencioso (não revela
  // rate-limit a quem só está abrindo e-mail). O descadastro usa um bucket
  // próprio, bem mais folgado (não é um endpoint de alto volume — é um clique
  // humano isolado), e se REALMENTE estourar, devolve 429 de verdade em vez
  // de fingir sucesso — um 429 faz o cliente de e-mail tentar de novo; um 200
  // falso enterra o pedido de descadastro pra sempre.
  const isUnsub = /\/u\/[0-9a-f-]{36}/i.test(path)
  const rateLimitKey = isUnsub ? `track:unsub:${clientIp}` : `track:${clientIp}`
  const rateLimitMax = isUnsub ? 20 : 100
  const { data: rateOk } = await sb.rpc('check_rate_limit', {
    p_key: rateLimitKey, p_max: rateLimitMax, p_window_seconds: 60,
  })
  if (rateOk === false) {
    if (isUnsub) return new Response('Muitas tentativas. Aguarde um minuto e tente novamente.', { status: 429 })
    return new Response(PIXEL_GIF, { headers: PIXEL_HEADERS }) // silently return pixel — don't leak rate-limit info
  }

  // ── Pixel de abertura: /p/{recipient_id} ──────────────────────────────────
  const openMatch = path.match(/\/p\/([0-9a-f-]{36})/i)
  if (openMatch) {
    const recipientId = openMatch[1]
    const userAgent = req.headers.get('user-agent')

    // Fase 12.1 (ALTO): UA de scanner conhecido — nem tenta gravar abertura.
    // Sempre devolve o pixel normalmente (não pode revelar a um sistema
    // externo que a requisição foi filtrada).
    if (isLikelyBotUserAgent(userAgent)) {
      return new Response(PIXEL_GIF, { headers: PIXEL_HEADERS })
    }

    // Atômico: update só executa se status = 'enviado' E sent_at já passou da
    // janela mínima anti-scanner — prevenindo double-count quando Gmail
    // pre-fetch e abertura real chegam ao mesmo tempo, E prevenindo que um
    // scanner sem UA reconhecível "gaste" o slot de primeira abertura antes
    // do destinatário real abrir de verdade.
    const cutoffIso = new Date(Date.now() - MIN_MS_SINCE_SENT).toISOString()
    const { data: updated } = await sb
      .from('campaign_recipients')
      .update({ status: 'abriu' })
      .eq('id', recipientId)
      .eq('status', 'enviado')
      .lte('sent_at', cutoffIso)
      .select('lead_id, campaign_id')
      .maybeSingle()

    if (updated) {
      await Promise.all([
        sb.rpc('increment_lead_score', { p_lead_id: updated.lead_id, p_delta: 15, p_factor: 'email_opened' }),
        sb.rpc('increment_campaign_open', { p_campaign_id: updated.campaign_id }),
      ])
      notifyOperator(sb, updated.lead_id, updated.campaign_id, 'open').catch(() => {})
    }

    return new Response(PIXEL_GIF, { headers: PIXEL_HEADERS })
  }

  // ── Rastreamento de clique: /c/{link_id} ──────────────────────────────────
  const clickMatch = path.match(/\/c\/([0-9a-f-]{36})/i)
  if (clickMatch) {
    const linkId = clickMatch[1]

    const { data: link } = await sb
      .from('email_tracking_links')
      .select('original_url, recipient_id, clicked_at')
      .eq('id', linkId)
      .maybeSingle()

    if (!link) return new Response('Not found', { status: 404 })

    // Validar protocolo antes de redirecionar — previne open redirect para javascript:/data:
    try {
      const dest = new URL(link.original_url)
      if (!['http:', 'https:'].includes(dest.protocol)) {
        return new Response('Invalid redirect target', { status: 400 })
      }
    } catch {
      return new Response('Invalid URL', { status: 400 })
    }

    const redirect = Response.redirect(link.original_url, 302)

    // Fase 12.1 (ALTO): UA de scanner conhecido — sempre redireciona
    // normalmente (o clique humano real pode vir depois), mas nunca tenta
    // reivindicar clicked_at nem gravar qualquer engajamento.
    const clickUserAgent = req.headers.get('user-agent')
    if (isLikelyBotUserAgent(clickUserAgent)) {
      return redirect
    }

    // Atualização atômica: só processa se clicked_at ainda é null (previne race condition e double-counting)
    try {
      // Fase 12.1: checa a janela mínima ANTES de reivindicar clicked_at —
      // um scanner sem UA reconhecível que bate segundos após o envio não
      // "gasta" o slot de primeiro clique; um clique humano real mais tarde
      // ainda é contado normalmente.
      const { data: recipientForFreshnessCheck } = await sb
        .from('campaign_recipients')
        .select('sent_at')
        .eq('id', link.recipient_id)
        .maybeSingle()
      if (isTooSoonAfterSent(recipientForFreshnessCheck?.sent_at ?? null)) {
        return redirect
      }

      const { data: updated } = await sb
        .from('email_tracking_links')
        .update({ clicked_at: new Date().toISOString() })
        .eq('id', linkId)
        .is('clicked_at', null)  // condição atômica — apenas uma requisição concorrente vence
        .select('recipient_id')
        .maybeSingle()

      if (updated) {
        const { data: recipient } = await sb
          .from('campaign_recipients')
          .select('lead_id, campaign_id')
          .eq('id', updated.recipient_id)
          .maybeSingle()

        if (recipient) {
          await Promise.all([
            // 'clicou' sempre sobrescreve 'abriu' (hierarquia de engajamento)
            sb.from('campaign_recipients').update({ status: 'clicou' }).eq('id', updated.recipient_id),
            sb.rpc('increment_lead_score', { p_lead_id: recipient.lead_id, p_delta: 25, p_factor: 'email_clicked' }),
            sb.rpc('increment_campaign_click', { p_campaign_id: recipient.campaign_id }),
          ])

          notifyOperator(sb, recipient.lead_id, recipient.campaign_id, 'click').catch(() => {})
          qualifyByEmailScore(sb, recipient.lead_id).catch(() => {})
        }
      }
    } catch (err) {
      // Não bloquear o redirect mesmo se o tracking falhar
      await logError(sb, { functionName: 'track', error: err })
      console.error('[track/click] processing error:', err)
    }

    return redirect
  }

  // ── Descadastro: /u/{recipient_id} ───────────────────────────────────────
  const unsubMatch = path.match(/\/u\/([0-9a-f-]{36})/i)
  if (unsubMatch) {
    const recipientId = unsubMatch[1]
    const method = req.method.toUpperCase()

    // RFC 8058: descadastro seguro requer POST explícito para evitar opt-out involuntário
    // por prefetch de clientes de email (Gmail, Outlook, Apple Mail) ou bots de segurança.
    // GET agora retorna página de confirmação; somente POST executa o descadastro.
    if (method !== 'POST') {
      // Página de confirmação estática — não incorpora req.url para prevenir HTML injection.
      const recipientIdSafe = recipientId.replace(/[^0-9a-f-]/gi, '')
      const confirmHtml = `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="utf-8"><title>Confirmar descadastro</title></head>
<body style="font-family:sans-serif;max-width:480px;margin:4rem auto;padding:0 1rem">
  <h2>Deseja se descadastrar dos emails?</h2>
  <p>Se você clicar em confirmar, não receberá mais emails desta empresa.</p>
  <form method="POST" action="">
    <button type="submit" style="padding:.75rem 1.5rem;background:#d32f2f;color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:1rem">
      Confirmar descadastro
    </button>
  </form>
</body>
</html>`
      return new Response(confirmHtml, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    }

    try {
      const { data: recipient, error: recipientErr } = await sb
        .from('campaign_recipients')
        .select('lead_id')
        .eq('id', recipientId)
        .maybeSingle()

      if (recipientErr) console.error('[track/unsub] recipient fetch error:', recipientErr)

      // Achado HIGH da auditoria 2026-10-02: e-mail de Automações/Follow-up
      // (actionSendEmail, trigger-processor) não passa por campaign_recipients
      // -- usa lead.id diretamente como identificador do link (ver
      // trigger-processor/index.ts). Fallback: se o id não bateu com nenhum
      // campaign_recipients, trata o mesmo valor como lead_id direto. Risco
      // aceito: conhecer um lead_id permite descadastrar aquele lead -- mesma
      // superfície de exposição que campaign_recipients.id já tem hoje (ambos
      // são só um UUID que o PRÓPRIO destinatário recebeu no link do e-mail).
      let leadId = recipient?.lead_id as string | null
      if (!leadId) {
        const { data: directLead, error: directLeadErr } = await sb
          .from('leads')
          .select('id')
          .eq('id', recipientId)
          .maybeSingle()
        if (directLeadErr) console.error('[track/unsub] direct lead fetch error:', directLeadErr)
        leadId = (directLead?.id as string | undefined) ?? null
      }
      if (leadId) {
        const { data: lead, error: leadErr } = await sb
          .from('leads')
          .select('id, org_id, name, tags, notes, unsubscribed_email, status')
          .eq('id', leadId)
          .maybeSingle()

        if (leadErr) console.error('[track/unsub] lead fetch error:', leadErr)

        if (lead) {
          const leadIdStr = String(lead.id)
          const orgIdStr  = String(lead.org_id)

          // Atômica: atualiza apenas se o lead ainda NÃO está descartado.
          // Usar status (não unsubscribed_email) como guarda — garante que um lead
          // com status resetado manualmente mas unsubscribed_email=true ainda seja processado.
          // O .select('id') retorna a linha se o UPDATE afetou alguma linha, null caso contrário.
          const { data: updated, error: updateErr } = await sb
            .from('leads')
            .update({
              status: 'descartado',
              unsubscribed_email: true,
              unsubscribed_at: new Date().toISOString(),
              unsubscribed_reason: 'opt_out',
            })
            .eq('id', leadIdStr)
            .neq('status', 'descartado')
            .select('id')
            .maybeSingle()

          if (updateErr) {
            console.error('[track/unsub] lead update error:', JSON.stringify(updateErr))
          } else if (updated) {
            // Primeira vez (ou status foi resetado) — score, tags, nota e notificação
            const currentTags: string[] = (lead.tags as string[]) ?? []
            const newTags = currentTags.includes('descartado-email')
              ? currentTags
              : [...currentTags, 'descartado-email']

            const now = new Date()
            const d = now
            const dateStr = `${d.getUTCDate().toString().padStart(2,'0')}/${(d.getUTCMonth()+1).toString().padStart(2,'0')}/${d.getUTCFullYear()} ${d.getUTCHours().toString().padStart(2,'0')}:${d.getUTCMinutes().toString().padStart(2,'0')}`
            const noteText = `Descadastrado via link no e-mail em ${dateStr} UTC.\n\nO lead solicitou descadastro e nao recebera mais e-mails.`
            const existingNotes = ((lead.notes as string | null) ?? '').trim()
            const updatedNotes  = existingNotes ? `${existingNotes}\n${noteText}` : noteText

            // Decrementa score: opt-out explícito é sinal negativo forte.
            // .then() sem args converte o builder em Promise nativa antes do
            // .catch() — esta versão do SDK não implementa .catch() direto no
            // builder do .rpc() (mesmo padrão já usado abaixo para .from()).
            sb.rpc('increment_lead_score', { p_lead_id: leadIdStr, p_delta: -30, p_factor: 'email_unsubscribed' })
              .then().catch((e: unknown) => console.error('[track/unsub] score decrement error:', e))

            sb.from('leads').update({ tags: newTags, notes: updatedNotes })
              .eq('id', leadIdStr)
              .then().catch((e: unknown) => console.error('[track/unsub] tags/notes error:', e))

            await sb.from('notifications').insert({
              org_id: orgIdStr,
              title: `${String(lead.name)} se descadastrou`,
              body: 'O lead clicou em "se descadastrar" no e-mail e foi movido para Descartado.',
              type: 'info',
              link: `/pipeline`,
            })
          } else {
            // Já descartado — pré-fetch ou duplo clique, ignora silenciosamente
            console.log('[track/unsub] lead already descartado, skipping notification:', leadIdStr)
          }
        }
      }
    } catch (err) {
      await logError(sb, { functionName: 'track', error: err })
      console.error('[track/unsub] unexpected error:', err)
    }

    // Redireciona para página de confirmação no app (evita problemas de encoding no Edge Function)
    return Response.redirect('https://dizpara.com/descadastro', 302)
  }

  return new Response('Not found', { status: 404 })
  } catch (err) {
    console.error('[track] unhandled error:', err)
    return new Response(PIXEL_GIF, { headers: PIXEL_HEADERS })
  }
})

async function qualifyByEmailScore(
  sb: ReturnType<typeof createClient>,
  leadId: string,
) {
  const { data: lead } = await sb
    .from('leads')
    .select('id, org_id, name, status, tags, notes, lead_score, unsubscribed_email')
    .eq('id', leadId)
    .maybeSingle()

  if (!lead) return
  if (lead.status !== 'em_contato') return
  if ((lead.lead_score ?? 0) < 75) return
  // Não qualificar lead que já pediu descadastro
  if (lead.unsubscribed_email) return

  const now = new Date()
  const dateStr = now.toLocaleDateString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  })
  const noteText = `✅ Qualificado automaticamente via E-mail em ${dateStr}.\n\nScore de engajamento atingiu ${lead.lead_score} pontos (abertura + cliques na campanha).`
  const existingNotes = ((lead.notes as string | null) ?? '').trim()
  const updatedNotes = existingNotes ? `${existingNotes}\n${noteText}` : noteText

  const currentTags: string[] = (lead.tags as string[]) ?? []
  const newTags = currentTags.includes('qualificado-email')
    ? currentTags
    : [...currentTags, 'qualificado-email']

  await Promise.all([
    sb.from('leads').update({
      status: 'qualificado',
      tags: newTags,
      notes: updatedNotes,
    }).eq('id', lead.id).eq('org_id', lead.org_id).eq('status', 'em_contato'),
    sb.from('notifications').insert({
      org_id: lead.org_id,
      title: `🔥 ${lead.name} se qualificou via E-mail`,
      body: `Score de engajamento atingiu ${lead.lead_score} pontos. Acesse o pipeline.`,
      type: 'success',
      link: '/pipeline',
    }),
  ])
}

async function notifyOperator(
  sb: ReturnType<typeof createClient>,
  leadId: string,
  campaignId: string,
  event: 'open' | 'click',
) {
  const [{ data: lead }, { data: campaign }] = await Promise.all([
    sb.from('leads').select('name').eq('id', leadId).maybeSingle(),
    sb.from('campaigns').select('name, org_id').eq('id', campaignId).maybeSingle(),
  ])
  if (!lead || !campaign) return

  const title = event === 'open'
    ? `${lead.name} abriu seu e-mail`
    : `${lead.name} clicou no link do e-mail`
  const body = event === 'open'
    ? `Campanha: "${campaign.name}". Ótimo momento para entrar em contato!`
    : `Campanha: "${campaign.name}". Lead engajado — hora certa para ligar!`

  await sb.from('notifications').insert({
    org_id: campaign.org_id,
    title,
    body,
    type: 'success',
    link: `/leads/${leadId}`,
  })
}
