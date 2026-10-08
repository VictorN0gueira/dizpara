// Templates HTML pra emails transacionais (compra, renovacao, cancelamento,
// alerta de inadimplencia). Mantem o mesmo visual dos emails de Auth do
// Supabase pra coerencia da marca DizPara.
//
// Paleta:
//   Navy   #0A0A93
//   Blue   #008BFE
//   Cyan   #09C0E0
//   Lime   #BCE34F
//
// Compatibilidade de email: estilos inline, tabelas pra layout, sem CSS
// avancado (Outlook + Gmail clipam media queries e classes).

import { canUseOfficialWhatsApp } from './plan-features.ts'
import { brtDateKey } from './brt-time.ts'
import { LEAD_ENRICHMENT_LIMITS, SITE_ENRICH_OPENS_AT, isSiteEnrichOpen } from './plan-limits.ts'

const APP_URL = 'https://dizpara.com'

const PLAN_LABELS: Record<string, string> = {
  basico: 'Básico',
  inicial: 'Starter',
  pro: 'Pro',
  business: 'Business',
}

// Precos sincronizados com src/features/billing/Billing.tsx — atualizado em 2026-09-06
const PLAN_PRICES: Record<string, string> = {
  basico: 'R$ 87,00',
  inicial: 'R$ 187,00',
  pro: 'R$ 547,00',
  business: 'sob consulta',
}

const PLAN_LEADS: Record<string, string> = {
  basico: '200',
  inicial: '450',
  pro: '1.300',
  business: 'customizado',
}

const PLAN_FLOW_LIMITS: Record<string, string> = {
  basico: '1',
  inicial: '5',
  pro: '10',
  business: 'personalizado',
}

// Total de conexões WhatsApp por plano (qualquer combinação de provider
// desde a migration 535 — sem sub-limite por tipo). Mesmos valores de
// src/app/providers/OrgContext.tsx WHATSAPP_LIMITS e
// supabase/functions/connect-whatsapp/index.ts — manter em sincronia.
// Migration 536: business vira 'personalizado' (limite configurável por
// org, um número fixo aqui poderia não bater com o que foi negociado).
const PLAN_WHATSAPP_LIMITS: Record<string, string> = {
  basico: '0',
  inicial: '2',
  pro: '5',
  business: 'personalizado',
}

// Campanhas de WhatsApp DISPARADAS por ciclo (não é volume de mensagens).
// Mesmos valores de migration 279_whatsapp_campaign_quota.sql e
// src/app/providers/OrgContext.tsx WHATSAPP_CAMPAIGN_LIMITS — manter em sincronia.
const PLAN_WHATSAPP_CAMPAIGNS: Record<string, string> = {
  basico: '—',
  inicial: '50',
  pro: '150',
  business: 'personalizado',
}

// Capacidade da BASE de leads (estoque — nunca reseta, eixo distinto de
// PLAN_LEADS que é captura por ciclo). Mesmos valores de
// src/app/providers/OrgContext.tsx STORAGE_CAP_LIMITS e migration 298 — manter em sincronia.
const PLAN_STORAGE_CAP: Record<string, string> = {
  basico: '1.500',
  inicial: '3.500',
  pro: '10.000',
  business: 'personalizado',
}

// Fase 2, Bloco 8: mesmo limite de templates do canal oficial (migration 524
// / OrgContext.tsx TEMPLATE_LIMITS) -- mantido em sync manualmente, mesma
// convencao dos mapas PLAN_WHATSAPP_LIMITS/PLAN_FLOW_LIMITS acima. Migration
// 535 removeu o sub-limite de CONEXÕES oficiais (era PLAN_OFFICIAL_INSTANCE_LIMITS
// aqui) -- acesso ao canal oficial agora é só o gate booleano
// canUseOfficialWhatsApp (importado abaixo), sem contagem de conexão própria.
// Migration 536: business vira string 'personalizado' (limite configurável
// por org) em vez de número fixo.
const PLAN_TEMPLATE_LIMITS: Record<string, string> = { basico: '0', inicial: '10', pro: '30', business: 'personalizado' }

// Enriquecimento de leads pelo site: cota mensal do plano ("900 leituras/mês"). O recurso abre para os clientes em 12/11/2026 (vigência dos
// novos Termos): antes disso o e-mail diz a data em vez de prometer o recurso já. Business tem valor FIXO (30.000). Valores e data são
// espelhos de plan-limits.ts (travados por plan-limits-enrichment.test.ts). Vazio para plano desconhecido.
function siteEnrichQuota(plan: string): string {
  const limit = LEAD_ENRICHMENT_LIMITS[plan]
  return limit === undefined ? '' : `${limit.toLocaleString('pt-BR')} leituras/mês`
}

function siteEnrichOpensLabel(): string {
  return `a partir de ${new Date(SITE_ENRICH_OPENS_AT).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric' })}`
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]!))
}

// Fase 27.13: nenhum transacional tinha parte text/plain — pior no
// data_subject_confirmation (notificação legal cujo único botão de
// confirmação fica ilegível sem HTML). Fallback genérico em vez de duplicar
// texto em cada um dos 13 templates: extrai o link do CTA antes de descartar
// as tags (senão o único jeito de agir na mensagem se perde no plain text).
export function htmlToPlainText(html: string): string {
  const ctaMatch = html.match(/<a\s[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/)
  const withoutHead = html.replace(/<head[\s\S]*?<\/head>/i, '')
  const withoutHiddenPreheader = withoutHead.replace(/<div style="display:none[\s\S]*?<\/div>/i, '')
  const text = withoutHiddenPreheader
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|td|tr|h1|h2|h3|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return ctaMatch ? `${text}\n\n${ctaMatch[2].trim()}: ${ctaMatch[1]}` : text
}

function formatBrazilianDate(iso: string): string {
  try {
    const d = new Date(iso)
    return d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: 'long', year: 'numeric' })
  } catch { return iso }
}

// Shell HTML compartilhado — header gradient, card branco, footer.
function wrap(opts: {
  preheader: string
  heading: string
  bodyHtml: string
  ctaLabel?: string
  ctaUrl?: string
  accent?: 'blue' | 'amber' | 'red' | 'lime' | 'violet'
}): string {
  const accents: Record<string, { color: string; bg: string }> = {
    blue:   { color: '#008BFE', bg: 'linear-gradient(135deg,#0A0A93,#008BFE)' },
    amber:  { color: '#f59e0b', bg: 'linear-gradient(135deg,#b45309,#f59e0b)' },
    red:    { color: '#ef4444', bg: 'linear-gradient(135deg,#991b1b,#ef4444)' },
    lime:   { color: '#65a30d', bg: 'linear-gradient(135deg,#0A0A93,#BCE34F)' },
    violet: { color: '#7c3aed', bg: 'linear-gradient(135deg,#4c1d95,#7c3aed)' },
  }
  const accent = accents[opts.accent ?? 'blue']
  const cta = opts.ctaLabel && opts.ctaUrl ? `
    <p style="text-align:center;margin:0 0 24px">
      <a href="${opts.ctaUrl}" style="display:inline-block;background:${accent.color};color:#fff;text-decoration:none;padding:14px 28px;border-radius:10px;font-weight:700;font-size:14px">${escapeHtml(opts.ctaLabel)}</a>
    </p>` : ''

  return `<!DOCTYPE html><html lang="pt-BR"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(opts.heading)}</title>
</head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f4f4f5;margin:0;padding:24px">
<div style="display:none;font-size:1px;color:#f4f4f5;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden">${escapeHtml(opts.preheader)}</div>
<table cellpadding="0" cellspacing="0" border="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.05)">
  <tr><td bgcolor="${accent.color}" style="background:${accent.bg};padding:28px;text-align:center">
    <div style="font-size:24px;font-weight:800;color:#ffffff;letter-spacing:-0.5px">DizPara</div>
  </td></tr>
  <tr><td style="padding:36px 32px 24px">
    <h1 style="color:#0A0A93;margin:0 0 16px;font-size:22px;font-weight:800;line-height:1.3">${escapeHtml(opts.heading)}</h1>
    ${opts.bodyHtml}
    ${cta}
  </td></tr>
  <tr><td style="padding:18px 32px;background:#fafafa;color:#a1a1aa;font-size:12px;text-align:center;border-top:1px solid #f4f4f5">
    DizPara · plataforma de captura e disparo de leads B2B<br>
    <span style="color:#d4d4d8">Voce esta recebendo este e-mail por ter uma conta em <a href="${APP_URL}" style="color:#008BFE;text-decoration:none">dizpara.com</a></span>
  </td></tr>
</table>
</body></html>`
}

