// Aquecimento (warm-up) de número de WhatsApp — medida anti-banimento.
//
// Número recém-conectado que dispara centenas de mensagens no primeiro dia
// é o padrão clássico que a Meta detecta como spam. O warm-up impõe um teto
// progressivo de mensagens/dia e uma velocidade máxima, subindo ao longo de
// ~2 semanas até o número ser considerado "maduro".
//
// Cronograma conservador (baseado em práticas de mercado 2024-2025):
//   Dia 1       → 15 msgs/dia,  apenas lento
//   Dia 2       → 25 msgs/dia,  apenas lento
//   Dia 3-4     → 50 msgs/dia,  apenas lento
//   Dia 5-6     → 80 msgs/dia,  apenas lento
//   Dia 7-10    → 150 msgs/dia, até médio
//   Dia 11-14   → 250 msgs/dia, até médio
//   Dia 15+     → sem teto, qualquer velocidade (número maduro)
//
// Manter em sincronia com src/lib/warmup.ts (espelho para o frontend).

export type SpeedTier = 'lento' | 'medio' | 'rapido'

// Ordem de "agressividade": lento (mais seguro) → rapido (mais arriscado)
const SPEED_ORDER: SpeedTier[] = ['lento', 'medio', 'rapido']

export interface WarmupState {
  dayNumber: number          // dia desde a conexão (1 = primeiro dia)
  isWarmup: boolean          // true enquanto o número está em aquecimento
  maxPerDay: number          // teto de mensagens/dia (Infinity quando maduro)
  maxSpeed: SpeedTier        // velocidade mais rápida permitida nessa fase
}

/**
 * Calcula o estado de aquecimento a partir da data de conexão da instância.
 * Cronograma conservador para minimizar risco de banimento pela Meta.
 */
export function getWarmupState(connectedAt: string | null | undefined): WarmupState {
  if (!connectedAt) {
    // Sem data de conexão registrada — trata como maduro mas send-whatsapp
    // ainda respeita o daily_limit configurado na campanha.
    return { dayNumber: 999, isWarmup: false, maxPerDay: Infinity, maxSpeed: 'rapido' }
  }

  const connectedMs = new Date(connectedAt).getTime()
  if (!Number.isFinite(connectedMs)) {
    return { dayNumber: 999, isWarmup: false, maxPerDay: Infinity, maxSpeed: 'rapido' }
  }

  // dia 1 = primeiras 24h
  const dayNumber = Math.max(1, Math.floor((Date.now() - connectedMs) / 86_400_000) + 1)

  if (dayNumber === 1)  return { dayNumber, isWarmup: true,  maxPerDay: 15,       maxSpeed: 'lento' }
  if (dayNumber === 2)  return { dayNumber, isWarmup: true,  maxPerDay: 25,       maxSpeed: 'lento' }
  if (dayNumber <= 4)   return { dayNumber, isWarmup: true,  maxPerDay: 50,       maxSpeed: 'lento' }
  if (dayNumber <= 6)   return { dayNumber, isWarmup: true,  maxPerDay: 80,       maxSpeed: 'lento' }
  if (dayNumber <= 10)  return { dayNumber, isWarmup: true,  maxPerDay: 150,      maxSpeed: 'medio' }
  if (dayNumber <= 14)  return { dayNumber, isWarmup: true,  maxPerDay: 250,      maxSpeed: 'medio' }
  return { dayNumber, isWarmup: false, maxPerDay: Infinity, maxSpeed: 'rapido' }
}

/** Retorna a velocidade mais lenta (mais segura) entre duas. */
export function clampSpeed(requested: SpeedTier, ceiling: SpeedTier): SpeedTier {
  const reqIdx = SPEED_ORDER.indexOf(requested)
  const ceilIdx = SPEED_ORDER.indexOf(ceiling)
  return SPEED_ORDER[Math.min(reqIdx, ceilIdx)]
}
