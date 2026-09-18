// Fase 23.3 (Ultimate Code Review): proteção anti-ban compartilhada entre os
// 3 motores que enviam WhatsApp (send-whatsapp, trigger-processor,
// flow-processor). Antes desta fase, só send-whatsapp aplicava aquecimento,
// freio de saúde e piso de madrugada — os outros dois disparavam direto na
// Evolution sem nenhuma dessas travas (achado 23.2/23.3 — 12 das 14
// proteções ausentes).
//
// send-whatsapp é modelado em torno de campaign_id/campaign_recipients, sem
// um conceito de "1 mensagem avulsa" — não há como rotear a chamada HTTP por
// ele sem forjar uma campanha sintética. Em vez disso, este módulo reusa as
// MESMAS funções puras que o motor de campanhas já usa (_shared/warmup.ts,
// _shared/risk-profile.ts, _shared/cap-jitter.ts) atrás de um único guard
// pronto pra chamar antes de qualquer fetch pra Evolution num envio avulso.
//
// Conhecido e aceito: get_instance_health (achado 27.2, ainda não corrigido
// nesta auditoria) agrega por campaigns.whatsapp_instance_id, que é NULL em
// campanhas multi-instância — o mesmo limite que send-whatsapp já convive
// hoje. Este guard herda a mesma imprecisão até aquele achado ser corrigido;
// get_instance_sent_today já foi corrigido (migration 379, achado 7.4) e
// agrega corretamente por campaign_recipients.whatsapp_instance_id.
//
// Fora de escopo deste guard (não fazem sentido pra um envio avulso, não
// campanha): cota mensal de CAMPANHAS (try_count_whatsapp_campaign_dispatch),
// janela de horário comercial configurável (é por campaign_id, sem
// equivalente pra automação — o piso de madrugada abaixo é a trava universal
// que continua valendo), e cota diária de mensagens interativas (nenhum dos
// dois motores monta payload interativo).

import { getWarmupState, applyVolumeRange, isMadrugadaFloorActive, todayBRT } from './warmup.ts'
import { isRiskProfile, isUnrestricted, getHealthThrottle, DEFAULT_RISK_PROFILE, type RiskProfile } from './risk-profile.ts'
import { jitterDailyCap } from './cap-jitter.ts'

export interface WhatsAppGuardInstance {
  id: string
  connected_at: string | null
  risk_profile: string | null
  provider?: string | null
}

export interface WhatsAppGuardResult {
  blocked: boolean
  reason?: string
}

/**
 * Aplica piso de madrugada + aquecimento + freio de saúde a um envio avulso
 * (gatilho/fluxo) — as mesmas travas que uma campanha já respeita no mesmo
 * chip. Perfil 'livre' (Modo Livre) pula tudo, igual a send-whatsapp.
 */
export async function checkWhatsAppSendGuard(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  instance: WhatsAppGuardInstance,
  orgId: string,
): Promise<WhatsAppGuardResult> {
  // API oficial da Meta não tem conceito de aquecimento de chip/WhatsApp Web
  // (esse risco é exclusivo do transporte via Baileys/Evolution) -- bypass
  // total, não uma checagem por messaging_limit_tier (campo ainda não
  // populado por nenhum código, ver spec da Fase 2, seção "Guard anti-ban").
  if (instance.provider === 'meta_official') return { blocked: false }

  const riskProfile: RiskProfile = isRiskProfile(instance.risk_profile) ? instance.risk_profile : DEFAULT_RISK_PROFILE
  const unrestricted = isUnrestricted(riskProfile)
  if (unrestricted) return { blocked: false }

  if (isMadrugadaFloorActive()) {
    return { blocked: true, reason: 'piso de madrugada (00h-06h BRT) ativo' }
  }

  const warmup = getWarmupState(instance.connected_at)
  let volumeAdjustedMaxPerDay = warmup.maxPerDay

  const { data: healthRaw } = await supabase.rpc('get_instance_health', {
    p_instance_id: instance.id,
    p_org_id: orgId,
  })
  const health = healthRaw as {
    score?: number
    reply_rate_pct?: number | null
    days_since_last_send?: number | null
    active_days_7d?: number
  } | null

  if (health && Number.isFinite(warmup.maxPerDay)) {
    volumeAdjustedMaxPerDay = applyVolumeRange({
      ceiling: warmup.maxPerDay,
      replyRatePct: health.reply_rate_pct ?? null,
      daysSinceLastSend: health.days_since_last_send ?? null,
      activeDays7d: health.active_days_7d ?? 0,
    })
  }

  const score = health?.score
  const throttle = typeof score === 'number' ? getHealthThrottle(riskProfile, score) : null
  const healthThrottleCapMultiplier = throttle?.capMultiplier ?? 1

  const today = todayBRT()
  let jitteredMaxPerDay = Number.isFinite(volumeAdjustedMaxPerDay)
    ? jitterDailyCap(volumeAdjustedMaxPerDay, instance.id, today)
    : volumeAdjustedMaxPerDay
  if (Number.isFinite(jitteredMaxPerDay) && healthThrottleCapMultiplier !== 1) {
    jitteredMaxPerDay = Math.max(1, Math.floor(jitteredMaxPerDay * healthThrottleCapMultiplier))
  }

  if (!Number.isFinite(jitteredMaxPerDay)) return { blocked: false }

  const { data: sentTodayRaw } = await supabase.rpc('get_instance_sent_today', {
    p_instance_id: instance.id,
    p_exclude_campaign: null,
    p_today: today,
  })
  const sentToday = typeof sentTodayRaw === 'number' ? sentTodayRaw : 0

  if (sentToday >= jitteredMaxPerDay) {
    return { blocked: true, reason: `teto diário de aquecimento/saúde atingido (${sentToday}/${jitteredMaxPerDay})` }
  }
  return { blocked: false }
}
