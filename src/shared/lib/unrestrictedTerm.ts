// Texto e versão do termo do "Modo Livre" (perfil de risco `livre`) —
// Fase 3.5 do plano Anti-ban v3. Mudar o texto exige bump de versão (igual
// a src/shared/lib/termsVersion.ts), o que força novo aceite: quem já ativou o
// Modo Livre sob uma versão antiga do termo continua ativo até trocar de
// perfil (o gate só valida a versão no momento em que o perfil vira
// 'livre' — ver enforce_wa_unrestricted_mode_gate na migration 348).
//
// Manter em sincronia com current_unrestricted_term_version() em
// 348_wa_risk_profile.sql — bump aqui exige uma nova migration lá.
export const UNRESTRICTED_TERM_VERSION = '2026-07-livre'

export const UNRESTRICTED_TERM_DISABLED_ITEMS: readonly string[] = [
  'Teto diário de aquecimento e limite de velocidade de envio',
  'Faixa de volume conquistado pela resposta e decaimento por inatividade',
  'Freio automático por nota de saúde e por taxa de entrega',
  'Pausas de descanso automáticas entre lotes de envio',
  'Sentinela de engajamento (detecção de possível shadow-ban)',
  'Circuit breaker de falhas consecutivas de envio',
  'Cooldown de 1 contato por lead por dia entre chips',
  'Janela de horário configurada, inclusive o piso de madrugada (00h-06h)',
  'Teto diário de mensagens interativas',
]

export const UNRESTRICTED_TERM_TEXT = `
Ao ativar o Modo Livre para este número de WhatsApp, você desliga as seguintes proteções automáticas contra banimento:

${UNRESTRICTED_TERM_DISABLED_ITEMS.map((item) => `• ${item}`).join('\n')}

Com essas proteções desligadas, você pode disparar mensagens sem limite de volume, horário ou velocidade, para quantos leads quiser. O risco de o número ser banido ou restringido pelo WhatsApp passa a ser inteiramente seu — a plataforma deixa de aplicar qualquer contramedida automática.

O direito de descadastro do lead continua valendo integralmente: pedidos de "PARAR", opt-outs e pausas de contato solicitadas pelo lead são sempre respeitados, mesmo com o Modo Livre ativo. Isso não é uma trava de segurança que o Modo Livre desliga — é um direito do lead, de terceiro, que nenhum aceite seu pode dispensar.

Este aceite fica registrado com data, hora e IP como prova de que você foi avisado e concordou em assumir o risco.
`.trim()

export interface UnrestrictedTermAcceptancePayload {
  instance_id: string
  version: string
  context: 'wa_unrestricted'
}

export function buildUnrestrictedTermAcceptancePayload(instanceId: string): UnrestrictedTermAcceptancePayload {
  return { instance_id: instanceId, version: UNRESTRICTED_TERM_VERSION, context: 'wa_unrestricted' }
}
