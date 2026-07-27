// Gate de anti-ban pra mensagens interativas — MUITO mais simples do que a
// versão original do plano, porque interativa ficou restrita a campanhas
// `marketing`/`sequence` (decisão do usuário): a única regra de velocidade
// que sobrou é "nenhuma" — a campanha roda na velocidade que o usuário já
// escolheu, sem forçar `lento`. O único gate real é a MATURIDADE do chip.
//
// MANTER EM SINCRONIA com src/lib/interactiveGate.ts.
//
// Onde plugar (Fase 7): dentro do loop de envio do send-whatsapp, POR
// DESTINATÁRIO, lendo o warmup daquela instância especificamente — NUNCA o
// `warmup` calculado uma vez fora do loop (que é `getWarmupState(null)` no
// modo multi-instância, porque `campaign.whatsapp_instances` é null por
// design ali). Ver achado #5 do plano.

import { getWarmupState, getMaturityDate } from './warmup.ts'

export interface InteractiveGate {
  allowed: boolean
  reason: 'ok' | 'warmup' | 'no_connection'
  dayNumber: number
  unlocksAt: string | null // ISO — null quando não há connectedAt pra calcular
}

export function evaluateInteractiveGate(connectedAt: string | null | undefined, now: Date = new Date()): InteractiveGate {
  if (!connectedAt) {
    return { allowed: false, reason: 'no_connection', dayNumber: 1, unlocksAt: null }
  }
  const warmup = getWarmupState(connectedAt, now)
  const maturityDate = getMaturityDate(connectedAt)
  if (warmup.isWarmup) {
    return {
      allowed: false,
      reason: 'warmup',
      dayNumber: warmup.dayNumber,
      unlocksAt: maturityDate ? maturityDate.toISOString() : null,
    }
  }
  return { allowed: true, reason: 'ok', dayNumber: warmup.dayNumber, unlocksAt: null }
}

/** Aplica o gate a uma campanha: só `marketing`/`sequence` podem ter
 * interativa — `prospecting` nunca chega a checar maturidade, é rejeitado
 * na composição (o rail de tipos nem aparece na UI). */
export function campaignTypeAllowsInteractive(campaignType: string): boolean {
  return campaignType === 'marketing' || campaignType === 'sequence'
}