// ─── 1. COMPRA BEM-SUCEDIDA ───────────────────────────────────────
export function purchaseTemplate(opts: {
  userName: string
  plan: string
  currentPeriodEnd: string
  amountPaidBrl?: string
  /** Só para teste: o instante "agora" (decide se o enriquecimento pelo site já abriu). */
  nowMs?: number
}): { subject: string; html: string } {
  const planLabel = PLAN_LABELS[opts.plan] ?? opts.plan
  const enrichQuota = siteEnrichQuota(opts.plan)
  const enrichLine = enrichQuota
    ? `<p style="margin:6px 0 0;color:#52525b;font-size:13px">Enriquecimento de leads pelo site: ${enrichQuota}${isSiteEnrichOpen(opts.nowMs) ? '' : ` (${siteEnrichOpensLabel()})`}</p>`
    : ''
  // Fase 27.6 (Ultimate Code Review, ALTO): sempre usava PLAN_PRICES (preço
  // mensal cheio) rotulado com "/mês" — quem paga anual (-10%, valor à vista
  // diferente) ou um price ID legado recebia o e-mail com preço e período
  // errados. amountPaidBrl vem do valor real cobrado no Stripe
  // (session.amount_total); sem "/mês" fixo, igual ao padrão já usado em
  // renewalTemplate.
  const planPrice = opts.amountPaidBrl ?? PLAN_PRICES[opts.plan] ?? '—'
  const planLeads = PLAN_LEADS[opts.plan] ?? '—'
  const planWhatsappCampaigns = PLAN_WHATSAPP_CAMPAIGNS[opts.plan] ?? '—'
  const nextBilling = formatBrazilianDate(opts.currentPeriodEnd)

  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>! Sua assinatura DizPara foi confirmada com sucesso. Bem-vindo à plataforma — sua conta esta ativa e pronta pra capturar leads.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f4f4f5;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0 0 4px;color:#71717a;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Plano contratado</p>
        <p style="margin:0;color:#0A0A93;font-size:20px;font-weight:800">${planLabel}</p>
        <p style="margin:8px 0 0;color:#52525b;font-size:13px">${planPrice} · ${planLeads} leads/mês${opts.plan !== 'basico' ? ` · ${planWhatsappCampaigns} campanhas de WhatsApp/mês` : ''}</p>
        ${enrichLine}
        <p style="margin:6px 0 0;color:#71717a;font-size:12px">Próxima cobrança: ${nextBilling}</p>
      </td></tr>
    </table>
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 8px;font-size:14px">
      <strong>Primeiros passos:</strong>
    </p>
    <ul style="color:#52525b;line-height:1.7;margin:0 0 20px;padding-left:20px;font-size:14px">
      <li>Configure uma conta de email SMTP (ou conecte seu Gmail)</li>
      <li>Conecte uma instância WhatsApp pra disparos automatizados</li>
      <li>Capture seus primeiros leads pelo Google Maps</li>
      <li><strong>Ative o Radar de Oportunidades</strong>: crie um monitor do seu nicho e receba negócios novos no automático, toda semana</li>
    </ul>
  `

  return {
    subject: `Bem-vindo ao DizPara — plano ${planLabel} ativado`,
    html: wrap({
      preheader: `Sua assinatura ${planLabel} foi ativada. Comece a capturar leads agora.`,
      heading: `Assinatura ativada com sucesso 🎉`,
      bodyHtml: body,
      ctaLabel: 'Acessar a plataforma',
      ctaUrl: `${APP_URL}/dashboard`,
      accent: 'blue',
    }),
  }
}

// ─── 2. RENOVAÇÃO BEM-SUCEDIDA ─────────────────────────────────────
export function renewalTemplate(opts: {
  userName: string
  plan: string
  currentPeriodEnd: string
  amountPaidBrl?: string
}): { subject: string; html: string } {
  const planLabel = PLAN_LABELS[opts.plan] ?? opts.plan
  const planPrice = opts.amountPaidBrl ?? PLAN_PRICES[opts.plan] ?? '—'
  const nextBilling = formatBrazilianDate(opts.currentPeriodEnd)
  const hasWhatsappCampaigns = opts.plan !== 'basico'

  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>! Recebemos o pagamento da renovação da sua assinatura DizPara. Tudo continua funcionando normalmente.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f4f4f5;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0 0 4px;color:#71717a;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Renovação confirmada</p>
        <p style="margin:0;color:#0A0A93;font-size:18px;font-weight:800">Plano ${planLabel} · ${planPrice}</p>
        <p style="margin:8px 0 0;color:#52525b;font-size:13px">Próxima cobrança em <strong>${nextBilling}</strong></p>
      </td></tr>
    </table>
    <p style="color:#52525b;line-height:1.6;margin:0;font-size:13px">
      Seu ciclo de leads${hasWhatsappCampaigns ? ` e sua cota de ${PLAN_WHATSAPP_CAMPAIGNS[opts.plan] ?? '—'} campanhas de WhatsApp/mês` : ''} também foram renovados. Para gerenciar sua assinatura, atualizar o cartão ou trocar de plano, acesse <a href="${APP_URL}/billing" style="color:#008BFE">Planos & Faturamento</a>.
    </p>
  `

  return {
    subject: `Renovação confirmada — DizPara ${planLabel}`,
    html: wrap({
      preheader: `Recebemos seu pagamento. Próxima cobrança em ${nextBilling}.`,
      heading: `Renovação processada com sucesso`,
      bodyHtml: body,
      ctaLabel: 'Ver minha assinatura',
      ctaUrl: `${APP_URL}/billing`,
      accent: 'blue',
    }),
  }
}

// ─── 3. CANCELAMENTO ────────────────────────────────────────────────
export function cancellationTemplate(opts: {
  userName: string
  plan: string
  refundAmountBrl?: number
  refundReason?: 'reincident' | 'minimum_window' | 'no_refund_due' | 'refund_failed' | null
}): { subject: string; html: string } {
  const planLabel = PLAN_LABELS[opts.plan] ?? opts.plan
  const refundAmountBrl = opts.refundAmountBrl ?? 0
  const hasRefund = refundAmountBrl > 0

  const noRefundText = opts.refundReason === 'reincident'
    ? 'Sem reembolso proporcional nesta assinatura — o reembolso proporcional já foi utilizado anteriormente nesta conta.'
    : opts.refundReason === 'minimum_window'
      ? 'Sem reembolso proporcional — cancelamento dentro dos primeiros dias do ciclo atual.'
      : opts.refundReason === 'refund_failed'
        ? 'Houve um problema ao processar seu reembolso. Nossa equipe já foi notificada e vai entrar em contato para resolver.'
        : 'Sem reembolso proporcional neste ciclo.'

  const refundBlockHtml = hasRefund
    ? `<p style="margin:0;color:#166534;font-size:16px;font-weight:800">Reembolso proporcional: R$ ${refundAmountBrl.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</p>
       <p style="margin:4px 0 0;color:#15803d;font-size:12px">Creditado no seu cartão em até 5 dias úteis.</p>`
    : `<p style="margin:0;color:#92400e;font-size:13px">${noRefundText}</p>`

  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>. Confirmamos o cancelamento da sua assinatura do plano <strong>${planLabel}</strong>. Seu acesso aos recursos pagos foi encerrado.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:${hasRefund ? '#f0fdf4' : '#fef3c7'};border:1px solid ${hasRefund ? '#bbf7d0' : '#fde68a'};border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        ${refundBlockHtml}
      </td></tr>
    </table>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#fef3f2;border:1px solid #fecdca;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0;color:#b42318;font-size:14px;font-weight:700">O que acontece agora</p>
        <ul style="color:#7f1d1d;line-height:1.7;margin:8px 0 0;padding-left:20px;font-size:13px">
          <li>Sua conta continua existindo — leads capturados ficam preservados</li>
          <li>Campanhas em andamento foram pausadas automaticamente</li>
          <li>Você pode reativar a qualquer momento sem perder seus dados</li>
        </ul>
      </td></tr>
    </table>
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 8px;font-size:14px">
      Cancelou sem querer? Ou quer voltar com outro plano? É só assinar novamente — tudo retorna como estava.
    </p>
    <p style="color:#71717a;line-height:1.6;margin:0;font-size:13px">
      Sentiremos sua falta. Se quiser nos contar o que poderia melhorar, responda este e-mail — leio cada resposta.
    </p>
  `

  return {
    subject: `Assinatura cancelada — DizPara`,
    html: wrap({
      preheader: `Confirmamos o cancelamento do seu plano ${planLabel}. Você pode reativar quando quiser.`,
      heading: `Assinatura cancelada`,
      bodyHtml: body,
      ctaLabel: 'Reativar minha conta',
      ctaUrl: `${APP_URL}/billing`,
      accent: 'red',
    }),
  }
}

// ─── 3b. CONTA SUSPENSA (ação administrativa) ──────────────────────
export function accountSuspendedTemplate(opts: {
  userName: string
  reason: string
}): { subject: string; html: string } {
  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>. Sua conta no DizPara foi <strong>suspensa</strong> e o acesso está temporariamente bloqueado.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#fef3f2;border:1px solid #fecdca;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0 0 4px;color:#b42318;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Motivo informado</p>
        <p style="margin:0;color:#7f1d1d;font-size:14px;line-height:1.6">${escapeHtml(opts.reason)}</p>
      </td></tr>
    </table>
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 8px;font-size:14px">
      Seus dados e configurações continuam preservados — nada é apagado durante a suspensão.
    </p>
    <p style="color:#71717a;line-height:1.6;margin:0;font-size:13px">
      Pra regularizar e recuperar o acesso, entre em contato conosco respondendo este e-mail ou escrevendo pra <a href="mailto:contato@vnone.com.br" style="color:#008BFE">contato@vnone.com.br</a>.
    </p>
  `

  return {
    subject: `Sua conta foi suspensa — DizPara`,
    html: wrap({
      preheader: `Sua conta foi suspensa. Entre em contato pra regularizar.`,
      heading: `Conta suspensa`,
      bodyHtml: body,
      ctaLabel: 'Falar com o suporte',
      ctaUrl: 'mailto:contato@vnone.com.br',
      accent: 'red',
    }),
  }
}

// ─── 3b1b. ACESSO DE PLATFORM ADMIN CONCEDIDO/REVOGADO (alerta pros outros admins) ───
// Achado MÉDIO 2026-09-04 (Fase 2 da mega-auditoria): grant_admin/revoke_admin
// — a ação mais sensível do painel (concede/revoga o privilégio mais alto do
// sistema) — não avisava NINGUÉM além de quem executou. Uma sessão de admin
// comprometida podia conceder acesso admin a uma conta própria (backdoor)
// sem que os outros admins soubessem até uma revisão manual do audit log.
// Mesmo raciocínio de passwordResetByAdminTemplate: torna a ação visível pra
// quem tem poder de reagir (os outros admins), independente do painel.
export function platformAdminChangeTemplate(opts: {
  userName: string
  action: 'granted' | 'revoked'
  targetEmail: string
  actorEmail: string
  notes: string | null
}): { subject: string; html: string } {
  const isGrant = opts.action === 'granted'
  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>. Um alerta de segurança do painel SuperAdmin: acesso de administrador da plataforma foi <strong>${isGrant ? 'concedido' : 'revogado'}</strong>.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#fef3f2;border:1px solid #fecdca;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0 0 4px;color:#b42318;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">${isGrant ? 'Acesso concedido a' : 'Acesso revogado de'}</p>
        <p style="margin:0;color:#7f1d1d;font-size:15px;font-weight:700">${escapeHtml(opts.targetEmail)}</p>
        <p style="margin:8px 0 0;color:#b42318;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Executado por</p>
        <p style="margin:0;color:#7f1d1d;font-size:14px">${escapeHtml(opts.actorEmail)}</p>
        ${opts.notes ? `<p style="margin:8px 0 0;color:#7f1d1d;font-size:13px"><strong>Nota:</strong> ${escapeHtml(opts.notes)}</p>` : ''}
      </td></tr>
    </table>
    <p style="color:#71717a;line-height:1.6;margin:0;font-size:13px">
      Se você não reconhece esta ação, revise o log de auditoria do painel imediatamente.
    </p>
  `

  return {
    subject: `[Segurança] Acesso admin ${isGrant ? 'concedido' : 'revogado'}: ${opts.targetEmail}`,
    html: wrap({
      preheader: `Acesso de platform admin ${isGrant ? 'concedido a' : 'revogado de'} ${opts.targetEmail}, por ${opts.actorEmail}.`,
      heading: `Alerta de segurança: acesso admin ${isGrant ? 'concedido' : 'revogado'}`,
      bodyHtml: body,
      ctaLabel: 'Revisar log de auditoria',
      ctaUrl: `${APP_URL}/admin/audit`,
      accent: 'red',
    }),
  }
}

// ─── 3b2. SENHA REDEFINIDA POR UM ADMINISTRADOR DA PLATAFORMA ───
// Ultimate Code Review 5.8: resetUserPassword (admin-actions) trocava a
// senha sem nunca avisar o titular da conta — um takeover via superadmin
// comprometido/mal-intencionado passava despercebido até a vítima tentar
// logar e falhar. Este e-mail é o que torna a ação visível pra quem foi
// afetado, independente do que aconteça no painel administrativo.
export function passwordResetByAdminTemplate(opts: {
  userName: string
  reason: string
}): { subject: string; html: string } {
  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>. A senha da sua conta no DizPara foi <strong>redefinida por um administrador da plataforma</strong>.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#fef3f2;border:1px solid #fecdca;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0 0 4px;color:#b42318;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Motivo informado</p>
        <p style="margin:0;color:#7f1d1d;font-size:14px;line-height:1.6">${escapeHtml(opts.reason)}</p>
      </td></tr>
    </table>
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 8px;font-size:14px">
      Todas as sessões abertas com a senha anterior foram encerradas. Se você não solicitou essa mudança, entre em contato imediatamente.
    </p>
    <p style="color:#71717a;line-height:1.6;margin:0;font-size:13px">
      Dúvidas? Responda este e-mail ou escreva pra <a href="mailto:contato@vnone.com.br" style="color:#008BFE">contato@vnone.com.br</a>.
    </p>
  `

  return {
    subject: `Sua senha foi redefinida por um administrador — DizPara`,
    html: wrap({
      preheader: `Um administrador da plataforma redefiniu a senha da sua conta.`,
      heading: `Senha redefinida`,
      bodyHtml: body,
      ctaLabel: 'Falar com o suporte',
      ctaUrl: 'mailto:contato@vnone.com.br',
      accent: 'red',
    }),
  }
}

