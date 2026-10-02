// ─────────────────────────────────────────────────────────────────────────────
// Allowlist ÚNICA de Price IDs de assinatura aceitos pelo sistema.
//
// Fonte da verdade compartilhada entre create-checkout-session (compra inicial) e
// change-plan (troca de plano). Antes, cada função mantinha sua própria lista e
// elas divergiam: o checkout aceitava prices legados (v1–v3) que o change-plan
// rejeitava, bloqueando assinantes legados de fazer upgrade/downgrade.
//
// O plano efetivo de cada price é resolvido server-side pelo PRICE_TO_PLAN em
// stripe-webhook quando o evento customer.subscription.updated chega — por isso
// é seguro que change-plan aceite os mesmos prices que o checkout reconhece.
//
// Mantido em sync com PRICE_TO_PLAN (abaixo, neste mesmo arquivo) e plans (src/features/billing/Billing.tsx).
// ─────────────────────────────────────────────────────────────────────────────
export const SUBSCRIPTION_PRICES = new Set<string>([
  // Básico 2026 v6 (R$87 mensal / R$936 anual)
  'price_1UCkVBDEIM6JilOthtlaQWvW', // Básico mensal R$87
  'price_1UCkVCDEIM6JilOtXkEUJ60m', // Básico anual R$936
  // Starter 2026 v6 (R$187 mensal / R$2016 anual)
  'price_1UCkVDDEIM6JilOt2RaOn8EN', // Starter mensal R$187
  'price_1UCkVDDEIM6JilOtzPUtTmNr', // Starter anual R$2016
  // Pro 2026 v4 (R$547 mensal / R$5904 anual)
  'price_1UCkVEDEIM6JilOtBYJqWgcM', // Pro mensal R$547
  'price_1UCkVFDEIM6JilOtAq5VhKmL', // Pro anual R$5904
  // Básico 2026 v5 (R$67 mensal / R$724 anual) — retrocompat assinantes existentes
  'price_1Tl9ZqDEIM6JilOtIjoS0x3j', // Básico mensal R$67
  'price_1Tl9ZrDEIM6JilOtrlWNIOUr', // Básico anual R$724
  // Starter 2026 v5 (R$147 mensal / R$1588 anual) — retrocompat assinantes existentes
  'price_1Tl9ZrDEIM6JilOtK8jbYxBG', // Starter mensal R$147
  'price_1Tl9ZsDEIM6JilOtprB7mASo', // Starter anual R$1588
  // Básico 2026 v4 (R$55 mensal / R$594 anual) — retrocompat assinantes existentes
  'price_1TfMqGDEIM6JilOtU2yyXUSH', // Básico mensal R$55
  'price_1TfMqHDEIM6JilOtr4uXlrSm', // Básico anual R$594
  // Starter 2026 v4 (R$125 mensal / R$1350 anual) — retrocompat assinantes existentes
  'price_1TfMqIDEIM6JilOtCLlJY8z2', // Starter mensal R$125
  'price_1TfMqIDEIM6JilOtZ2paDik8', // Starter anual R$1350
  // Básico 2026 v3 (R$52 mensal / R$562 anual) — retrocompat
  'price_1TcGEuDEIM6JilOtaha8WM2h', // Básico mensal R$52
  'price_1TcGEuDEIM6JilOtEPWeqHdf', // Básico anual R$562
  // Starter 2026 v3 (R$120 mensal / R$1296 anual) — retrocompat
  'price_1TcFXuDEIM6JilOtl6mUUtJx', // Starter mensal R$120
  'price_1TcFbuDEIM6JilOt1wbpjZvm', // Starter anual R$1296
  // Pro 2026 v3 (R$347 mensal / R$3748 anual) — retrocompat assinantes existentes
  'price_1TcFaDDEIM6JilOtGkTue6md', // Pro mensal R$347
  'price_1TcFbvDEIM6JilOt9xDHS7mP', // Pro anual R$3748
  // Prices 2026 v2 — retrocompat
  'price_1TZDtsDEIM6JilOt59WiBkxB', // Starter mensal R$87
  'price_1TZDuODEIM6JilOtpGL4MZcE', // Starter anual R$780
  'price_1TZDuEDEIM6JilOtpOyxhWPC', // Pro mensal R$297
  'price_1TZDudDEIM6JilOt5yz2WmZ4', // Pro anual R$2664
  // Prices 2026 v1 — retrocompat
  'price_1TYxlhDEIM6JilOt94SFUW8A',
  'price_1TYxlhDEIM6JilOt9nVgXq5H',
  // Prices antigos arquivados — retrocompat (assinantes pré-v1)
  'price_1TY6WlDEIM6JilOtABykzgoK', // inicial antigo
  'price_1TY6XFDEIM6JilOtv1CQgbJy', // pro antigo
  'price_1TY6XHDEIM6JilOtpAQy6e0S', // business antigo
])

