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

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204 })

  const path = new URL(req.url).pathname
  const sb   = createClient(SUPABASE_URL, SERVICE_KEY)

  // ── Pixel de abertura: /p/{recipient_id} ──────────────────────────────────
  const openMatch = path.match(/\/p\/([0-9a-f-]{36})/i)
  if (openMatch) {
    const recipientId = openMatch[1]

    const { data: recipient } = await sb
      .from('campaign_recipients')
      .select('id, status, lead_id, campaign_id')
      .eq('id', recipientId)
      .maybeSingle()

    // Só processa transição 'enviado' → 'abriu' (nunca downgrade de 'clicou')
    if (recipient?.status === 'enviado') {
      await Promise.all([
        sb.from('campaign_recipients').update({ status: 'abriu' }).eq('id', recipientId),
        sb.rpc('increment_lead_score', { p_lead_id: recipient.lead_id, p_delta: 15, p_factor: 'email_opened' }),
        sb.rpc('increment_campaign_open', { p_campaign_id: recipient.campaign_id }),
      ])

      // Notificação assíncrona — não bloqueia resposta
      notifyOperator(sb, recipient.lead_id, recipient.campaign_id, 'open').catch(() => {})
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

    // Atualização atômica: só processa se clicked_at ainda é null (previne race condition e double-counting)
    try {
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
        }
      }
    } catch (err) {
      // Não bloquear o redirect mesmo se o tracking falhar
      console.error('[track/click] processing error:', err)
    }

    return redirect
  }

  return new Response('Not found', { status: 404 })
})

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