// ─── 3c. CONTA REATIVADA (pagamento recuperado automaticamente) ───
export function accountReactivatedTemplate(opts: {
  userName: string
}): { subject: string; html: string } {
  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>! Seu pagamento foi confirmado e sua conta no DizPara foi <strong>reativada automaticamente</strong>.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0;color:#166534;font-size:15px;font-weight:600">Acesso liberado — pode usar normalmente</p>
      </td></tr>
    </table>
    <p style="color:#71717a;line-height:1.6;margin:0;font-size:13px">
      Todos os seus dados e configurações foram preservados durante o período de suspensão.
    </p>
  `

  return {
    subject: `Sua conta foi reativada — DizPara`,
    html: wrap({
      preheader: `Pagamento confirmado — acesso à sua conta liberado novamente.`,
      heading: `Conta reativada`,
      bodyHtml: body,
      ctaLabel: 'Acessar o DizPara',
      ctaUrl: `${APP_URL}/dashboard`,
      accent: 'lime',
    }),
  }
}

// ─── 4. COMPRA DE PACOTE EXTRA DE LEADS ────────────────────────────
export function topupPurchaseTemplate(opts: {
  userName: string
  leadsAdded: number
  amountPaidBrl: string
  cycleEndDate: string
}): { subject: string; html: string } {
  const leadsLabel = opts.leadsAdded.toLocaleString('pt-BR')
  const cycleEnd = formatBrazilianDate(opts.cycleEndDate)

  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>! Seu pacote extra de leads foi adicionado à sua conta. Já pode capturar agora.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f0f9ff;border:1px solid #bae6fd;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0 0 4px;color:#0369a1;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Pacote adicionado</p>
        <p style="margin:0;color:#0A0A93;font-size:22px;font-weight:800">+ ${leadsLabel} leads extras</p>
        <p style="margin:8px 0 0;color:#075985;font-size:13px">Pago: ${escapeHtml(opts.amountPaidBrl)} (cobrança única)</p>
        <p style="margin:6px 0 0;color:#0369a1;font-size:12px">Saldo acumula entre ciclos · não expiram</p>
      </td></tr>
    </table>
    <p style="color:#52525b;line-height:1.6;margin:0;font-size:13px">
      Os leads extras ficam somados ao seu limite do plano e <strong>não expiram</strong> — o saldo acumula entre ciclos até você usar. Se precisar de mais, compre um novo pacote a qualquer momento em <a href="${APP_URL}/billing" style="color:#008BFE">Planos & Faturamento</a>.
    </p>
  `

  return {
    subject: `+ ${leadsLabel} leads adicionados à sua conta DizPara`,
    html: wrap({
      preheader: `Pacote de ${leadsLabel} leads ativado. O saldo não expira — acumula entre ciclos.`,
      heading: `Pacote extra ativado ⚡`,
      bodyHtml: body,
      ctaLabel: 'Capturar leads agora',
      ctaUrl: `${APP_URL}/leads`,
      accent: 'lime',
    }),
  }
}

// ─── 4b. TROCA DE PLANO (upgrade / downgrade) ──────────────────────
export function planChangeTemplate(opts: {
  userName: string
  fromPlan: string
  toPlan: string
  direction: 'upgrade' | 'downgrade'
  currentPeriodEnd: string
  /** Só para teste: o instante "agora" (decide se o enriquecimento pelo site já abriu). */
  nowMs?: number
}): { subject: string; html: string } {
  const fromLabel = PLAN_LABELS[opts.fromPlan] ?? opts.fromPlan
  const toLabel = PLAN_LABELS[opts.toPlan] ?? opts.toPlan
  const toPrice = PLAN_PRICES[opts.toPlan] ?? '—'
  const toLeads = PLAN_LEADS[opts.toPlan] ?? '—'
  const nextBilling = formatBrazilianDate(opts.currentPeriodEnd)
  const isUp = opts.direction === 'upgrade'

  const toFlows = PLAN_FLOW_LIMITS[opts.toPlan] ?? '—'
  const toWhatsappCampaigns = PLAN_WHATSAPP_CAMPAIGNS[opts.toPlan] ?? '—'
  // Migration 536: os mapas viraram Record<string,string> (business ganhou o
  // texto genérico 'personalizado' em vez de um número fixo) -- as comparações
  // abaixo não podem mais depender do VALOR numérico do limite, só de qual
  // plano é (mesma troca de (LIMITS[plano] ?? 0) > 0 por plano !== 'basico'
  // já aplicada nos outros call sites deste arquivo). toWhatsappLimit continua
  // usado só pra EXIBIR o valor (ex.: "5 conexões" / "personalizado
  // conexões"), nunca mais pra comparação numérica.
  const toWhatsappLimit = PLAN_WHATSAPP_LIMITS[opts.toPlan] ?? '—'
  const toStorageCap = PLAN_STORAGE_CAP[opts.toPlan] ?? '—'
  const gainedWhatsappGroups = opts.fromPlan === 'basico' && opts.toPlan !== 'basico'
    ? ` Você também já pode disparar <strong>${toWhatsappCampaigns} campanhas de WhatsApp por mês</strong>, incluindo campanhas para grupos de WhatsApp.`
    : ''
  const lostWhatsappGroups = opts.toPlan === 'basico'
    ? ' <strong>Conexões de WhatsApp, campanhas de WhatsApp e campanhas para grupos foram removidas</strong> — volte a ter acesso fazendo upgrade a qualquer momento.'
    : ''
  const fromHasOfficial = canUseOfficialWhatsApp(opts.fromPlan)
  const toHasOfficial = canUseOfficialWhatsApp(opts.toPlan)
  const toTemplates = PLAN_TEMPLATE_LIMITS[opts.toPlan] ?? 0
  // Migration 535: não existe mais um sub-teto de CONEXÕES exclusivo pro
  // canal oficial -- o limite agora é só o total de whatsapp_instances
  // (toWhatsappLimit acima), qualquer combinação de tipo. O que diferencia
  // um plano do outro pro canal oficial é só o acesso (gate booleano) e o
  // número de templates aprovados.
  const gainedOfficialChannel = !fromHasOfficial && toHasOfficial
    ? ` Você também já pode conectar um número verificado pela <strong>API Oficial do WhatsApp (Meta Cloud API)</strong>, usando qualquer uma das suas <strong>${toWhatsappLimit} conexões WhatsApp</strong>, com até <strong>${toTemplates} templates</strong> aprovados.`
    : ''
  const lostOfficialChannel = !toHasOfficial && fromHasOfficial
    ? ' <strong>Conexões e templates do WhatsApp API Oficial (Meta) foram removidos</strong> — volte a ter acesso fazendo upgrade a qualquer momento.'
    : ''
  // Enriquecimento de leads pelo site: a cota do plano novo. Antes de 12/11/2026 diz a data de abertura; depois, num downgrade que
  // REDUZ a cota, explica o efeito real: o contador do mês não zera na troca de plano (quem já passou do novo teto fica sem pedir
  // até o mês seguinte).
  const toEnrichQuota = siteEnrichQuota(opts.toPlan)
  const enrichOpen = isSiteEnrichOpen(opts.nowMs)
  const enrichShrinks = (LEAD_ENRICHMENT_LIMITS[opts.toPlan] ?? 0) < (LEAD_ENRICHMENT_LIMITS[opts.fromPlan] ?? 0)
  const enrichSentence = toEnrichQuota
    ? ` Sua cota de <strong>enriquecimento de leads pelo site</strong> passa a ser de <strong>${toEnrichQuota}</strong>${enrichOpen ? '' : ` (${siteEnrichOpensLabel()})`}.${!isUp && enrichShrinks && enrichOpen ? ' O total <strong>já usado neste mês continua contando</strong>: se ele já atingiu ou passou do novo limite, novos pedidos ficam pausados até o próximo mês.' : ''}`
    : ''
  const extra = isUp
    ? `<table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:12px;margin:0 0 24px">
        <tr><td style="padding:14px 18px">
          <p style="margin:0;color:#166534;font-size:13px;font-weight:700">✓ Novos recursos já liberados</p>
          <p style="margin:4px 0 0;color:#15803d;font-size:12px">Seu limite de leads, conexões de WhatsApp, contas de e-mail, <strong>monitores do Radar de Oportunidades</strong> e <strong>Fluxos PLUS (${toFlows} fluxos)</strong> foram ampliados conforme o plano ${toLabel}. Sua <strong>base de leads</strong> também passa a guardar até <strong>${toStorageCap}</strong>.${gainedWhatsappGroups}${gainedOfficialChannel}${enrichSentence}</p>
        </td></tr>
       </table>`
    : `<table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#fffbeb;border:1px solid #fde68a;border-radius:12px;margin:0 0 24px">
        <tr><td style="padding:14px 18px">
          <p style="margin:0;color:#92400e;font-size:13px;font-weight:700">Atenção aos novos limites</p>
          <p style="margin:4px 0 0;color:#b45309;font-size:12px">Os limites do plano ${toLabel} passam a valer agora. Se você estiver acima do novo limite de leads, a captura fica pausada até o próximo ciclo. Sua <strong>base de leads</strong> passa a ter capacidade de <strong>${toStorageCap}</strong> — se você já tiver mais leads guardados que isso, nenhum lead é apagado: só a criação de leads novos fica pausada até você liberar espaço ou fazer upgrade. <strong>Fluxos PLUS: você passa a ter ${toFlows} fluxo(s) — os excedentes foram pausados automaticamente</strong> e podem ser reativados ao fazer upgrade.${lostWhatsappGroups}${lostOfficialChannel}${enrichSentence} Seus dados continuam preservados.</p>
        </td></tr>
       </table>`

  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>! ${isUp ? 'Seu plano foi atualizado — você agora tem acesso a mais recursos. 🚀' : 'Confirmamos a alteração do seu plano, conforme solicitado.'}
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f4f4f5;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0 0 4px;color:#71717a;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">${isUp ? 'Upgrade de plano' : 'Mudança de plano'}</p>
        <p style="margin:0;color:#0A0A93;font-size:18px;font-weight:800">${fromLabel} &rarr; ${toLabel}</p>
        <p style="margin:8px 0 0;color:#52525b;font-size:13px">${toPrice}/mês · ${toLeads} leads/mês${opts.toPlan !== 'basico' ? ` · ${toWhatsappCampaigns} campanhas de WhatsApp/mês` : ''}</p>
        <p style="margin:6px 0 0;color:#71717a;font-size:12px">Vigente imediatamente · Próxima cobrança: ${nextBilling}</p>
      </td></tr>
    </table>
    ${extra}
    <p style="color:#71717a;line-height:1.6;margin:0;font-size:13px">
      Para gerenciar sua assinatura ou trocar de plano novamente, acesse <a href="${APP_URL}/billing" style="color:#008BFE">Planos & Faturamento</a>.
    </p>
  `

  return {
    subject: isUp
      ? `Upgrade confirmado — você está no plano ${toLabel}`
      : `Plano alterado para ${toLabel} — DizPara`,
    html: wrap({
      preheader: isUp
        ? `Upgrade para ${toLabel} confirmado. Novos recursos já liberados.`
        : `Seu plano foi alterado de ${fromLabel} para ${toLabel}.`,
      heading: isUp ? `Plano atualizado com sucesso 🚀` : `Plano alterado`,
      bodyHtml: body,
      ctaLabel: 'Ver minha assinatura',
      ctaUrl: `${APP_URL}/billing`,
      accent: isUp ? 'lime' : 'blue',
    }),
  }
}

// ─── 4c. EXCLUSÃO DE CONTA ──────────────────────────────────────────
export function accountDeletionTemplate(opts: {
  userName: string
}): { subject: string; html: string } {
  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>. Confirmamos a <strong>exclusão da sua conta DizPara</strong>, conforme solicitado.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#fef3f2;border:1px solid #fecdca;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0;color:#b42318;font-size:14px;font-weight:700">O que foi removido</p>
        <ul style="color:#7f1d1d;line-height:1.7;margin:8px 0 0;padding-left:20px;font-size:13px">
          <li>Sua conta de acesso e dados de perfil</li>
          <li>Leads capturados, campanhas, formulários e automações</li>
          <li>Conexões de WhatsApp e configurações de e-mail</li>
        </ul>
        <p style="margin:10px 0 0;color:#991b1b;font-size:12px">A exclusão é permanente e os dados não podem ser recuperados.</p>
      </td></tr>
    </table>
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 8px;font-size:14px">
      Se havia uma assinatura ativa, ela foi encerrada e não haverá novas cobranças.
    </p>
    <p style="color:#71717a;line-height:1.6;margin:0;font-size:13px">
      Mudou de ideia? Você pode criar uma nova conta quando quiser. Se a exclusão não foi você quem solicitou, responda este e-mail imediatamente.
    </p>
  `

  return {
    subject: `Sua conta DizPara foi excluída`,
    html: wrap({
      preheader: `Confirmamos a exclusão da sua conta e de todos os dados associados.`,
      heading: `Conta excluída`,
      bodyHtml: body,
      ctaLabel: 'Criar nova conta',
      ctaUrl: `${APP_URL}/auth`,
      accent: 'red',
    }),
  }
}

