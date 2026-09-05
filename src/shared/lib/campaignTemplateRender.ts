// Monta o e-mail de campanha completo a partir de conteúdo estruturado
// (título/corpo/selo/botão) — a moldura visual (gradiente, cabeçalho
// "DizPara", cores, botão) é sempre a mesma, garantindo que o superadmin
// nunca quebre a marca por não saber HTML.
//
// DUPLICADA de propósito em supabase/functions/send-platform-campaign/index.ts
// (mesmo padrão já usado por appendUnsubscribeFooter neste projeto) — o
// frontend (Vite) e as Edge Functions (Deno) não compartilham um mecanismo
// de import comum sem criar um monorepo package, desproporcional pro
// tamanho desta função. Qualquer mudança aqui precisa ser espelhada lá.

export interface CampaignTemplateContent {
  title: string
  badgeText: string | null
  bodyText: string
  ctaLabel: string | null
  ctaUrl: string | null
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function applyBold(escaped: string): string {
  return escaped.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
}

function renderBodyBlock(block: string): string {
  const lines = block.split('\n').map(l => l.trim()).filter(l => l.length > 0)
  const isList = lines.length > 0 && lines.every(l => l.startsWith('- '))
  if (isList) {
    const items = lines.map(l => `<li>${applyBold(escapeHtml(l.slice(2)))}</li>`).join('')
    return `<ul style="margin:0 0 16px;padding-left:20px;font-size:15px;color:#444;line-height:1.9;">${items}</ul>`
  }
  const html = lines.map(l => applyBold(escapeHtml(l))).join('<br>')
  return `<p style="margin:0 0 16px;font-size:15px;color:#444;line-height:1.6;">${html}</p>`
}

// Mini-formatação do corpo: blocos separados por linha em branco viram
// parágrafos; um bloco onde TODA linha começa com "- " vira lista; "**x**"
// vira <strong>x</strong>. Todo texto é HTML-escapado antes de aplicar as
// regras (defesa em camadas contra HTML injetado no campo).
export function renderBodyText(bodyText: string): string {
  const blocks = bodyText.split(/\n\s*\n/).map(b => b.trim()).filter(b => b.length > 0)
  return blocks.map(renderBodyBlock).join('')
}

export function renderCampaignEmailHtml(content: CampaignTemplateContent): string {
  const badgeHtml = content.badgeText
    ? `<span style="display:inline-block;background:#BCE34F;color:#0A0A93;font-weight:800;font-size:12px;padding:4px 12px;border-radius:999px;margin-bottom:16px;">${escapeHtml(content.badgeText)}</span>`
    : ''
  const ctaHtml = (content.ctaLabel && content.ctaUrl)
    ? `<a href="${escapeHtml(content.ctaUrl)}" style="display:inline-block;background:linear-gradient(135deg,#0A0A93,#008BFE);color:#fff;text-decoration:none;padding:12px 28px;border-radius:10px;font-weight:700;font-size:14px;">${escapeHtml(content.ctaLabel)}</a>`
    : ''

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f8f9ff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <div style="max-width:480px;margin:40px auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.07);">
    <div style="height:4px;background:linear-gradient(90deg,#0A0A93,#09C0E0,#BCE34F);"></div>
    <div style="padding:40px 32px;">
      <h1 style="margin:0 0 6px;font-size:22px;font-weight:800;color:#0A0A93;">DizPara</h1>
      <p style="margin:0 0 28px;font-size:13px;color:#888;">dizpara.com</p>
      ${badgeHtml}
      <h2 style="margin:8px 0 12px;font-size:18px;font-weight:700;color:#111;">${escapeHtml(content.title)}</h2>
      ${renderBodyText(content.bodyText)}
      ${ctaHtml}
    </div>
  </div>
</body>
</html>`
}

// Achado (Fase 10 da mega-auditoria): a prévia do admin nunca incluía o
// rodapé de descadastro LGPD (appendUnsubscribeFooter só existia do lado da
// Edge Function, send-platform-campaign/index.ts) — o admin nunca via como
// o e-mail termina de verdade antes de mandar. Duplicada de propósito, mesmo
// motivo do arquivo inteiro (ver comentário do topo).
export function appendUnsubscribeFooter(html: string, unsubscribeUrl: string): string {
  const footer = `
<div style="margin-top:40px;padding-top:20px;border-top:1px solid #e2e8f0;text-align:center;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <p style="font-size:13px;color:#64748b;margin:0 0 14px 0;line-height:1.6;">
    Não quer mais receber nossos e-mails?
  </p>
  <a href="${unsubscribeUrl}"
     style="display:inline-block;background-color:#f1f5f9;color:#475569;text-decoration:none;padding:10px 28px;border-radius:8px;font-size:13px;font-weight:500;border:1px solid #cbd5e1;line-height:1.4;">
    Descadastrar-me desta lista
  </a>
</div>`
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${footer}</body>`)
  return html + footer
}
