// supabase/functions/_shared/whatsapp/tier-cap.ts
//
// Teto diario de conversas iniciadas pela Cloud API oficial da Meta, por
// messaging_limit_tier -- substitui a cadeia de aquecimento/saude/jitter
// (_shared/warmup.ts, Baileys-only) quando o provider e meta_official
// (Fase 2, Bloco 3). Mesmos rotulos ja usados so pra exibicao em
// src/features/settings/Connections.tsx (MESSAGING_LIMIT_TIER_LABELS) --
// aqui e o valor NUMERICO, usado de verdade pro gate de volume.

const TIER_DAILY_CAP: Record<string, number> = {
  TIER_50: 50,
  TIER_250: 250,
  TIER_1K: 1000,
  TIER_10K: 10000,
  TIER_100K: 100000,
  TIER_UNLIMITED: Infinity,
}

// Tier padrao pra instancia que ainda nao recebeu nenhum webhook
// account_update da Meta (messaging_limit_tier ainda null) -- mesmo teto
// que a Meta documenta pra negocio nao verificado. Nunca Infinity: um
// numero recem-conectado sem tier confirmado deve continuar protegido.
const DEFAULT_TIER = 'TIER_250'

/**
 * Resolve o teto diario numerico de um messaging_limit_tier. Tier
 * desconhecido/null cai no padrao conservador (TIER_250), nunca ilimitado.
 */
export function getTierDailyCap(tier: string | null | undefined): number {
  if (!tier) return TIER_DAILY_CAP[DEFAULT_TIER]
  return TIER_DAILY_CAP[tier] ?? TIER_DAILY_CAP[DEFAULT_TIER]
}