// ─── CONFIRMAÇÃO DE SOLICITAÇÃO LGPD (data-subject-request) ─────────
// Destinatário aqui não é necessariamente cliente de nenhuma org — pode ser
// um lead capturado por qualquer cliente DizPara solicitando a própria
// exclusão (LGPD Art. 18, IV). send-transactional-email trata esse tipo sem
// exigir org_id (ver index.ts).
// Fase 4 da auditoria de veracidade/LGPD (2026-07-30): o template só sabia
// falar de exclusão (Art. 18 IV) — agora cobre os 4 tipos de solicitação que
// data-subject-request suporta. `requestType` é opcional e default 'erase'
// pra não quebrar nenhum chamador existente.
const DATA_SUBJECT_COPY: Record<string, { subject: string; heading: string; intro: string; cta: string }> = {
  erase: {
    subject: 'Confirme a exclusão dos seus dados — DizPara',
    heading: 'Confirmar exclusão de dados',
    intro: 'Recebemos sua solicitação de exclusão de dados pessoais (LGPD Art. 18, IV). Para confirmar e iniciar a remoção dos seus dados de todas as listas dos clientes DizPara, clique no botão abaixo.',
    cta: 'Confirmar exclusão de dados',
  },
  object: {
    subject: 'Confirme sua oposição ao tratamento de dados — DizPara',
    heading: 'Confirmar oposição ao tratamento',
    intro: 'Recebemos sua solicitação de oposição ao tratamento dos seus dados pessoais (LGPD Art. 18, §2). Para confirmar e parar todo contato futuro dos clientes DizPara que têm seus dados, clique no botão abaixo.',
    cta: 'Confirmar oposição',
  },
  revoke: {
    subject: 'Confirme a revogação do seu consentimento — DizPara',
    heading: 'Confirmar revogação de consentimento',
    intro: 'Recebemos sua solicitação de revogação do consentimento que você deu anteriormente. Para confirmar, clique no botão abaixo.',
    cta: 'Confirmar revogação',
  },
  rectify: {
    subject: 'Confirme sua solicitação de correção de dados — DizPara',
    heading: 'Confirmar solicitação de correção',
    intro: 'Recebemos sua solicitação de correção de dados pessoais (LGPD Art. 18, III). Para confirmar e encaminhar sua solicitação ao responsável pelos seus dados, clique no botão abaixo.',
    cta: 'Confirmar solicitação',
  },
}

export function dataSubjectConfirmationTemplate(opts: {
  confirmUrl: string
  requestType?: string
}): { subject: string; html: string } {
  const copy = DATA_SUBJECT_COPY[opts.requestType ?? 'erase'] ?? DATA_SUBJECT_COPY.erase
  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      ${copy.intro}
    </p>
    <p style="color:#71717a;line-height:1.6;margin:0;font-size:13px">
      Este link expira em 1 hora. Se você não fez essa solicitação, ignore este e-mail — nenhuma ação será tomada.
    </p>
  `

  return {
    subject: copy.subject,
    html: wrap({
      preheader: copy.intro,
      heading: copy.heading,
      bodyHtml: body,
      ctaLabel: copy.cta,
      ctaUrl: opts.confirmUrl,
      accent: 'red',
    }),
  }
}

// ─── 5. AVISO DE LIMPEZA DE DADOS (3 dias antes) ─────────────────────
export function cleanupWarningTemplate(opts: {
  userName: string
  cleanupDate: string
}): { subject: string; html: string } {
  const dateFormatted = formatBrazilianDate(opts.cleanupDate)

  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>! Em <strong>${dateFormatted} às 03:30h (horário de Brasília)</strong> será feita a limpeza automática dos dados históricos da sua conta DizPara.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f0f9ff;border:1px solid #bae6fd;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0 0 8px;color:#0369a1;font-size:13px;font-weight:700">O que será limpo:</p>
        <ul style="color:#075985;line-height:1.8;margin:0;padding-left:20px;font-size:13px">
          <li>Mensagens WhatsApp com mais de 60 dias</li>
          <li>Logs e registros de campanhas concluídas com mais de 90 dias</li>
          <li>Links de rastreamento de e-mail com mais de 90 dias</li>
          <li>Cache de buscas do Google Maps com mais de 30 dias</li>
          <li>Notificações lidas com mais de 30 dias</li>
        </ul>
      </td></tr>
    </table>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:14px 18px">
        <p style="margin:0;color:#166534;font-size:13px;font-weight:700">✓ Seus leads não são afetados</p>
        <p style="margin:4px 0 0;color:#15803d;font-size:12px">A lista de leads da sua empresa permanece intacta. Apenas logs operacionais são removidos.</p>
      </td></tr>
    </table>
    <p style="color:#52525b;line-height:1.6;margin:0;font-size:13px">
      Se quiser exportar um backup dos seus leads antes da limpeza, acesse a página de Leads e clique em "Exportar CSV".
    </p>
  `

  return {
    subject: `DizPara — limpeza automática de dados em 3 dias (${dateFormatted})`,
    html: wrap({
      preheader: `Seus dados históricos serão limpos em ${dateFormatted}. Seus leads não são afetados.`,
      heading: `Limpeza de dados em 3 dias`,
      bodyHtml: body,
      ctaLabel: 'Exportar leads como CSV',
      ctaUrl: `${APP_URL}/leads`,
      accent: 'blue',
    }),
  }
}

