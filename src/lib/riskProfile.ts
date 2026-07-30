// Perfil de risco anti-ban por chip — espelho da lógica do backend
// (supabase/functions/_shared/risk-profile.ts). Fase 3 do plano Anti-ban v3.
//
// Quatro níveis numa escala de proteção decrescente. `conservador`,
// `equilibrado` e `agressivo` são intensidades do MESMO conjunto de travas
// comportamentais (aquecimento, freio por saúde, pausas de descanso,
// sentinela de engajamento, cooldown de lead, janela de horário) — as Fases
// 4, 5 e 6 do plano definem como cada intensidade ajusta essas travas à
// medida que forem implementadas.
//
// `livre` ("Modo Livre") é qualitativamente diferente: desliga TODAS essas
// travas (Fase 3.4 do plano). Só pode ser gravado em `whatsapp_instances`
// com um aceite de termo ativo em `terms_acceptances` — a validação real
// é o trigger `enforce_wa_unrestricted_mode_gate` na migration 348, este
// módulo só reflete a mesma regra do lado do cliente.
//
// Manter em sincronia com supabase/functions/_shared/risk-profile.ts.

export type RiskProfile = 'conservador' | 'equilibrado' | 'agressivo' | 'livre'

export const RISK_PROFILES: readonly RiskProfile[] = ['conservador', 'equilibrado', 'agressivo', 'livre']

export const DEFAULT_RISK_PROFILE: RiskProfile = 'equilibrado'

export function isRiskProfile(value: unknown): value is RiskProfile {
  return typeof value === 'string' && (RISK_PROFILES as string[]).includes(value)
}

/** true quando o perfil desliga as travas comportamentais (Fase 3.4). */
export function isUnrestricted(profile: RiskProfile): boolean {
  return profile === 'livre'
}
