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

// GET autenticado num path da Graph API (ex.: `/{media-id}` pra pegar metadados
// de mídia recebida — `{ url, mime_type, sha256, file_size }`). Path relativo,
// igual ao metaGraphPost — a GRAPH_BASE é sempre prefixada aqui dentro.
export async function metaGraphGet(path: string, accessToken: string): Promise<MetaGraphResult> {
  try {
    const res = await fetch(`${GRAPH_BASE}${path}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    const rawBody = await res.text()
    return { ok: res.ok, status: res.status, rawBody }
  } catch (e) {
    return { ok: false, status: 0, rawBody: e instanceof Error ? e.message : String(e) }
  }
}

export interface MetaBinaryResult {
  ok: boolean
  status: number
  bytes?: Uint8Array
  errorText?: string
}

// Segundo passo do download de mídia: a URL retornada por metaGraphGet('/{media-id}', ...)
// é temporária (~5min) e AINDA exige Bearer — armadilha confirmada real (CLAUDE.md
// deste projeto): "a URL temporária TAMBÉM exige Authorization: Bearer". Sem isso a
// Meta responde 401 numa URL que parece pública.
//
// INVARIANTE DE SEGURANÇA: `url` só pode vir da resposta de metaGraphGet('/{media-id}', ...)
// (controlada pela Meta) -- nunca de payload externo ou input de usuário. Diferente
// de metaGraphPost/metaGraphGet acima (cujo alvo é sempre GRAPH_BASE, uma constante
// fixa), esta função aceita uma URL absoluta arbitrária -- sem essa garantia, é um
// SSRF (mesma classe de achado real já encontrada neste projeto em media_url do
// Flows PLUS).
export async function fetchBinaryWithBearer(url: string, accessToken: string, maxBytes: number): Promise<MetaBinaryResult> {
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    if (!res.ok) {
      return { ok: false, status: res.status, errorText: await res.text().catch(() => '') }
    }
    const buf = await res.arrayBuffer()
    if (buf.byteLength > maxBytes) {
      return { ok: false, status: res.status, errorText: `mídia excede o limite de ${maxBytes} bytes (${buf.byteLength})` }
    }
    return { ok: true, status: res.status, bytes: new Uint8Array(buf) }
  } catch (e) {
    return { ok: false, status: 0, errorText: e instanceof Error ? e.message : String(e) }
  }
}