// ─── 5b. COMPRA DE QUALIFICAÇÕES IA ────────────────────────────────
export function aiTopupPurchaseTemplate(opts: {
  userName: string
  qualificationsAdded: number
  amountPaidBrl: string
  extraTotal: number
}): { subject: string; html: string } {
  const qualLabel = opts.qualificationsAdded.toLocaleString('pt-BR')
  const totalLabel = opts.extraTotal.toLocaleString('pt-BR')

  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>! Seu pacote extra de qualificações por IA foi adicionado à sua conta. Já está disponível para uso.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f5f3ff;border:1px solid #c4b5fd;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0 0 4px;color:#6d28d9;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Pacote adicionado</p>
        <p style="margin:0;color:#4c1d95;font-size:22px;font-weight:800">+ ${qualLabel} qualificações IA</p>
        <p style="margin:8px 0 0;color:#5b21b6;font-size:13px">Pago: ${escapeHtml(opts.amountPaidBrl)} (cobrança única)</p>
        <p style="margin:6px 0 0;color:#7c3aed;font-size:12px">Saldo total de extras: ${totalLabel} qualificações · nunca expiram</p>
      </td></tr>
    </table>
    <p style="color:#52525b;line-height:1.6;margin:0;font-size:13px">
      As qualificações extras são consumidas automaticamente quando sua cota semanal do plano se esgota. O saldo <strong>não expira</strong> e acumula entre semanas. Se precisar de mais, compre um novo pacote em <a href="${APP_URL}/billing?section=ai-quota" style="color:#008BFE">Planos & Faturamento</a>.
    </p>
  `

  return {
    subject: `+ ${qualLabel} qualificações IA adicionadas à sua conta DizPara`,
    html: wrap({
      preheader: `Pacote de ${qualLabel} qualificações IA ativado. Saldo nunca expira.`,
      heading: `Pacote extra de IA ativado 🤖`,
      bodyHtml: body,
      ctaLabel: 'Ver qualificações no Pipeline',
      ctaUrl: `${APP_URL}/pipeline`,
      accent: 'violet',
    }),
  }
}

export function whatsappCampaignTopupPurchaseTemplate(opts: {
  userName: string
  campaignsAdded: number
  amountPaidBrl: string
  extraTotal: number
}): { subject: string; html: string } {
  const countLabel = opts.campaignsAdded.toLocaleString('pt-BR')
  const totalLabel = opts.extraTotal.toLocaleString('pt-BR')

  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>! Seu pacote extra de disparos de campanha WhatsApp foi adicionado à sua conta. Já está disponível para uso.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f0fdf4;border:1px solid #86efac;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0 0 4px;color:#15803d;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Pacote adicionado</p>
        <p style="margin:0;color:#14532d;font-size:22px;font-weight:800">+ ${countLabel} disparos de campanha</p>
        <p style="margin:8px 0 0;color:#166534;font-size:13px">Pago: ${escapeHtml(opts.amountPaidBrl)} (cobrança única)</p>
        <p style="margin:6px 0 0;color:#16a34a;font-size:12px">Saldo total de extras: ${totalLabel} disparos · nunca expiram</p>
      </td></tr>
    </table>
    <p style="color:#52525b;line-height:1.6;margin:0;font-size:13px">
      Os disparos extras são consumidos automaticamente quando sua cota mensal do plano se esgota. O saldo <strong>não expira</strong> e acumula entre ciclos. Se precisar de mais, compre um novo pacote em <a href="${APP_URL}/billing" style="color:#008BFE">Planos & Faturamento</a>.
    </p>
  `

  return {
    subject: `+ ${countLabel} disparos de campanha WhatsApp adicionados à sua conta DizPara`,
    html: wrap({
      preheader: `Pacote de ${countLabel} disparos de campanha WhatsApp ativado. Saldo nunca expira.`,
      heading: `Pacote extra de disparos ativado 📣`,
      bodyHtml: body,
      ctaLabel: 'Ver campanhas',
      ctaUrl: `${APP_URL}/campaigns`,
      accent: 'lime',
    }),
  }
}

// ─── 5c. COTA SEMANAL DE IA ESGOTADA ───────────────────────────────
export function aiQuotaExhaustedTemplate(opts: {
  userName: string
  weeklyLimit: number
  plan: string
}): { subject: string; html: string } {
  const limitLabel = opts.weeklyLimit.toLocaleString('pt-BR')
  const planLabel  = escapeHtml(opts.plan === 'inicial' ? 'Starter' : opts.plan.charAt(0).toUpperCase() + opts.plan.slice(1))

  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>! Sua cota semanal de qualificações por IA chegou ao limite e novos leads não estão sendo qualificados automaticamente.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#fef3c7;border:1px solid #fde68a;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0 0 4px;color:#92400e;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Cota esgotada</p>
        <p style="margin:0;color:#78350f;font-size:18px;font-weight:800">${limitLabel}/${limitLabel} qualificações usadas</p>
        <p style="margin:8px 0 0;color:#92400e;font-size:13px">Plano ${planLabel} · Reseta toda segunda-feira</p>
      </td></tr>
    </table>
    <p style="color:#52525b;line-height:1.6;margin:0 0 16px;font-size:14px">
      Os leads continuarão chegando normalmente — apenas a qualificação automática por IA está pausada até a próxima segunda-feira.
    </p>
    <p style="color:#52525b;line-height:1.6;margin:0;font-size:14px">
      Se precisar qualificar agora, compre um pacote de qualificações extras que <strong>nunca expiram</strong> e são consumidas automaticamente quando o limite do plano se esgota.
    </p>
  `

  return {
    subject: `🚫 Cota de IA esgotada — qualificação automática pausada`,
    html: wrap({
      preheader: `Você usou ${limitLabel} qualificações esta semana. Compre extras ou aguarde segunda-feira.`,
      heading: `Cota semanal de IA esgotada`,
      bodyHtml: body,
      ctaLabel: 'Comprar qualificações extras',
      ctaUrl: `${APP_URL}/billing?section=ai-quota`,
      accent: 'amber',
    }),
  }
}

// ─── 5d. COTA MENSAL DE CAMPANHAS DE WHATSAPP ESGOTADA ─────────────
export function whatsappCampaignQuotaExhaustedTemplate(opts: {
  userName: string
  monthlyLimit: number
  plan: string
}): { subject: string; html: string } {
  const limitLabel = opts.monthlyLimit.toLocaleString('pt-BR')
  const planLabel  = escapeHtml(opts.plan === 'inicial' ? 'Starter' : opts.plan.charAt(0).toUpperCase() + opts.plan.slice(1))

  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>! Sua cota mensal de campanhas de WhatsApp chegou ao limite e a última campanha não foi disparada.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#fef3c7;border:1px solid #fde68a;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0 0 4px;color:#92400e;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Cota esgotada</p>
        <p style="margin:0;color:#78350f;font-size:18px;font-weight:800">${limitLabel}/${limitLabel} campanhas de WhatsApp usadas</p>
        <p style="margin:8px 0 0;color:#92400e;font-size:13px">Plano ${planLabel} · Reseta no próximo ciclo</p>
      </td></tr>
    </table>
    <p style="color:#52525b;line-height:1.6;margin:0 0 16px;font-size:14px">
      Campanhas de e-mail continuam funcionando normalmente — o limite é apenas para disparos de WhatsApp.
    </p>
    <p style="color:#52525b;line-height:1.6;margin:0;font-size:14px">
      Para disparar mais campanhas de WhatsApp este ciclo, faça upgrade de plano em Planos & Faturamento.
    </p>
  `

  return {
    subject: `🚫 Limite de campanhas de WhatsApp esgotado`,
    html: wrap({
      preheader: `Você usou ${limitLabel} campanhas de WhatsApp neste ciclo. Faça upgrade para disparar mais.`,
      heading: `Cota mensal de campanhas de WhatsApp esgotada`,
      bodyHtml: body,
      ctaLabel: 'Ver planos',
      ctaUrl: `${APP_URL}/billing`,
      accent: 'amber',
    }),
  }
}

