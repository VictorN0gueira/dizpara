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
import { checkOfficialWhatsAppEligibility } from './whatsapp/eligibility.ts'
import { getTierDailyCap } from './whatsapp/tier-cap.ts'

export interface WhatsAppGuardInstance {
  id: string
  connected_at: string | null
  risk_profile: string | null
  provider?: string | null
  // Bloco E (Task 6): populado desde o Bloco A/Task 2 (webhook account_update
  // grava em whatsapp_instances.quality_rating) -- opcional aqui só porque
  // callers antigos podem não selecionar a coluna, não porque o campo não exista.
  quality_rating?: string | null
  // Fase 2, Bloco 3: opcional pelo mesmo motivo de quality_rating -- callers
  // antigos podem não selecionar a coluna, não porque o campo não exista.
  messaging_limit_tier?: string | null
  // Task C2 (blindagem Tech Provider): já gravado desde a migration 532
  // (waba-health.ts) mas nunca lido no envio até agora -- só exibido.
  billing_status?: string | null
}

// Achado real (2026-09-30, silent-failure-hunter): trigger-processor e
// flow-processor tratavam `blocked:true` como "pular em silêncio" pro
// cliente (console.warn/nodesLog, nenhuma notificação) -- os 4 primeiros
// motivos abaixo (todos exclusivos de provider='meta_official') são
// ACIONÁVEIS pelo cliente (qualidade caiu, bloqueio administrativo, plano
// não permite, teto diário da Meta estourado), então ganharam um `code`
// estável pra _shared/whatsapp/notify-org-send-blocked.ts mapear pra uma
// notificação sem depender de parsear a string livre de `reason` (que é só
// pra log/debug, pode mudar de texto sem aviso). `madrugada_floor`/
// `warmup_daily_cap` (exclusivos de provider evolution) também ganharam
// `code` por completude de tipo, mas são travas de autoproteção ROTINEIRAS
// (disparam toda noite / todo dia ao bater o volume normal) -- deliberadamente
// NÃO notificadas, ver comentário em notify-org-send-blocked.ts.
export type WhatsAppGuardBlockCode =
  | 'quality_red'
  | 'org_blocked'
  | 'plan_ineligible'
  | 'tier_daily_cap'
  | 'madrugada_floor'
  | 'warmup_daily_cap'

export interface WhatsAppGuardResult {
  blocked: boolean
  reason?: string
  code?: WhatsAppGuardBlockCode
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
  // (esse risco é exclusivo do transporte via Baileys/Evolution) -- as travas
  // de aquecimento/saúde/piso de madrugada abaixo continuam não se aplicando
  // a este provider. MAS isto deixou de ser um bypass incondicional no Bloco E
  // (Task 6): quality_rating JÁ é populado desde o Bloco A/Task 2 (webhook
  // meta-whatsapp-webhook grava em whatsapp_instances.quality_rating a cada
  // account_update) -- o comentário antigo aqui ("campo ainda não populado
  // por nenhum código") ficou desatualizado. Se a Meta classificou o número
  // como RED, bloqueia novo envio como defesa em profundidade: a Task 2 já
  // pausa campanhas em RED, mas trigger-processor/flow-processor não são
  // campanhas e não seriam pausados por aquele mecanismo. Some-se o
  // kill-switch administrativo + gate de plano (checkOfficialWhatsAppEligibility,
  // Task 5) -- cobre bloqueio administrativo/downgrade de plano em tempo
  // real, checado a cada envio (não só na conexão inicial).
  if (instance.provider === 'meta_official') {
    if (instance.quality_rating === 'RED') {
      return { blocked: true, code: 'quality_red', reason: 'qualidade RED na Meta (API oficial) -- envio bloqueado preventivamente' }
    }
    // Task C2 (2026-09-30) tentou bloquear aqui em billing_status==='blocked',
    // mas isso contraria o aviso já documentado na migration 532 (linhas
    // 10-15): billing_status é um campo POLLED (cron diário/on-demand), não
    // evento em tempo real, e já foi confirmado AO VIVO ficando preso em
    // 'blocked' por quase 24h depois do pagamento real já estar corrigido.
    // Um bloqueio duro aqui, combinado com o caller tratando guard.blocked
    // como "pular em silêncio" (sem notificar -- ver trigger-processor.ts/
    // flow-processor.ts), reintroduzia exatamente a falha silenciosa que o
    // resto deste plano existia pra eliminar: automação para de responder
    // por até 24h sem NENHUM aviso ao cliente, pior que não bloquear nada.
    // O sinal real e confiável pra billing é a resposta da PRÓPRIA chamada
    // de envio (classifyMetaError -> notifyOrgBillingFailure, Hotfix H),
    // que usa dado ao vivo da Meta, não um campo com cache de até 24h.
    // billing_status continua só informativo (Connections, admin_waba_health).
    const eligibility = await checkOfficialWhatsAppEligibility(supabase, orgId)
    if (!eligibility.eligible) {
      return {
        blocked: true,
        code: eligibility.reason === 'org_blocked' ? 'org_blocked' : 'plan_ineligible',
        reason: eligibility.reason === 'org_blocked'
          ? 'canal oficial do WhatsApp bloqueado administrativamente (kill-switch)'
          : 'plano atual não inclui o canal oficial do WhatsApp (Meta)',
      }
    }
    // Fase 2, Bloco 3: aquecimento/saude/piso de madrugada nao se aplicam
    // (ver comentario acima), MAS isso nao significa volume ilimitado -- a
    // propria Meta impõe um teto de conversas iniciadas/dia por
    // messaging_limit_tier. Sem isso, uma automacao/flow em loop poderia
    // estourar o tier da conta sem nenhum freio local.
    const tierCap = getTierDailyCap(instance.messaging_limit_tier)
    if (Number.isFinite(tierCap)) {
      const { data: sentTodayRaw, error: sentTodayErr } = await supabase.rpc('get_instance_sent_today', {
        p_instance_id: instance.id,
        p_exclude_campaign: null,
        p_today: todayBRT(),
      })
      // Fail-open: se a RPC falhar (rede, permissão revogada, função
      // renomeada), cai em sentToday=0 -- igual já fazia antes, SEM nunca
      // bloquear o teto do tier da Meta por uma falha transitória nossa. O
      // que muda aqui é só tornar a falha DIAGNOSTICÁVEL: antes era 100%
      // silenciosa (achado silent-failure-hunter, 2026-09-30) -- sem este
      // log, o freio de teto diário podia ficar inerte indefinidamente sem
      // nenhum rastro.
      if (sentTodayErr) {
        console.error('[whatsapp-send-guard] get_instance_sent_today falhou (tier Meta, fail-open):', sentTodayErr.message)
      }
      const sentToday = typeof sentTodayRaw === 'number' ? sentTodayRaw : 0
      if (sentToday >= tierCap) {
        return { blocked: true, code: 'tier_daily_cap', reason: `teto diário do tier da Meta atingido (${sentToday}/${tierCap})` }
      }
    }
    return { blocked: false }
  }

