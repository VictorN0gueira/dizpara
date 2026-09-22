// Níveis de messaging_limit_tier documentados pela Meta (limite de
// conversas iniciadas por dia da Cloud API) — mesma ressalva acima: o
// payload real nunca foi confirmado neste projeto, então qualquer valor
// fora deste mapa é mostrado como texto bruto em vez de escondido. Sem uma
// contagem real de "conversas iniciadas este mês" disponível ainda (não
// fazia parte de nenhum bloco anterior), mostramos só o tier — não dá pra
// montar barra de progresso sem o numerador real.
//
// Fase 2, Bloco 3: extraído de src/features/settings/Connections.tsx pra
// cá -- CampaignCreateModal.tsx também precisa formatar o tier (bloco
// informativo da instância Meta no wizard), e Connections.tsx é uma página
// lazy-loaded própria (src/app/App.tsx) com chunk próprio (~22KB gzip,
// formulário SMTP, OAuth do Gmail etc.). Importar direto de Connections.tsx
// forçava o bundler a colar o chunk inteiro de Conexões dentro do chunk do
// wizard de campanhas (evento frequente) só por causa desta função pura de
// formatação de string -- achado real por inspeção do bundle gerado
// (pnpm build), não especulação. Arquivo utilitário puro (sem JSX, sem
// dependência pesada), mesmo padrão de warmup.ts/wa-instance-display.ts.
export const MESSAGING_LIMIT_TIER_LABELS: Record<string, string> = {
  TIER_50: 'até 50 conversas/dia',
  TIER_250: 'até 250 conversas/dia',
  TIER_1K: 'até 1 mil conversas/dia',
  TIER_10K: 'até 10 mil conversas/dia',
  TIER_100K: 'até 100 mil conversas/dia',
  TIER_UNLIMITED: 'sem limite diário',
}

export function formatMessagingLimitTier(tier: string): string {
  return MESSAGING_LIMIT_TIER_LABELS[tier] ?? tier
}