// ─── 6b. BASE DE LEADS NO LIMITE (capacidade — eixo distinto da cota de
// captura acima: nunca reseta, só libera apagando leads ou fazendo upgrade) ──
export function leadStorageExhaustedTemplate(opts: {
  userName: string
  leadsStored: number
  storageCap: number
  plan: string
}): { subject: string; html: string } {
  const storedLabel = opts.leadsStored.toLocaleString('pt-BR')
  const capLabel = opts.storageCap.toLocaleString('pt-BR')
  const planLabel = escapeHtml(PLAN_LABELS[opts.plan] ?? opts.plan)

  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>! Sua <strong>base de leads</strong> atingiu o limite do plano — novas capturas (importação, CSV, Google Sheets, formulário público, Radar, Google Maps) ficam pausadas até você liberar espaço.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#fef3c7;border:1px solid #fde68a;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0 0 4px;color:#92400e;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Base de leads no limite</p>
        <p style="margin:0;color:#78350f;font-size:18px;font-weight:800">${storedLabel}/${capLabel} leads guardados</p>
        <p style="margin:8px 0 0;color:#92400e;font-size:13px">Plano ${planLabel} · Este limite nunca reseta — é diferente da cota mensal de captura</p>
      </td></tr>
    </table>
    <p style="color:#52525b;line-height:1.6;margin:0 0 16px;font-size:14px">
      Nenhum lead foi apagado e nada dos seus dados está em risco — você continua podendo ver, editar, exportar e usar em campanha todos os leads já capturados. Só a <strong>criação de leads novos</strong> fica pausada.
    </p>
    <p style="color:#52525b;line-height:1.6;margin:0;font-size:14px">
      Pra voltar a capturar, libere espaço apagando leads que não usa mais (arquivados do Radar, descartados, sem contato) em Leads → Liberar espaço, ou faça upgrade de plano pra aumentar a capacidade da base.
    </p>
  `

  return {
    subject: `🚫 Base de leads no limite — capturas pausadas`,
    html: wrap({
      preheader: `Sua base tem ${storedLabel} de ${capLabel} leads guardados. Libere espaço ou faça upgrade para voltar a capturar.`,
      heading: `Base de leads no limite`,
      bodyHtml: body,
      ctaLabel: 'Liberar espaço agora',
      ctaUrl: `${APP_URL}/leads`,
      accent: 'amber',
    }),
  }
}

// Fase 21.1: weeklyReportTemplate, radarDigestTemplate e teamInviteTemplate
// unificam as 3 identidades visuais paralelas que existiam (weekly-report e
// send-radar-digest com um HTML inline compartilhado entre si mas diferente
// do resto, e invite-member com um terceiro, mais simples, sem gradiente) —
// todas passam a usar o mesmo wrap() dos outros 16 templates transacionais.

export interface WeeklyReportHotLead {
  name: string
  lead_score: number | null
  category: string | null
  city: string | null
}

export function weeklyReportTemplate(opts: {
  userName: string
  orgName: string
  newLeads: number
  hotLeads: number
  topLeads: WeeklyReportHotLead[]
  unsubscribeUrl: string
}): { subject: string; html: string } {
  const { userName, orgName, newLeads, hotLeads, topLeads, unsubscribeUrl } = opts

  const topLeadsRows = topLeads.map(l => {
    const details = [l.category, l.city].filter(Boolean).join(' · ')
    return `
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #f4f4f5;font-size:14px;color:#3f3f46">
          ${escapeHtml(l.name)}
          ${details ? `<br><span style="color:#a1a1aa;font-size:12px">${escapeHtml(details)}</span>` : ''}
        </td>
        <td style="padding:10px 0;border-bottom:1px solid #f4f4f5;text-align:right;font-weight:700;color:#008BFE;font-size:15px">
          ${l.lead_score ?? 0} pts
        </td>
      </tr>`
  }).join('')

  const topLeadsSection = topLeads.length > 0 ? `
    <h3 style="font-size:14px;color:#3f3f46;margin:24px 0 12px;font-weight:700;text-transform:uppercase;letter-spacing:.5px">🏆 Top leads quentes</h3>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:24px">${topLeadsRows}</table>` : ''

  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 24px;font-size:15px">
      Olá, <strong>${escapeHtml(userName)}</strong>! Aqui está o resumo desta semana para <strong>${escapeHtml(orgName)}</strong>:
    </p>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:24px">
      <tr>
        <td width="50%" style="padding:0 8px 0 0;vertical-align:top">
          <div style="background:#f0f9ff;border-radius:12px;padding:22px;text-align:center">
            <p style="font-size:36px;font-weight:800;color:#008BFE;margin:0;line-height:1">${newLeads}</p>
            <p style="font-size:13px;color:#71717a;margin:8px 0 0">Leads capturados</p>
          </div>
        </td>
        <td width="50%" style="padding:0 0 0 8px;vertical-align:top">
          <div style="background:#fffbeb;border-radius:12px;padding:22px;text-align:center">
            <p style="font-size:36px;font-weight:800;color:#f59e0b;margin:0;line-height:1">${hotLeads}</p>
            <p style="font-size:13px;color:#71717a;margin:8px 0 0">Leads quentes 🔥</p>
          </div>
        </td>
      </tr>
    </table>
    ${topLeadsSection}
    <p style="color:#d4d4d8;font-size:11px;text-align:center;margin:24px 0 0">
      <a href="${unsubscribeUrl}" style="color:#a1a1aa;text-decoration:underline">Não quero mais receber este resumo semanal</a>
    </p>
  `

  return {
    subject: `📊 Resumo semanal — ${newLeads} lead${newLeads !== 1 ? 's' : ''} capturado${newLeads !== 1 ? 's' : ''}`,
    html: wrap({
      preheader: `${newLeads} leads capturados e ${hotLeads} quentes esta semana em ${orgName}.`,
      heading: 'Relatório semanal',
      bodyHtml: body,
      ctaLabel: 'Ver todos os leads',
      ctaUrl: `${APP_URL}/leads?sortBy=score&minScore=71`,
      accent: 'blue',
    }),
  }
}

export interface RadarMonitorDigest {
  query: string
  location: string
  found: number
  accepted: number
}

export function radarDigestTemplate(opts: {
  userName: string
  orgName: string
  totalFound: number
  totalAccepted: number
  monitorDigests: RadarMonitorDigest[]
  unsubscribeUrl: string
}): { subject: string; html: string } {
  const { userName, orgName, totalFound, totalAccepted, monitorDigests, unsubscribeUrl } = opts

  const rows = monitorDigests.map(m => `
    <tr>
      <td style="padding:10px 0;border-bottom:1px solid #f4f4f5;font-size:14px;color:#3f3f46">
        ${escapeHtml(m.query)}<br><span style="color:#a1a1aa;font-size:12px">${escapeHtml(m.location)}</span>
      </td>
      <td style="padding:10px 0;border-bottom:1px solid #f4f4f5;text-align:right;font-weight:700;color:#008BFE;font-size:15px">
        ${m.found} achado${m.found !== 1 ? 's' : ''}
        <br><span style="color:#a1a1aa;font-size:12px;font-weight:400">${m.accepted} aceito${m.accepted !== 1 ? 's' : ''}</span>
      </td>
    </tr>`).join('')

  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 24px;font-size:15px">
      Olá, <strong>${escapeHtml(userName)}</strong>! Esta semana o Radar encontrou isto para <strong>${escapeHtml(orgName)}</strong>:
    </p>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:24px">
      <tr>
        <td width="50%" style="padding:0 8px 0 0;vertical-align:top">
          <div style="background:#f0f9ff;border-radius:12px;padding:22px;text-align:center">
            <p style="font-size:36px;font-weight:800;color:#008BFE;margin:0;line-height:1">${totalFound}</p>
            <p style="font-size:13px;color:#71717a;margin:8px 0 0">Oportunidades encontradas</p>
          </div>
        </td>
        <td width="50%" style="padding:0 0 0 8px;vertical-align:top">
          <div style="background:#f0fdf4;border-radius:12px;padding:22px;text-align:center">
            <p style="font-size:36px;font-weight:800;color:#16a34a;margin:0;line-height:1">${totalAccepted}</p>
            <p style="font-size:13px;color:#71717a;margin:8px 0 0">Já aceitas ✅</p>
          </div>
        </td>
      </tr>
    </table>
    <h3 style="font-size:14px;color:#3f3f46;margin:24px 0 12px;font-weight:700;text-transform:uppercase;letter-spacing:.5px">Por monitor</h3>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:24px">${rows}</table>
    <p style="color:#d4d4d8;font-size:11px;text-align:center;margin:24px 0 0">
      <a href="${unsubscribeUrl}" style="color:#a1a1aa;text-decoration:underline">Não quero mais receber este resumo do Radar</a>
    </p>
  `

  return {
    subject: `🎯 Radar: ${totalFound} oportunidade${totalFound !== 1 ? 's' : ''} esta semana`,
    html: wrap({
      preheader: `${totalFound} oportunidades encontradas pelo Radar esta semana em ${orgName}.`,
      heading: 'Resumo semanal do Radar',
      bodyHtml: body,
      ctaLabel: 'Ver Caixa de Oportunidades',
      ctaUrl: `${APP_URL}/radar`,
      accent: 'blue',
    }),
  }
}

export function teamInviteTemplate(opts: {
  orgName: string
  inviteUrl: string
  role: string
}): { subject: string; html: string } {
  const roleLabel = opts.role === 'admin' ? 'Administrador' : 'Membro'
  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Você recebeu um convite para ingressar na organização <strong>${escapeHtml(opts.orgName)}</strong>
      como <strong>${roleLabel}</strong> no DizPara.
    </p>
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Clique no botão abaixo para aceitar o convite e criar sua senha de acesso. O link é válido por 48 horas.
    </p>
    <p style="color:#a1a1aa;font-size:12px;margin:0 0 4px">Ou copie e cole este link no navegador:</p>
    <p style="word-break:break-all;color:#008BFE;font-size:12px;margin:0 0 20px">${opts.inviteUrl}</p>
    <p style="color:#a1a1aa;font-size:12px;margin:0">Se você não esperava este convite, ignore este e-mail com segurança.</p>
  `
  return {
    subject: `Convite para a equipe ${opts.orgName} no DizPara`,
    html: wrap({
      preheader: `Você foi convidado para ${opts.orgName} no DizPara como ${roleLabel}.`,
      heading: 'Você foi convidado para a equipe',
      bodyHtml: body,
      ctaLabel: 'Aceitar convite',
      ctaUrl: opts.inviteUrl,
      accent: 'blue',
    }),
  }
}

// ─── 6. ALERTA DE INADIMPLÊNCIA (1 dia pra suspensão) ──────────────
export function gracePeriodWarningTemplate(opts: {
  userName: string
  plan: string
  graceEndDate: string
}): { subject: string; html: string } {
  const planLabel = PLAN_LABELS[opts.plan] ?? opts.plan
  const endDate = formatBrazilianDate(opts.graceEndDate)

  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>. Tentamos cobrar sua assinatura DizPara mas o pagamento não foi aprovado pelo banco. Seu acesso vai ser <strong style="color:#b45309">suspenso amanhã (${endDate})</strong> se não regularizarmos.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#fffbeb;border:1px solid #fde68a;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0 0 4px;color:#92400e;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">⚠ Acao urgente</p>
        <p style="margin:0;color:#78350f;font-size:15px;font-weight:700;line-height:1.4">
          Atualize seu cartão pra manter o plano ${planLabel} ativo
        </p>
        <p style="margin:8px 0 0;color:#92400e;font-size:13px;line-height:1.5">
          Se a cobrança não for aprovada em <strong>24 horas</strong>, sua conta será suspensa automaticamente. Campanhas em execução serão pausadas e ninguém da sua equipe conseguirá entrar.
        </p>
      </td></tr>
    </table>
    <p style="color:#52525b;line-height:1.6;margin:0 0 8px;font-size:14px">
      <strong>Possíveis motivos da recusa:</strong>
    </p>
    <ul style="color:#52525b;line-height:1.7;margin:0 0 20px;padding-left:20px;font-size:14px">
      <li>Cartão vencido ou com limite indisponível</li>
      <li>Banco bloqueou a cobrança recorrente</li>
      <li>Endereço de cobrança desatualizado</li>
    </ul>
    <p style="color:#71717a;line-height:1.6;margin:0;font-size:13px">
      Clique no botão pra atualizar o método de pagamento no portal seguro do Stripe. Leva menos de 1 minuto.
    </p>
  `

  return {
    subject: `⚠ Sua conta DizPara será suspensa amanhã — atualize o pagamento`,
    html: wrap({
      preheader: `Pagamento recusado. Você tem 24h pra atualizar o cartão antes da suspensão.`,
      heading: `Pagamento pendente — ação necessária`,
      bodyHtml: body,
      ctaLabel: 'Atualizar pagamento agora',
      ctaUrl: `${APP_URL}/billing`,
      accent: 'amber',
    }),
  }
}

