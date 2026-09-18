// supabase/functions/_shared/whatsapp/meta.ts
//
// Cliente HTTP fino pra Graph API da Meta -- mesmo espírito do evoFetch
// (_shared/evolution.ts): timeout, contrato de erro cru (rawBody nunca
// perde informação, quem decide o que fazer é o chamador via
// classifyMetaError). Sem guard de SSRF: GRAPH_BASE é constante fixa,
// nunca derivada de input de usuário (diferente de evolution_url,
// que é por-instância e por isso passa por assertEvoHost).

const META_GRAPH_VERSION = Deno.env.get('META_GRAPH_VERSION') ?? 'v21.0'
const GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`
const FETCH_TIMEOUT_MS = 15_000

export interface MetaGraphResult {
  ok: boolean
  status: number
  rawBody: string
}

export async function metaGraphPost(path: string, accessToken: string, body: unknown): Promise<MetaGraphResult> {
  try {
    const res = await fetch(`${GRAPH_BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    const rawBody = await res.text()
    return { ok: res.ok, status: res.status, rawBody }
  } catch (e) {
    return { ok: false, status: 0, rawBody: e instanceof Error ? e.message : String(e) }
  }
}
