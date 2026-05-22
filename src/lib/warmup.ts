// Aquecimento (warm-up) de número de WhatsApp — espelho da lógica do
// backend (supabase/functions/_shared/warmup.ts). Usado pela UI pra
// exibir avisos de número novo. Manter os dois em sincronia.
//
// Cronograma:
//   Dia 1       → 15 msgs/dia,  apenas lento
//   Dia 2       → 25 msgs/dia,  apenas lento
//   Dia 3-4     → 50 msgs/dia,  apenas lento
//   Dia 5-6     → 80 msgs/dia,  apenas lento
//   Dia 7-10    → 150 msgs/dia, até médio
//   Dia 11-14   → 250 msgs/dia, até médio
//   Dia 15+     → sem teto (número maduro)

export type SpeedTier = 'lento' | 'medio' | 'rapido'

export interface WarmupState {
  dayNumber: number
  isWarmup: boolean
  maxPerDay: number
  maxSpeed: SpeedTier
}

export function getWarmupState(connectedAt: string | null | undefined): WarmupState {
  if (!connectedAt) {
    return { dayNumber: 999, isWarmup: false, maxPerDay: Infinity, maxSpeed: 'rapido' }
  }
  const connectedMs = new Date(connectedAt).getTime()
  if (!Number.isFinite(connectedMs)) {
    return { dayNumber: 999, isWarmup: false, maxPerDay: Infinity, maxSpeed: 'rapido' }
  }
  const dayNumber = Math.max(1, Math.floor((Date.now() - connectedMs) / 86_400_000) + 1)

  if (dayNumber === 1)  return { dayNumber, isWarmup: true,  maxPerDay: 15,  maxSpeed: 'lento' }
  if (dayNumber === 2)  return { dayNumber, isWarmup: true,  maxPerDay: 25,  maxSpeed: 'lento' }
  if (dayNumber <= 4)   return { dayNumber, isWarmup: true,  maxPerDay: 50,  maxSpeed: 'lento' }
  if (dayNumber <= 6)   return { dayNumber, isWarmup: true,  maxPerDay: 80,  maxSpeed: 'lento' }
  if (dayNumber <= 10)  return { dayNumber, isWarmup: true,  maxPerDay: 150, maxSpeed: 'medio' }
  if (dayNumber <= 14)  return { dayNumber, isWarmup: true,  maxPerDay: 250, maxSpeed: 'medio' }
  return { dayNumber, isWarmup: false, maxPerDay: Infinity, maxSpeed: 'rapido' }
}