// ─── 7. LEMBRETE DE RENOVAÇÃO (em N dias / amanhã / hoje) ──────────
// Enviado pelo cron trigger_renewal_reminders (migration 588) 7 dias e 1 dia
// antes da cobrança. daysUntil vem em DIAS DE CALENDÁRIO (fuso de Brasília):
// 2–7 → "em N dias", 1 → "amanhã", 0 → "hoje".
//
// priceLabel (ex.: "R$ 147,00/mês") vem do preço REAL gravado em
// subscriptions.price_amount_cents. Ausente = o e-mail NÃO mostra valor: nunca
// cai em PLAN_PRICES, que é o preço de VENDA atual (R$187) e erraria pra quem
// assinou num price legado (R$147).
export function renewalReminderTemplate(opts: {
  userName: string
  plan: string
  currentPeriodEnd: string
  daysUntil: number
  priceLabel?: string
}): { subject: string; html: string } {
  const planLabel = PLAN_LABELS[opts.plan] ?? opts.plan
  const renewalDate = formatBrazilianDate(opts.currentPeriodEnd)
  const when = opts.daysUntil <= 0
    ? 'hoje'
    : opts.daysUntil === 1
      ? 'amanhã'
      : `em ${opts.daysUntil} dias`
  const isUrgent = opts.daysUntil <= 1
  const planLine = opts.priceLabel
    ? `Plano ${planLabel} · ${escapeHtml(opts.priceLabel)}`
    : `Plano ${planLabel}`

  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>! Passando para avisar que sua assinatura DizPara será <strong>renovada automaticamente ${when}</strong>, na forma de pagamento cadastrada.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f4f4f5;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0 0 4px;color:#71717a;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Próxima cobrança</p>
        <p style="margin:0;color:#0A0A93;font-size:20px;font-weight:800">${renewalDate}</p>
        <p style="margin:8px 0 0;color:#52525b;font-size:13px">${planLine}</p>
      </td></tr>
    </table>
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 8px;font-size:14px">
      <strong>Está tudo certo?</strong> Então não precisa fazer nada — a renovação acontece sozinha e seu acesso continua sem interrupção.
    </p>
    <p style="color:#3f3f46;line-height:1.6;margin:16px 0 8px;font-size:14px">
      <strong>Não quer renovar?</strong> Cancele antes da cobrança de ${renewalDate} para não ser cobrado:
    </p>
    <ul style="color:#52525b;line-height:1.7;margin:0 0 20px;padding-left:20px;font-size:14px">
      <li>Em <strong>Planos &amp; Faturamento</strong>, abra o <strong>Portal de cobrança</strong> e cancele a assinatura: o cancelamento vale ao fim do período, você mantém o acesso até ${renewalDate} e nenhuma nova cobrança é feita.</li>
      <li>O botão <strong>Cancelar plano</strong>, na própria tela, encerra o acesso ao plano pago de imediato ou agenda o encerramento para o fim do período, com reembolso proporcional quando aplicável — conforme os Termos de Uso.</li>
    </ul>
    <p style="color:#71717a;line-height:1.6;margin:0;font-size:13px">
      Precisa trocar o cartão? Também dá para fazer pelo Portal de cobrança.
    </p>
  `

  return {
    subject: `Sua assinatura DizPara renova ${when} (${renewalDate})`,
    html: wrap({
      preheader: `Renovação automática ${when}. Veja como cancelar antes da cobrança, se preferir.`,
      heading: `Sua assinatura renova ${when}`,
      bodyHtml: body,
      ctaLabel: 'Gerenciar assinatura',
      ctaUrl: `${APP_URL}/billing`,
      accent: isUrgent ? 'amber' : 'blue',
    }),
  }
}

// ─── 8. PAGAMENTO RECUSADO (na hora da falha) ──────────────────────
// Regra do dono (2026-10-04): UM e-mail por tentativa de cobrança, personalizado (1ª, 2ª,
// última), com a data da próxima tentativa; a última avisa o bloqueio, que acontece no fim da
// carência. O e-mail de bloqueio em si é o paymentBlockedTemplate. Sem os campos novos
// (attemptNumber/nextAttemptDate/isLastAttempt) o texto é o da 1ª falha, como sempre foi.
// O aviso "suspensão amanhã" (migration 032) foi aposentado: a última tentativa já traz a data.
function formatBrazilianDateTime(iso: string): string {
  try {
    const d = new Date(iso)
    const date = d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: 'long', year: 'numeric' })
    const time = d.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })
    return `${date} às ${time}`
  } catch { return iso }
}

export function paymentFailedTemplate(opts: {
  userName: string
  plan: string
  graceEndDate: string
  /** Nº da tentativa de cobrança desta fatura (1, 2, 3...). Ausente = 1. */
  attemptNumber?: number
  /** Próxima tentativa agendada pelo Stripe (ISO), se houver. */
  nextAttemptDate?: string | null
  /** O Stripe não tem mais nenhuma tentativa agendada: o próximo passo é o bloqueio. */
  isLastAttempt?: boolean
}): { subject: string; html: string } {
  const planLabel = PLAN_LABELS[opts.plan] ?? opts.plan
  const attempt = opts.attemptNumber && opts.attemptNumber > 1 ? opts.attemptNumber : 1
  const isLast = opts.isLastAttempt === true
  const graceEnd = formatBrazilianDate(opts.graceEndDate)
  const graceEndWithTime = formatBrazilianDateTime(opts.graceEndDate)
  const nextAttempt = opts.nextAttemptDate && !isLast ? formatBrazilianDate(opts.nextAttemptDate) : null
  const name = escapeHtml(opts.userName)

  // isLast já na 1ª falha = o Stripe não tem retentativas configuradas: foi a única tentativa, então
  // o texto não pode dizer "a última também falhou" (parece que houve outras antes).
  const intro = isLast && attempt === 1
    ? `Olá <strong>${name}</strong>. Tentamos cobrar a renovação da sua assinatura DizPara (plano <strong>${planLabel}</strong>), mas o pagamento <strong>não foi aprovado</strong> pelo banco e <strong>não há novas tentativas automáticas</strong> agendadas.`
    : isLast
    ? `Olá <strong>${name}</strong>. A <strong>última tentativa</strong> de cobrar a renovação da sua assinatura DizPara (plano <strong>${planLabel}</strong>) também <strong>não foi aprovada</strong> pelo banco.`
    : attempt > 1
      ? `Olá <strong>${name}</strong>. A <strong>${attempt}ª tentativa</strong> de cobrar a renovação da sua assinatura DizPara (plano <strong>${planLabel}</strong>) também <strong>não foi aprovada</strong> pelo banco.`
      : `Olá <strong>${name}</strong>. Tentamos cobrar a renovação da sua assinatura DizPara (plano <strong>${planLabel}</strong>), mas o pagamento <strong>não foi aprovado</strong> pelo banco.`

  const actionTitle = isLast
    ? `Sua conta será bloqueada em ${graceEndWithTime}`
    : `Atualize seu método de pagamento até ${graceEnd}`
  const actionText = isLast
    ? 'Se o pagamento não for regularizado até lá, o acesso à conta será bloqueado até o pagamento ser confirmado.'
    : 'Seu acesso continua normal até essa data. Se o pagamento não for regularizado, o acesso à conta será bloqueado.'
  const nextAttemptHtml = nextAttempt
    ? `<p style="color:#52525b;line-height:1.6;margin:0 0 16px;font-size:14px">Vamos tentar cobrar de novo em <strong>${nextAttempt}</strong>, automaticamente. Para não depender dessa data, atualize o cartão antes.</p>`
    : ''

  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      ${intro}
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:${isLast ? '#fef2f2' : '#fffbeb'};border:1px solid ${isLast ? '#fecaca' : '#fde68a'};border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0 0 4px;color:${isLast ? '#991b1b' : '#92400e'};font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Ação necessária</p>
        <p style="margin:0;color:${isLast ? '#7f1d1d' : '#78350f'};font-size:15px;font-weight:700;line-height:1.4">
          ${actionTitle}
        </p>
        <p style="margin:8px 0 0;color:${isLast ? '#991b1b' : '#92400e'};font-size:13px;line-height:1.5">
          ${actionText}
        </p>
      </td></tr>
    </table>
    ${nextAttemptHtml}
    <p style="color:#52525b;line-height:1.6;margin:0 0 16px;font-size:14px">
      Enquanto o pagamento não é confirmado, os limites de leads e de campanhas de WhatsApp <strong>não são renovados</strong>: continuam como estão. Quando o pagamento for aprovado, eles são renovados.
    </p>
    <p style="color:#52525b;line-height:1.6;margin:0 0 8px;font-size:14px">
      <strong>Possíveis motivos da recusa:</strong>
    </p>
    <ul style="color:#52525b;line-height:1.7;margin:0 0 20px;padding-left:20px;font-size:14px">
      <li>Cartão vencido ou com limite indisponível</li>
      <li>Banco bloqueou a cobrança recorrente</li>
      <li>Dados de cobrança desatualizados</li>
    </ul>
    <p style="color:#71717a;line-height:1.6;margin:0;font-size:13px">
      Em <strong>Planos &amp; Faturamento</strong>, o Portal de cobrança permite trocar o cartão em menos de 1 minuto.
    </p>
  `

  const subject = isLast && attempt === 1
    ? `Não conseguimos cobrar sua assinatura DizPara — sua conta será bloqueada em ${graceEnd}`
    : isLast
    ? `Última tentativa de cobrança falhou — sua conta será bloqueada em ${graceEnd}`
    : attempt > 1
      ? `A ${attempt}ª tentativa de cobrança não funcionou — atualize o pagamento`
      : `Não conseguimos cobrar sua assinatura DizPara — atualize o pagamento`
  const heading = isLast && attempt > 1
    ? 'Última tentativa não aprovada'
    : attempt > 1 ? `Pagamento não aprovado (tentativa ${attempt})` : 'Pagamento não aprovado'
  const preheader = isLast && attempt === 1
    ? `O pagamento não foi aprovado e não há novas tentativas. Regularize até ${graceEndWithTime} para evitar o bloqueio da conta.`
    : isLast
    ? `A última tentativa falhou. Regularize o pagamento até ${graceEndWithTime} para evitar o bloqueio da conta.`
    : `O pagamento da renovação não foi aprovado. Atualize o cartão até ${graceEnd} para manter o acesso.`

  return {
    subject,
    html: wrap({
      preheader,
      heading,
      bodyHtml: body,
      ctaLabel: 'Atualizar pagamento',
      ctaUrl: `${APP_URL}/billing`,
      accent: isLast ? 'red' : 'amber',
    }),
  }
}

