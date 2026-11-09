import type { PlatformCampaignSendResult } from './admin'

// Como a tela de campanhas de plataforma conta o resultado de um envio. Achado ao vivo em 2026-11-09: com o SMTP recusando tudo
// (`554 5.7.1 Outbound sending is disabled for this account`), a função devolve HTTP 200 `ok: true` com `success_count: 0`, e a tela
// mostrava um toast VERDE de sucesso ("Enviado: 0/1 (1 falha)"). Falha total precisa aparecer como erro; falha parcial, como aviso.

export type PlatformCampaignSendOutcome = {
  kind: 'success' | 'partial' | 'failure'
  message: string
}

export function describePlatformCampaignSend(result: Pick<PlatformCampaignSendResult, 'recipient_count' | 'success_count' | 'failure_count'>): PlatformCampaignSendOutcome {
  const falhas = `${result.failure_count} falha${result.failure_count !== 1 ? 's' : ''}`
  if (result.recipient_count > 0 && result.success_count === 0) {
    return {
      kind: 'failure',
      message: `Nenhum e-mail foi enviado (${falhas}). Confira o provedor de e-mail (SMTP) e os erros recentes em Admin > Sistema, e tente de novo.`,
    }
  }
  if (result.failure_count > 0) {
    return { kind: 'partial', message: `Enviado: ${result.success_count}/${result.recipient_count} (${falhas})` }
  }
  return { kind: 'success', message: `Enviado: ${result.success_count}/${result.recipient_count}` }
}
