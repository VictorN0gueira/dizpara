// Footer de descadastro (LGPD Art. 7º I) -- extraído de send-email/index.ts
// (achado HIGH da auditoria 2026-10-02) pra ser compartilhado com
// actionSendEmail (trigger-processor/index.ts), que até então montava
// e-mail de Automações/Follow-up sem NENHUM link de opt-out embutido.
// Fonte única -- nunca duplicar esta função de novo em outro arquivo.
export function appendUnsubscribeFooter(html: string, recipientId: string, baseUrl: string, pixel = ''): string {
  const trackBase = `${baseUrl}/functions/v1/track`
  const unsubscribeUrl = `${trackBase}/u/${recipientId}`
  const footer = `${pixel}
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

export function unsubscribeUrlFor(recipientId: string, baseUrl: string): string {
  return `${baseUrl}/functions/v1/track/u/${recipientId}`
}