// ─── 8b. CONTA BLOQUEADA POR FALTA DE PAGAMENTO (4º e-mail) ─────────
// Enviado UMA vez, quando a carência termina e o pagamento não foi regularizado
// (trigger_payment_blocked_notices, migration 591). Só promete o que o sistema cumpre:
// bloqueio até o pagamento, dados preservados e liberação automática ao confirmar.
export function paymentBlockedTemplate(opts: {
  userName: string
  plan: string
}): { subject: string; html: string } {
  const planLabel = PLAN_LABELS[opts.plan] ?? opts.plan
  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>. Não conseguimos cobrar a renovação da sua assinatura DizPara (plano <strong>${planLabel}</strong>) e o prazo para regularizar terminou. Por isso o acesso à sua conta está <strong>bloqueado até o pagamento</strong>.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#fef2f2;border:1px solid #fecaca;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0 0 4px;color:#991b1b;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Como voltar a usar</p>
        <p style="margin:0;color:#7f1d1d;font-size:15px;font-weight:700;line-height:1.4">
          Atualize o método de pagamento em Planos &amp; Faturamento
        </p>
        <p style="margin:8px 0 0;color:#991b1b;font-size:13px;line-height:1.5">
          Assim que o pagamento for confirmado, o acesso é liberado automaticamente e o seu ciclo é renovado.
        </p>
      </td></tr>
    </table>
    <p style="color:#52525b;line-height:1.6;margin:0 0 12px;font-size:14px">
      Seus dados estão <strong>preservados</strong>: nada foi apagado.
    </p>
    <p style="color:#52525b;line-height:1.6;margin:0 0 12px;font-size:14px">
      Enquanto o pagamento não for confirmado, as integrações pela <strong>API</strong> deixam de funcionar e os
      <strong>formulários públicos</strong> ficam indisponíveis (quem preencher verá uma mensagem de indisponibilidade).
    </p>
    <p style="color:#52525b;line-height:1.6;margin:0 0 12px;font-size:14px">
      Você pode <strong>exportar ou apagar</strong> os seus dados a qualquer momento, mesmo com a conta bloqueada, em
      <a href="${APP_URL}/conta" style="color:#008BFE">${APP_URL}/conta</a>.
    </p>
    <p style="color:#71717a;line-height:1.6;margin:0;font-size:13px">
      Se você já regularizou o pagamento, pode ignorar este e-mail.
    </p>
  `

  return {
    subject: `Sua conta DizPara foi bloqueada até a regularização do pagamento`,
    html: wrap({
      preheader: `O prazo para regularizar o pagamento terminou e o acesso está bloqueado até a confirmação do pagamento.`,
      heading: `Conta bloqueada`,
      bodyHtml: body,
      ctaLabel: 'Regularizar pagamento',
      ctaUrl: `${APP_URL}/billing`,
      accent: 'red',
    }),
  }
}

// ─── 9. AÇÃO NECESSÁRIA NO PAGAMENTO (3D Secure) ───────────────────
// actionUrl = hosted_invoice_url do Stripe (página onde o banco autentica a
// cobrança). Só vira botão se for https E de um host *.stripe.com; qualquer outra
// coisa cai em /billing. Usa url.href (já percentual-codificado) — o wrap() injeta
// o href sem escapar, e uma URL com aspas fecharia o atributo.
function safeStripeUrl(raw?: string): string | null {
  if (!raw) return null
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:') return null
    if (u.hostname !== 'stripe.com' && !u.hostname.endsWith('.stripe.com')) return null
    return u.href
  } catch {
    return null
  }
}

export function paymentActionRequiredTemplate(opts: {
  userName: string
  plan: string
  actionUrl?: string
}): { subject: string; html: string } {
  const planLabel = PLAN_LABELS[opts.plan] ?? opts.plan
  const safeUrl = safeStripeUrl(opts.actionUrl)
  const hasSafeUrl = safeUrl !== null

  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>. Para concluir a renovação da sua assinatura DizPara (plano <strong>${planLabel}</strong>), o seu banco pede uma <strong>confirmação adicional</strong> do pagamento.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#fffbeb;border:1px solid #fde68a;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0 0 4px;color:#92400e;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Ação necessária</p>
        <p style="margin:0;color:#78350f;font-size:15px;font-weight:700;line-height:1.4">
          Autorize a cobrança para manter o plano ativo
        </p>
        <p style="margin:8px 0 0;color:#92400e;font-size:13px;line-height:1.5">
          Isso é uma exigência de segurança do banco (autenticação 3D Secure). Leva menos de 1 minuto.
        </p>
      </td></tr>
    </table>
    <p style="color:#71717a;line-height:1.6;margin:0;font-size:13px">
      Clique no botão abaixo para abrir a página segura de pagamento do Stripe e confirmar com o seu banco.
    </p>
  `

  return {
    subject: `Confirme o pagamento da sua assinatura DizPara`,
    html: wrap({
      preheader: `Seu banco pede uma confirmação para concluir a renovação do plano ${planLabel}.`,
      heading: `Confirme o pagamento com seu banco`,
      bodyHtml: body,
      ctaLabel: hasSafeUrl ? 'Confirmar pagamento' : 'Abrir faturamento',
      ctaUrl: safeUrl ?? `${APP_URL}/billing`,
      accent: 'amber',
    }),
  }
}

// ─── 10. CANCELAMENTO AGENDADO (fim do período) ────────────────────
// Disparado quando cancel_at_period_end passa de false para true (cancelamento
// pelo app de quem já usou o reembolso, ou pelo Portal do Stripe). O e-mail de
// cancelamento definitivo (cancellationTemplate) continua saindo quando a
// assinatura de fato encerra.
export function cancellationScheduledTemplate(opts: {
  userName: string
  plan: string
  accessUntil: string
}): { subject: string; html: string } {
  const planLabel = PLAN_LABELS[opts.plan] ?? opts.plan
  const until = formatBrazilianDate(opts.accessUntil)

  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>. Recebemos o pedido de cancelamento da sua assinatura do plano <strong>${planLabel}</strong>.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#fffbeb;border:1px solid #fde68a;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0 0 4px;color:#92400e;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Cancelamento agendado</p>
        <p style="margin:0;color:#78350f;font-size:18px;font-weight:800">Acesso completo até ${until}</p>
        <p style="margin:8px 0 0;color:#92400e;font-size:13px;line-height:1.5">
          Nenhuma nova cobrança será feita. Depois dessa data a assinatura encerra e a conta passa ao plano Básico — seus leads e dados ficam preservados.
        </p>
      </td></tr>
    </table>
    <p style="color:#3f3f46;line-height:1.6;margin:0;font-size:14px">
      Mudou de ideia? Reative a assinatura antes de ${until} em <strong>Planos &amp; Faturamento</strong> e a renovação segue normalmente, sem perder nada.
    </p>
  `

  return {
    subject: `Cancelamento agendado — acesso até ${until}`,
    html: wrap({
      preheader: `Sua assinatura ${planLabel} termina em ${until}. Nenhuma nova cobrança será feita.`,
      heading: `Cancelamento agendado`,
      bodyHtml: body,
      ctaLabel: 'Reativar assinatura',
      ctaUrl: `${APP_URL}/billing`,
      accent: 'amber',
    }),
  }
}

// ─── 11. REEMBOLSO PROCESSADO ──────────────────────────────────────
// Reembolso feito direto no painel do Stripe (o do app já é informado no
// e-mail de cancelamento). amountBrl em reais.
export function refundProcessedTemplate(opts: {
  userName: string
  amountBrl: number
  partial: boolean
}): { subject: string; html: string } {
  const amount = opts.amountBrl.toLocaleString('pt-BR', { minimumFractionDigits: 2 })
  const kind = opts.partial ? 'parcial' : 'total'

  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>. Processamos um reembolso ${kind} referente à sua assinatura DizPara.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0;color:#166534;font-size:16px;font-weight:800">Reembolso ${kind}: R$ ${amount}</p>
        <p style="margin:4px 0 0;color:#15803d;font-size:12px">O valor volta para o seu cartão em 5 a 10 dias úteis, conforme o banco.</p>
      </td></tr>
    </table>
    <p style="color:#71717a;line-height:1.6;margin:0;font-size:13px">
      Ficou com alguma dúvida sobre este reembolso? É só responder este e-mail.
    </p>
  `

  return {
    subject: `Reembolso ${kind} processado — DizPara`,
    html: wrap({
      preheader: `Reembolso ${kind} de R$ ${amount} processado. O valor volta ao cartão em 5 a 10 dias úteis.`,
      heading: `Reembolso processado`,
      bodyHtml: body,
      ctaLabel: 'Ver minha assinatura',
      ctaUrl: `${APP_URL}/billing`,
      accent: 'lime',
    }),
  }
}

// ── Aviso de mudança dos Termos/Política (seção 10 da Política) ───────────────────────────────────────────────────────────────
// Mudança RELEVANTE: e-mail ao menos 30 dias antes da vigência; o modal de aceite só bloqueia a partir dela.
// TEXTO PENDENTE DE APROVAÇÃO DE ADVOGADO HUMANO — o envio real fica travado em send-terms-notice até TERMS_NOTICE_TEXT_APPROVED=yes.
export function termsUpdateNoticeTemplate(opts: {
  userName: string
  effectiveAt: string
  changes: readonly string[]
  isTest?: boolean
}): { subject: string; html: string } {
  const effective = formatBrazilianDate(opts.effectiveAt)
  const [y, m, d] = brtDateKey(new Date(opts.effectiveAt)).split('-')
  const effectiveShort = `${d}/${m}/${y}`
  const items = opts.changes.map(c => `<li style="margin:0 0 8px">${escapeHtml(c)}</li>`).join('')
  const p = 'color:#3f3f46;line-height:1.6;margin:0 0 16px;font-size:15px'
  const body = `
    <p style="${p}">Olá <strong>${escapeHtml(opts.userName)}</strong>. Atualizamos os Termos de Uso e a Política de Privacidade do DizPara. Os novos textos passam a valer em <strong>${escapeHtml(effective)}</strong>.</p>
    <p style="${p};margin-bottom:8px"><strong>O que mudou</strong></p>
    <ul style="color:#3f3f46;line-height:1.6;margin:0 0 20px;padding-left:20px;font-size:14px">${items}</ul>
    <p style="${p}">Até essa data você continua usando o DizPara normalmente. A partir dela, pediremos o seu novo aceite no primeiro acesso à plataforma.</p>
    <p style="${p}">Se não concordar, você pode cancelar a assinatura e exportar ou excluir os seus dados antes da data de vigência (ou assim que tomar conhecimento da mudança), conforme a seção 10 da Política de Privacidade.</p>
    <p style="color:#71717a;line-height:1.6;margin:0;font-size:13px">Textos completos: <a href="https://dizpara.com/termos">dizpara.com/termos</a> e <a href="https://dizpara.com/privacidade">dizpara.com/privacidade</a>. Dúvidas: <a href="mailto:contato@vnone.com.br">contato@vnone.com.br</a>.</p>
  `
  return {
    subject: `${opts.isTest ? '[TESTE] ' : ''}Atualização dos Termos de Uso e da Política de Privacidade — valem a partir de ${effectiveShort}`,
    html: wrap({
      preheader: `Os novos textos valem a partir de ${effective}.`,
      heading: 'Atualizamos nossos Termos e a Política de Privacidade',
      bodyHtml: body,
      ctaLabel: 'Ler a Política de Privacidade',
      ctaUrl: 'https://dizpara.com/privacidade',
      accent: 'blue',
    }),
  }
}
