// Perfil de risco anti-ban por chip — Fase 3 do plano Anti-ban v3.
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
// módulo só reflete a mesma regra do lado da aplicação (mensagens de erro,
// checagem antecipada antes de bater no banco).
//
// Manter em sincronia com src/shared/lib/riskProfile.ts (espelho para o frontend).

export type RiskProfile = 'conservador' | 'equilibrado' | 'agressivo' | 'livre'

export const RISK_PROFILES: readonly RiskProfile[] = ['conservador', 'equilibrado', 'agressivo', 'livre']

export const DEFAULT_RISK_PROFILE: RiskProfile = 'equilibrado'

export function isRiskProfile(value: unknown): value is RiskProfile {
  return typeof value === 'string' && (RISK_PROFILES as string[]).includes(value)
}

/**
 * true quando o perfil desliga as travas comportamentais (Fase 3.4).
 * Type predicate (não só boolean) pra `if (isUnrestricted(p)) return` deixar
 * o TypeScript estreitar `p` pra `Exclude<RiskProfile, 'livre'>` no resto da
 * função — é o que getHealthThrottle usa pra indexar HEALTH_THROTTLE_TIERS
 * sem precisar de `as`.
 */
export function isUnrestricted(profile: RiskProfile): profile is 'livre' {
  return profile === 'livre'
}

// ─── Freio automático pela saúde (Fase 4 do plano Anti-ban v3) ────────────
//
// `get_instance_health` (migration 347) já agrega falhas, utilização, taxa
// de resposta e taxa de entrega num único `score` 0-100. Em vez de o freio
// reagir a cada sinal individualmente, ele reage só ao score agregado — um
// gatilho por perfil, como a "Decisão do usuário" já fechou ("Medir e usar
// como gatilho"). Cada perfil tem 2 patamares de severidade; o mais severo
// que bater é o que vale. `livre` nunca chega a chamar isto (ver
// isUnrestricted no chamador) — não é um patamar "sem freio" aqui dentro,
// é ausência total de chamada, pra nem gastar a query de saúde à toa.
export interface HealthThrottleTier {
  /** Ativa quando score < maxScore. */
  maxScore: number
  /** Quantos degraus reduzir a velocidade de envio (stepDownSpeed). */
  speedStepDown: number
  /** Multiplica o teto diário já jitterado (0-1). */
  capMultiplier: number
  /** Vira whatsapp_instances.throttle_reason — o painel (Fase 8) explica com isto. */
  label: string
}

const HEALTH_THROTTLE_TIERS: Record<Exclude<RiskProfile, 'livre'>, readonly HealthThrottleTier[]> = {
  conservador: [
    { maxScore: 70, speedStepDown: 1, capMultiplier: 0.7, label: 'Nota de saúde abaixo de 70 — ritmo reduzido por precaução' },
    { maxScore: 50, speedStepDown: 2, capMultiplier: 0.5, label: 'Nota de saúde abaixo de 50 — ritmo bem reduzido' },
  ],
  equilibrado: [
    { maxScore: 50, speedStepDown: 1, capMultiplier: 0.7, label: 'Nota de saúde abaixo de 50 — ritmo reduzido por precaução' },
    { maxScore: 30, speedStepDown: 2, capMultiplier: 0.5, label: 'Nota de saúde abaixo de 30 — ritmo bem reduzido' },
  ],
  agressivo: [
    { maxScore: 30, speedStepDown: 1, capMultiplier: 0.8, label: 'Nota de saúde abaixo de 30 — ritmo reduzido por precaução' },
    { maxScore: 15, speedStepDown: 2, capMultiplier: 0.6, label: 'Nota de saúde abaixo de 15 — ritmo bem reduzido' },
  ],
}

/**
 * Retorna o patamar de freio mais severo que o score dispara para este
 * perfil, ou `null` se nenhum dispara (score saudável, ou perfil `livre`).
 * Pura — sem I/O, testável isoladamente (ver risk-profile.test.ts).
 */
export function getHealthThrottle(profile: RiskProfile, score: number): HealthThrottleTier | null {
  if (isUnrestricted(profile)) return null
  const tiers = HEALTH_THROTTLE_TIERS[profile]
  let hit: HealthThrottleTier | null = null
  for (const tier of tiers) {
    if (score < tier.maxScore && (hit === null || tier.maxScore < hit.maxScore)) {
      hit = tier
    }
  }
  return hit
}