// ─────────────────────────────────────────────────────────────────────────────
// Achado HIGH H1 (auditoria 2026-10-02): SUBSCRIPTION_PRICES acima serve dois
// propósitos ao mesmo tempo -- allowlist de COMPRA (o que um cliente pode
// escolher hoje) e espelho de leitura histórica (pro webhook resolver o plano
// de uma assinatura antiga já existente, com price legado). Um priceId legado
// mais barato, mandado direto via curl/DevTools (nunca pela UI -- Billing.tsx
// só constrói os 6 abaixo), passava os dois sem ser rejeitado -- permitia
// assinar ou trocar pro "mesmo plano" só que cobrando o preço antigo pra
// sempre (inclusive o Business antigo, furando a regra atual de "Business é
// só sob consulta", migration 536).
//
// CURRENT_SELLABLE_PRICES é a allowlist de ENTRADA de verdade pra
// create-checkout-session (compra nova) e change-plan (troca de plano) --
// SUBSCRIPTION_PRICES/PRICE_TO_PLAN continuam intactos pra uso exclusivo do
// stripe-webhook (resolver o plano de uma assinatura já existente, seja qual
// for o price nela) e do admin-stripe-mrr (métricas).
export const CURRENT_SELLABLE_PRICES = new Set<string>([
  'price_1UCkVBDEIM6JilOthtlaQWvW', // Básico mensal R$87
  'price_1UCkVCDEIM6JilOtXkEUJ60m', // Básico anual R$936
  'price_1UCkVDDEIM6JilOt2RaOn8EN', // Starter mensal R$187
  'price_1UCkVDDEIM6JilOtzPUtTmNr', // Starter anual R$2016
  'price_1UCkVEDEIM6JilOtBYJqWgcM', // Pro mensal R$547
  'price_1UCkVFDEIM6JilOtAq5VhKmL', // Pro anual R$5904
])

// ─────────────────────────────────────────────────────────────────────────────
// Mapa Price ID → plano efetivo. Fonte única — antes duplicado byte a byte em
// stripe-webhook/index.ts e change-plan/index.ts (achado na spec do painel de
// financeiro do superadmin, 2026-09-16). Todo Price ID aqui TEM que também
// estar em SUBSCRIPTION_PRICES acima — o teste de consistência abaixo garante.
// ─────────────────────────────────────────────────────────────────────────────
export const PRICE_TO_PLAN: Record<string, string> = {
  // Básico 2026 v6 (R$87 mensal / R$936 anual)
  'price_1UCkVBDEIM6JilOthtlaQWvW': 'basico',  // Básico mensal R$87
  'price_1UCkVCDEIM6JilOtXkEUJ60m': 'basico',  // Básico anual R$936
  // Starter 2026 v6 (R$187 mensal / R$2016 anual)
  'price_1UCkVDDEIM6JilOt2RaOn8EN': 'inicial', // Starter mensal R$187
  'price_1UCkVDDEIM6JilOtzPUtTmNr': 'inicial', // Starter anual R$2016
  // Pro 2026 v4 (R$547 mensal / R$5904 anual)
  'price_1UCkVEDEIM6JilOtBYJqWgcM': 'pro',     // Pro mensal R$547
  'price_1UCkVFDEIM6JilOtAq5VhKmL': 'pro',     // Pro anual R$5904
  // Básico 2026 v5 (R$67 mensal / R$724 anual) — retrocompat assinantes existentes
  'price_1Tl9ZqDEIM6JilOtIjoS0x3j': 'basico',
  'price_1Tl9ZrDEIM6JilOtrlWNIOUr': 'basico',
  // Starter 2026 v5 (R$147 mensal / R$1588 anual) — retrocompat
  'price_1Tl9ZrDEIM6JilOtK8jbYxBG': 'inicial',
  'price_1Tl9ZsDEIM6JilOtprB7mASo': 'inicial',
  // Básico 2026 v4 (R$55 mensal / R$594 anual) — retrocompat
  'price_1TfMqGDEIM6JilOtU2yyXUSH': 'basico',
  'price_1TfMqHDEIM6JilOtr4uXlrSm': 'basico',
  // Starter 2026 v4 (R$125 mensal / R$1350 anual) — retrocompat
  'price_1TfMqIDEIM6JilOtCLlJY8z2': 'inicial',
  'price_1TfMqIDEIM6JilOtZ2paDik8': 'inicial',
  // Básico 2026 v3 (R$52 mensal / R$562 anual) — retrocompat
  'price_1TcGEuDEIM6JilOtaha8WM2h': 'basico',
  'price_1TcGEuDEIM6JilOtEPWeqHdf': 'basico',
  // Starter 2026 v3 (R$120 mensal / R$1296 anual) — retrocompat
  'price_1TcFXuDEIM6JilOtl6mUUtJx': 'inicial',
  'price_1TcFbuDEIM6JilOt1wbpjZvm': 'inicial',
  // Pro 2026 v3 (R$347 mensal / R$3748 anual) — retrocompat
  'price_1TcFaDDEIM6JilOtGkTue6md': 'pro',
  'price_1TcFbvDEIM6JilOt9xDHS7mP': 'pro',
  // Prices 2026 v2 — retrocompat
  'price_1TZDtsDEIM6JilOt59WiBkxB': 'inicial',
  'price_1TZDuODEIM6JilOtpGL4MZcE': 'inicial',
  'price_1TZDuEDEIM6JilOtpOyxhWPC': 'pro',
  'price_1TZDudDEIM6JilOt5yz2WmZ4': 'pro',
  // Prices 2026 v1 — retrocompat
  'price_1TYxlhDEIM6JilOt94SFUW8A': 'inicial',
  'price_1TYxlhDEIM6JilOt9nVgXq5H': 'pro',
  // Prices antigos arquivados — retrocompat
  'price_1TY6WlDEIM6JilOtABykzgoK': 'inicial',
  'price_1TY6XFDEIM6JilOtv1CQgbJy': 'pro',
  'price_1TY6XHDEIM6JilOtpAQy6e0S': 'business',
}