  const riskProfile: RiskProfile = isRiskProfile(instance.risk_profile) ? instance.risk_profile : DEFAULT_RISK_PROFILE
  const unrestricted = isUnrestricted(riskProfile)
  if (unrestricted) return { blocked: false }

  if (isMadrugadaFloorActive()) {
    return { blocked: true, code: 'madrugada_floor', reason: 'piso de madrugada (00h-06h BRT) ativo' }
  }

  const warmup = getWarmupState(instance.connected_at)
  let volumeAdjustedMaxPerDay = warmup.maxPerDay

  const { data: healthRaw, error: healthErr } = await supabase.rpc('get_instance_health', {
    p_instance_id: instance.id,
    p_org_id: orgId,
  })
  // Fail-open: se a RPC falhar, health fica null e o código abaixo pula o
  // ajuste de volumeAdjustedMaxPerDay/healthThrottleCapMultiplier -- mesmo
  // comportamento de antes, SEM bloquear o envio por uma falha transitória
  // nossa. O que muda é só tornar a falha DIAGNOSTICÁVEL (achado
  // silent-failure-hunter, 2026-09-30): sem este log, o freio de saúde da
  // instância podia ficar inerte indefinidamente sem nenhum rastro.
  if (healthErr) {
    console.error('[whatsapp-send-guard] get_instance_health falhou (fail-open):', healthErr.message)
  }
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

  const { data: sentTodayRaw, error: sentTodayErr } = await supabase.rpc('get_instance_sent_today', {
    p_instance_id: instance.id,
    p_exclude_campaign: null,
    p_today: today,
  })
  // Fail-open: mesmo raciocínio dos dois pontos acima -- sentToday cai pra 0
  // (nunca bloqueia por falha nossa), só deixa de ser silencioso.
  if (sentTodayErr) {
    console.error('[whatsapp-send-guard] get_instance_sent_today falhou (aquecimento/saúde, fail-open):', sentTodayErr.message)
  }
  const sentToday = typeof sentTodayRaw === 'number' ? sentTodayRaw : 0

  if (sentToday >= jitteredMaxPerDay) {
    return { blocked: true, code: 'warmup_daily_cap', reason: `teto diário de aquecimento/saúde atingido (${sentToday}/${jitteredMaxPerDay})` }
  }
  return { blocked: false }
}
