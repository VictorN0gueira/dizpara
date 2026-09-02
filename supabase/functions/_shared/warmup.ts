// Aquecimento (warm-up) de número de WhatsApp — medida anti-banimento.
//
// Número recém-conectado que dispara centenas de mensagens no primeiro dia
// é o padrão clássico que a Meta detecta como spam. O warm-up impõe um teto
// progressivo de mensagens/dia e uma velocidade máxima, subindo ao longo de
// ~2 semanas até o número ser considerado "maduro".
//
// Cronograma 10 dias (com velocidades 4-20 min, o aquecimento é naturalmente seguro):
//   Dia 1       → 15 msgs/dia,  apenas lento (20 min = 5h para 15 msgs)
//   Dia 2       → 25 msgs/dia,  apenas lento
//   Dia 3-4     → 50 msgs/dia,  apenas lento
//   Dia 5-6     → 80 msgs/dia,  até médio
//   Dia 7-8     → 150 msgs/dia, até médio
//   Dia 9-10    → 250 msgs/dia, qualquer velocidade
//   Dia 11+     → número maduro, teto de SEGURANÇA de 1000/dia (não mais ilimitado)
//
// Manter em sincronia com src/shared/lib/warmup.ts (espelho para o frontend).

// Teto de segurança diário para número MADURO (pós-warmup). Antes era Infinity — mas
// número maduro disparando milhares/dia ainda toma ban da Meta (mesmo não-oficial).
// 1000/dia é folgado pra uso legítimo e evita o cenário "blast" catastrófico. Quem
// precisa de mais volume deveria usar a WhatsApp Business API oficial.
export const MATURE_DAILY_CAP = 1000

export type SpeedTier = 'muito_lento' | 'lento' | 'medio' | 'rapido'

// Ordem de "agressividade": muito_lento (mais seguro) → rapido (mais arriscado)
const SPEED_ORDER: SpeedTier[] = ['muito_lento', 'lento', 'medio', 'rapido']

export interface WarmupState {
  dayNumber: number          // dia desde a conexão (1 = primeiro dia)
  isWarmup: boolean          // true enquanto o número está em aquecimento
  maxPerDay: number          // teto de mensagens/dia (Infinity quando maduro)
  maxSpeed: SpeedTier        // velocidade mais rápida permitida nessa fase
}

/**
 * Calcula o estado de aquecimento a partir da data de conexão da instância.
 * Cronograma conservador para minimizar risco de banimento pela Meta.
 *
 * `now` é injetável (default `new Date()`) — todo call-site existente com 1
 * argumento continua funcionando sem mudança; testes de fronteira de dia
 * (ex.: dia 10 vs dia 11) passam uma data fixa em vez de depender do relógio.
 */
export function getWarmupState(connectedAt: string | null | undefined, now: Date = new Date()): WarmupState {
  if (!connectedAt) {
    // Sem data de conexão registrada — assume dia 1 (conservador) para evitar
    // que números novos sem connected_at enviem sem limite e sejam banidos.
    return { dayNumber: 1, isWarmup: true, maxPerDay: 15, maxSpeed: 'lento' }
  }

  const connectedMs = new Date(connectedAt).getTime()
  if (!Number.isFinite(connectedMs)) {
    return { dayNumber: 1, isWarmup: true, maxPerDay: 15, maxSpeed: 'lento' }
  }

  // dia 1 = primeiras 24h
  const dayNumber = Math.max(1, Math.floor((now.getTime() - connectedMs) / 86_400_000) + 1)

  if (dayNumber === 1)  return { dayNumber, isWarmup: true,  maxPerDay: 15,       maxSpeed: 'lento' }
  if (dayNumber === 2)  return { dayNumber, isWarmup: true,  maxPerDay: 25,       maxSpeed: 'lento' }
  if (dayNumber <= 4)   return { dayNumber, isWarmup: true,  maxPerDay: 50,       maxSpeed: 'lento' }
  if (dayNumber <= 6)   return { dayNumber, isWarmup: true,  maxPerDay: 80,       maxSpeed: 'medio' }
  if (dayNumber <= 8)   return { dayNumber, isWarmup: true,  maxPerDay: 150,      maxSpeed: 'medio' }
  if (dayNumber <= 10)  return { dayNumber, isWarmup: true,  maxPerDay: 250,      maxSpeed: 'rapido' }
  return { dayNumber, isWarmup: false, maxPerDay: MATURE_DAILY_CAP, maxSpeed: 'rapido' }
}

/** Retorna a velocidade mais lenta (mais segura) entre duas. */
export function clampSpeed(requested: SpeedTier, ceiling: SpeedTier): SpeedTier {
  const reqIdx = SPEED_ORDER.indexOf(requested)
  const ceilIdx = SPEED_ORDER.indexOf(ceiling)
  return SPEED_ORDER[Math.min(reqIdx, ceilIdx)]
}

/**
 * Reduz `steps` degraus na escada de velocidade (rapido→medio→lento→muito_lento),
 * nunca abaixo de muito_lento. Usado pelo freio de saúde (Fase 4 do plano
 * Anti-ban v3, ver _shared/risk-profile.ts) — só backend, mesmo motivo de
 * clampSpeed não ter espelho no frontend (não faz sentido no cliente).
 */
