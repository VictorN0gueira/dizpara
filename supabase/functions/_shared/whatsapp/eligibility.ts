// Elegibilidade pra envio via canal oficial (Bloco E): combina kill-switch
// administrativo (organizations.official_whatsapp_blocked, migration 522) e
// gate de plano (ver ELIGIBLE_PLANS em _shared/plan-features.ts -- não
// nomear planos aqui, essa lista muda com o tempo). Usado pelos 3
// motores de envio antes de qualquer chamada via provider=meta_official --
// ver Task 6 do plano do Bloco E
// (docs/superpowers/plans/2026-09-20-whatsapp-oficial-bloco-e-qualidade-custo.md).
//
// Reusa canUseOfficialWhatsApp de _shared/plan-features.ts (criado na Task 4
// do mesmo plano) em vez de duplicar a lista de planos elegíveis aqui --
// fonte única da decisão de plano, este arquivo só soma o kill-switch.

import { canUseOfficialWhatsApp } from '../plan-features.ts'

export interface OfficialWhatsAppEligibility {
  eligible: boolean
  reason?: 'org_blocked' | 'plan_ineligible'
}

// deno-lint-ignore no-explicit-any
export async function checkOfficialWhatsAppEligibility(
  supabase: any,
  orgId: string,
): Promise<OfficialWhatsAppEligibility> {
  const { data: org, error } = await supabase
    .from('organizations')
    .select('plan, official_whatsapp_blocked')
    .eq('id', orgId)
    .maybeSingle()

  // Fail-open: erro de leitura não deve travar o motor de envio inteiro por
  // uma falha transitória de rede/DB -- mesmo espírito do isWithin24hWindow
  // do Bloco C (ver CLAUDE.md, lição de fail-open vs fail-closed).
  if (error || !org) {
    console.error('[eligibility] falha ao verificar elegibilidade do canal oficial (fail-open):', error?.message)
    return { eligible: true }
  }

  if (org.official_whatsapp_blocked === true) {
    return { eligible: false, reason: 'org_blocked' }
  }
  if (!canUseOfficialWhatsApp(org.plan)) {
    return { eligible: false, reason: 'plan_ineligible' }
  }
  return { eligible: true }
}
