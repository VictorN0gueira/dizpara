// Aquecimento (warm-up) de número de WhatsApp — espelho da lógica do
// backend (supabase/functions/_shared/warmup.ts). Usado pela UI pra
// exibir avisos de número novo. Manter os dois em sincronia.
//
// Fase 27.16: este espelho é DELIBERADAMENTE incompleto — não replica
// `applyVolumeRange` (_shared/warmup.ts) nem `getHealthThrottle`
// (_shared/risk-profile.ts), porque o segundo depende do score de saúde
// atual da instância (valor ao vivo, não algo que dá pra derivar só de
// `connected_at` no cliente). Isso significa que `maxPerDay` aqui é o TETO
// TEÓRICO do dia de aquecimento — se a saúde do chip estiver ruim, o
// backend (send-whatsapp) aplica um freio adicional e envia MENOS do que
// este valor mostra. É seguro (o backend nunca envia mais do que o real),
// só pode confundir quem olha o número aqui esperando que seja exato.
//
// Cronograma 10 dias:
//   Dia 1       → 15 msgs/dia,  apenas lento
//   Dia 2       → 25 msgs/dia,  apenas lento
//   Dia 3-4     → 50 msgs/dia,  apenas lento
//   Dia 5-6     → 80 msgs/dia,  até médio
//   Dia 7-8     → 150 msgs/dia, até médio
//   Dia 9-10    → 250 msgs/dia, qualquer velocidade
//   Dia 11+     → número maduro, teto de segurança de 1000/dia

// Espelho de MATURE_DAILY_CAP do backend (_shared/warmup.ts).
export const MATURE_DAILY_CAP = 1000

export type SpeedTier = 'muito_lento' | 'lento' | 'medio' | 'rapido'

export interface WarmupState {
  dayNumber: number
  isWarmup: boolean
  maxPerDay: number
  maxSpeed: SpeedTier
}

export function getWarmupState(connectedAt: string | null | undefined, now: Date = new Date()): WarmupState {
  if (!connectedAt) {
    // Alinhado com o backend: sem connected_at assume dia 1 (conservador).
    // Impede que a UI mostre "número maduro" quando o backend aplica limites do dia 1.
    return { dayNumber: 1, isWarmup: true, maxPerDay: 15, maxSpeed: 'lento' }
  }
  const connectedMs = new Date(connectedAt).getTime()
  if (!Number.isFinite(connectedMs)) {
    return { dayNumber: 1, isWarmup: true, maxPerDay: 15, maxSpeed: 'lento' }
  }
  const dayNumber = Math.max(1, Math.floor((now.getTime() - connectedMs) / 86_400_000) + 1)

  if (dayNumber === 1)  return { dayNumber, isWarmup: true,  maxPerDay: 15,  maxSpeed: 'lento' }
  if (dayNumber === 2)  return { dayNumber, isWarmup: true,  maxPerDay: 25,  maxSpeed: 'lento' }
  if (dayNumber <= 4)   return { dayNumber, isWarmup: true,  maxPerDay: 50,  maxSpeed: 'lento' }
  if (dayNumber <= 6)   return { dayNumber, isWarmup: true,  maxPerDay: 80,  maxSpeed: 'medio' }
  if (dayNumber <= 8)   return { dayNumber, isWarmup: true,  maxPerDay: 150, maxSpeed: 'medio' }
  if (dayNumber <= 10)  return { dayNumber, isWarmup: true,  maxPerDay: 250, maxSpeed: 'rapido' }
  return { dayNumber, isWarmup: false, maxPerDay: MATURE_DAILY_CAP, maxSpeed: 'rapido' }
}

// Dia em que o número deixa de estar em aquecimento (dia 11 do cronograma acima),
// como uma data absoluta. Fonte única pra qualquer UI que precise anunciar "libera em
// tal data" (banner de aquecimento, cadeado de recursos que exigem chip maduro, etc.) —
// nunca recalcular "+N dias" ad-hoc em outro componente.
export function getMaturityDate(connectedAt: string | null | undefined): Date | null {
  if (!connectedAt) return null
  const connectedMs = new Date(connectedAt).getTime()
  if (!Number.isFinite(connectedMs)) return null
  return new Date(connectedMs + 10 * 86_400_000)
}
