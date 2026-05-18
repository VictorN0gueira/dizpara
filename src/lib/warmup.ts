// Aquecimento (warm-up) de número de WhatsApp — espelho da lógica do
// backend (supabase/functions/_shared/warmup.ts). Usado pela UI pra
// exibir avisos de número novo. Manter os dois em sincronia.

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
  const dayNumber = Math.floor((Date.now() - connectedMs) / 86_400_000) + 1
  if (dayNumber <= 2)  return { dayNumber, isWarmup: true,  maxPerDay: 40,       maxSpeed: 'lento' }
  if (dayNumber <= 6)  return { dayNumber, isWarmup: true,  maxPerDay: 100,      maxSpeed: 'medio' }
  if (dayNumber <= 14) return { dayNumber, isWarmup: true,  maxPerDay: 300,      maxSpeed: 'medio' }
  return { dayNumber, isWarmup: false, maxPerDay: Infinity, maxSpeed: 'rapido' }
}
