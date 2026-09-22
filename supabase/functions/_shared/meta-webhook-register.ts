// Registro do webhook oficial da Meta (override_callback_uri) por
// phone_number_id -- extraído de meta-embedded-signup-callback/index.ts
// (Bloco 7, Fase 2) pra ser reusado também na reconciliação sob demanda
// (check-whatsapp-status, admin-actions), sem duplicar a chamada à Graph
// API em 2 Edge Functions -- mesma armadilha já documentada no CLAUDE.md
// deste projeto de "correção num motor não se propaga pro motor irmão",
// aqui aplicada a duas rotas que precisam do mesmo efeito colateral.
//
// GRAPH_BASE espelha exatamente a constante de
// meta-embedded-signup-callback/index.ts (META_GRAPH_VERSION via env, com
// fallback 'v21.0') -- não hardcoda uma versão nova da API.

const META_GRAPH_VERSION = Deno.env.get('META_GRAPH_VERSION') ?? 'v21.0'
const GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`

export interface RegisterMetaWebhookResult {
  success: boolean
  error?: string
}

export async function registerMetaWebhook(
  phoneNumberId: string,
  accessToken: string,
): Promise<RegisterMetaWebhookResult> {
  // Mesmo guard explícito de meta-whatsapp-webhook/index.ts:784-787 -- sem
  // isso, JSON.stringify simplesmente omite a chave verify_token (undefined
  // não serializa), a Meta provavelmente rejeita a chamada, e cai no mesmo
  // tratamento não-crítico abaixo mesmo assim -- mas é melhor nunca tentar
  // com um valor ausente do que depender do comportamento incidental do
  // JSON.stringify pra isso funcionar "por acaso". Comentário portado de
  // meta-embedded-signup-callback/index.ts na extração deste helper (Bloco 7,
  // Fase 2) -- não remover o guard achando-o redundante.
  const metaWebhookVerifyToken = Deno.env.get('META_WEBHOOK_VERIFY_TOKEN')
  if (!metaWebhookVerifyToken) {
    return { success: false, error: 'META_WEBHOOK_VERIFY_TOKEN não configurado' }
  }
  try {
    const webhookUrl = `${Deno.env.get('PUBLIC_API_URL') ?? 'https://api.dizpara.com'}/functions/v1/meta-whatsapp-webhook`
    const overrideRes = await fetch(`${GRAPH_BASE}/${encodeURIComponent(phoneNumberId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({
        webhook_configuration: { override_callback_uri: webhookUrl, verify_token: metaWebhookVerifyToken },
      }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!overrideRes.ok) {
      const body = await overrideRes.text()
      return { success: false, error: `Graph API respondeu ${overrideRes.status}: ${body.slice(0, 500)}` }
    }
    return { success: true }
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : String(e) }
  }
}
