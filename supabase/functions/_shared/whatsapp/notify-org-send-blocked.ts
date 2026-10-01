// supabase/functions/_shared/whatsapp/notify-org-send-blocked.ts
//
// Notifica o dono da org quando uma automação (trigger-processor) ou Fluxo
// PLUS (flow-processor) é bloqueado pelo guard anti-ban/elegibilidade
// (_shared/whatsapp-send-guard.ts) por um motivo ACIONÁVEL pelo cliente.
//
// Achado real de silent-failure-hunter (2026-09-30): quando
// checkWhatsAppSendGuard retorna `blocked:true`, trigger-processor só fazia
// `console.warn(...); return` -- zero rastro visível pro cliente, só log de
// servidor que só o superadmin vê via SSH. flow-processor pelo menos grava
// `status: 'skipped'` com o motivo em `nodesLog` (visível no detalhe da
// execução do fluxo na UI), mas isso exige o cliente abrir aquele detalhe
// manualmente -- nenhum dos dois avisava de forma PROATIVA, a mesma classe
// de falha silenciosa já corrigida hoje mais cedo pro motivo específico
// `billing_not_configured` (ver notify-org-billing-failure.ts).
//
// Cobre só os 4 motivos exclusivos de provider='meta_official' que o guard
// expõe via `code` (whatsapp-send-guard.ts): quality_red, org_blocked,
// plan_ineligible, tier_daily_cap. Deliberadamente NÃO cobre
// 'madrugada_floor'/'warmup_daily_cap' (exclusivos de provider evolution) --
// essas são travas de autoproteção ROTINEIRAS (piso de madrugada dispara
// toda noite 00h-06h BRT; teto de aquecimento/saúde dispara sempre que o
// volume diário normal configurado é atingido) -- notificar aqui seria spam
// diário por comportamento ESPERADO do sistema funcionando corretamente,
// não uma falha real que o cliente precise resolver. Por isso o tipo
// `SendBlockedNotifiableCode` só inclui os 4 motivos meta_official --
// tentar passar 'madrugada_floor'/'warmup_daily_cap' aqui é erro de tipo em
// tempo de compilação, não uma checagem em runtime.
//
// Dedup: mesmo padrão de notify-org-billing-failure.ts (janela de 6h), mas
// por org+MOTIVO (categoria distinta por `code`), não só por org+canal --
// um cliente com qualidade RED numa instância E teto de tier estourado em
// outra (ou na mesma, em dias diferentes) deve ver os dois avisos, não só
// o primeiro que chegou. Em caso de falha na checagem de dedup, prefere
// notificar demais a nunca avisar um problema real.

export type SendBlockedNotifiableCode = 'quality_red' | 'org_blocked' | 'plan_ineligible' | 'tier_daily_cap'

const NOTIFIABLE_CODES = new Set<SendBlockedNotifiableCode>([
  'quality_red', 'org_blocked', 'plan_ineligible', 'tier_daily_cap',
])

// Type predicate -- única fonte de verdade de "quais códigos do guard são
// acionáveis pelo cliente". trigger-processor/flow-processor importam ISSO
// em vez de manter uma 2ª lista duplicada dos mesmos 4 códigos (a mesma
// classe de bug de "cópia manual não sincronizada" já documentada em
// CLAUDE.md pra error_kind/RecipientErrorKind) -- e, como é um type
// predicate, o TypeScript estreita `WhatsAppGuardBlockCode | undefined` pra
// `SendBlockedNotifiableCode` automaticamente no caller, sem precisar de
// `as` cast.
export function isSendBlockedNotifiableCode(code: string | undefined): code is SendBlockedNotifiableCode {
  return typeof code === 'string' && NOTIFIABLE_CODES.has(code as SendBlockedNotifiableCode)
}

export interface NotifyOrgSendBlockedParams {
  // deno-lint-ignore no-explicit-any
  supabase: any
  orgId: string
  instanceName: string
  code: SendBlockedNotifiableCode
}

const DEDUP_WINDOW_HOURS = 6

const CUSTOMER_MESSAGES: Record<SendBlockedNotifiableCode, { title: string; body: (instanceName: string) => string }> = {
  quality_red: {
    title: 'Qualidade da conexão caiu — respostas automáticas de WhatsApp pausadas',
    body: (instanceName) =>
      `A qualidade da instância "${instanceName}" caiu para Baixa (RED) na Meta. Automações, Fluxos PLUS e a qualificação por IA pararam de enviar mensagens por esse canal até a qualidade se recuperar — reduza o volume de envio e evite conteúdo que gere bloqueios/denúncias. Veja em Configurações > Conexões.`,
  },
  org_blocked: {
    title: 'Canal oficial do WhatsApp bloqueado — respostas automáticas pausadas',
    body: (instanceName) =>
      `O canal oficial do WhatsApp (instância "${instanceName}") foi bloqueado administrativamente. Automações, Fluxos PLUS e a qualificação por IA pararam de enviar mensagens por esse canal. Entre em contato com o suporte para mais detalhes.`,
  },
  plan_ineligible: {
    title: 'Plano não permite mais o canal oficial do WhatsApp — respostas automáticas pausadas',
    body: (instanceName) =>
      `O plano atual da sua organização não inclui mais o canal oficial do WhatsApp (instância "${instanceName}"). Automações, Fluxos PLUS e a qualificação por IA pararam de enviar mensagens por esse canal. Faça upgrade do plano em Configurações > Assinatura para continuar usando.`,
  },
  tier_daily_cap: {
    title: 'Limite diário da Meta atingido — respostas automáticas pausadas por hoje',
    body: (instanceName) =>
      `A instância "${instanceName}" atingiu o limite diário de conversas permitido pelo tier atual da Meta. Automações, Fluxos PLUS e a qualificação por IA voltam a enviar automaticamente quando o limite renovar (normalmente no dia seguinte).`,
  },
}

/** Categoria de notificação distinta por motivo -- usada tanto pro insert quanto pro dedup. */
export function sendBlockedNotificationCategory(code: SendBlockedNotifiableCode): string {
  return `whatsapp_send_blocked_${code}`
}

export async function notifyOrgSendBlocked(params: NotifyOrgSendBlockedParams): Promise<void> {
  const { supabase, orgId, instanceName, code } = params
  const category = sendBlockedNotificationCategory(code)
  const since = new Date(Date.now() - DEDUP_WINDOW_HOURS * 60 * 60 * 1000).toISOString()

  const { data: recent, error: lookupError } = await supabase
    .from('notifications')
    .select('id')
    .eq('org_id', orgId)
    .eq('category', category)
    .gte('created_at', since)
    .limit(1)
    .maybeSingle()

  if (lookupError) {
    console.error('[notify-org-send-blocked] falha ao checar dedup, notificando mesmo assim:', lookupError.message)
  } else if (recent) {
    return
  }

  const message = CUSTOMER_MESSAGES[code]
  const { error: insertError } = await supabase.from('notifications').insert({
    org_id: orgId,
    title: message.title,
    body: message.body(instanceName),
    type: 'error',
    link: '/connections',
    category,
  })

  if (insertError) {
    console.error('[notify-org-send-blocked] falha ao gravar notificação:', insertError.message)
  }
}