export function stepDownSpeed(tier: SpeedTier, steps: number): SpeedTier {
  const idx = Math.max(0, SPEED_ORDER.indexOf(tier) - steps)
  return SPEED_ORDER[idx]
}

// Dia em que o número deixa de estar em aquecimento (dia 11), como data
// absoluta. Fonte única pra qualquer gate que precise de "libera em tal data"
// (ex.: interactive-gate.ts) — nunca recalcular "+N dias" ad-hoc.
export function getMaturityDate(connectedAt: string | null | undefined): Date | null {
  if (!connectedAt) return null
  const connectedMs = new Date(connectedAt).getTime()
  if (!Number.isFinite(connectedMs)) return null
  return new Date(connectedMs + 10 * 86_400_000)
}

// ─── Volume conquistado pela resposta (Fase 5 do plano Anti-ban v3) ───────
//
// `getWarmupState().maxPerDay` era um número fixo por dia — o teto de HOJE.
// Aqui ele vira o TETO de uma faixa; o piso é metade dele. A posição dentro
// da faixa é decidida por dois sinais reais de get_instance_health (Fase 2):
// taxa de resposta (chip que engaja mantém o teto) e havia quanto tempo o
// chip está parado (chip dormente que volta a mandar não pula direto pro
// teto — sobe aos poucos, conforme os dias de uso recente aumentam).
//
// Invariante do plano ("não quebrar nada"): o resultado nunca passa do
// `ceiling` recebido. Chip saudável com resposta boa e uso diário contínuo
// sai exatamente igual a hoje.
export interface VolumeRangeInput {
  /** warmup.maxPerDay do dia atual — o teto da faixa, nunca ultrapassado. */
  ceiling: number
  /** get_instance_health.reply_rate_pct — null quando a amostra é pequena demais (<10 envios/7d). */
  replyRatePct: number | null
  /** get_instance_health.days_since_last_send — null quando a instância nunca enviou nada. */
  daysSinceLastSend: number | null
  /** get_instance_health.active_days_7d — quantos dos últimos 7 dias tiveram pelo menos 1 envio. */
  activeDays7d: number
}

// Data de hoje em BRT (YYYY-MM-DD) — mesma conta usada em send-whatsapp
// (todayBRT local) e agora reexportada pra _shared/whatsapp-send-guard.ts
// (Fase 23.3) sem duplicar a lógica num terceiro lugar.
export function todayBRT(): string {
  const brt = new Date(Date.now() - 3 * 60 * 60 * 1000)
  return brt.toISOString().slice(0, 10)
}

// Piso de madrugada (Fase 6.1 do plano Anti-ban v3): 00h-06h BRT, o único
// horário que nenhum perfil (exceto 'livre') pode ultrapassar, mesmo com a
// janela de horário comercial desligada. Mesma lógica de send-whatsapp
// (isMadrugadaFloorActive local), reexportada aqui pra Fase 23.3.
export function isMadrugadaFloorActive(): boolean {
  const brtHour = new Date(Date.now() - 3 * 60 * 60 * 1000).getUTCHours()
  return brtHour >= 0 && brtHour < 6
}

export function applyVolumeRange(input: VolumeRangeInput): number {
  const { ceiling, replyRatePct, daysSinceLastSend, activeDays7d } = input
  if (!Number.isFinite(ceiling)) return ceiling

  const floor = Math.max(1, Math.round(ceiling * 0.5))
  const range = ceiling - floor

  // Posição pela resposta: >=5% mantém o teto (igual a hoje), <2% vai pro
  // piso, entre os dois interpola — mesmos limiares já usados no score de
  // saúde (migrations 263/271), pra não inventar um terceiro corte arbitrário.
  let byReply = ceiling
  if (replyRatePct !== null) {
    if (replyRatePct < 2) byReply = floor
    else if (replyRatePct < 5) byReply = Math.round(floor + ((replyRatePct - 2) / 3) * range)
  }

  // Decaimento/recuperação por atividade. Nunca enviou (daysSinceLastSend
  // null) → teto: chip novo já é coberto pelo cronograma de warmup, não
  // precisa de penalidade dupla aqui. Enviou recentemente (<=1 dia) → a
  // posição sobe com quantos dos últimos 7 dias teve envio, então um chip
  // que acabou de voltar (activeDays7d=1) recupera aos poucos, não de
  // uma vez no primeiro envio. Parado há mais de 1 dia → desce conforme o
  // tempo parado, saturando aos 14 dias (metade do piso já é bem conservador).
  let byActivity = ceiling
  if (daysSinceLastSend !== null) {
    if (daysSinceLastSend > 1) {
      const t = Math.min((daysSinceLastSend - 1) / 13, 1)
      byActivity = Math.round(ceiling - t * range)
    } else {
      const t = Math.min(activeDays7d / 7, 1)
      byActivity = Math.round(floor + t * range)
    }
  }

  return Math.max(floor, Math.min(byReply, byActivity, ceiling))
}
