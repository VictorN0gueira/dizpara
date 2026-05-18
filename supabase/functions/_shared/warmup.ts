// Aquecimento (warm-up) de número de WhatsApp — medida anti-banimento.
//
// Número recém-conectado que dispara centenas de mensagens no primeiro dia
// é o padrão clássico que a Meta detecta como spam. O warm-up impõe um teto
// progressivo de mensagens/dia e uma velocidade máxima, subindo ao longo de
// ~2 semanas até o número ser considerado "maduro".
//
// Não elimina o risco de ban — mas reduz MUITO. Usado pelo send-whatsapp.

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
 *
 * Cronograma (conservador, baseado em práticas de mercado):
 *   Dia 1-2   → 40 msgs/dia,  velocidade até "lento"
 *   Dia 3-6   → 100 msgs/dia, velocidade até "medio"
 *   Dia 7-14  → 300 msgs/dia, velocidade até "medio"
 *   Dia 15+   → sem teto de warm-up, qualquer velocidade
 */
export function getWarmupState(connectedAt: string | null | undefined): WarmupState {
  if (!connectedAt) {
    // Sem data de conexão registrada — não dá pra calcular idade.
    // Trata como número maduro (não bloqueia), mas o send-whatsapp ainda
    // respeita o daily_limit configurado na campanha.
    return { dayNumber: 999, isWarmup: false, maxPerDay: Infinity, maxSpeed: 'rapido' }
  }

  const connectedMs = new Date(connectedAt).getTime()
  if (!Number.isFinite(connectedMs)) {
    return { dayNumber: 999, isWarmup: false, maxPerDay: Infinity, maxSpeed: 'rapido' }
  }

  // dia 1 = primeiras 24h
  const dayNumber = Math.floor((Date.now() - connectedMs) / 86_400_000) + 1

  if (dayNumber <= 2)  return { dayNumber, isWarmup: true,  maxPerDay: 40,       maxSpeed: 'lento' }
  if (dayNumber <= 6)  return { dayNumber, isWarmup: true,  maxPerDay: 100,      maxSpeed: 'medio' }
  if (dayNumber <= 14) return { dayNumber, isWarmup: true,  maxPerDay: 300,      maxSpeed: 'medio' }
  return { dayNumber, isWarmup: false, maxPerDay: Infinity, maxSpeed: 'rapido' }
}

/** Retorna a velocidade mais lenta (mais segura) entre duas. */
export function clampSpeed(requested: SpeedTier, ceiling: SpeedTier): SpeedTier {
  const reqIdx = SPEED_ORDER.indexOf(requested)
  const ceilIdx = SPEED_ORDER.indexOf(ceiling)
  return SPEED_ORDER[Math.min(reqIdx, ceilIdx)]
}
