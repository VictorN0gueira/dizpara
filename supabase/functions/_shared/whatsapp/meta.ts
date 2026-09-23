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
    // Falha de rede/timeout do NOSSO lado -- o fetch nunca completou, então
    // isto NÃO é uma resposta HTTP real da Meta (diferente do branch acima,
    // onde `res.ok=false` ainda é um JSON de erro real da Graph API). Prefixo
    // detectável ("NETWORK_ERROR:") permite que classifyMetaError
    // (meta-errors.ts) reconheça esse caso ANTES de tentar JSON.parse e
    // retorne 'send_timeout' em vez de cair no fallback 'unknown' --
    // 'unknown' é retentado automaticamente até 3x (retry-policy.ts), e se a
    // Meta já tiver processado o envio antes da nossa conexão cair/estourar
    // o timeout, o retry manda a MESMA mensagem de novo pro mesmo lead.
    // Mesmo raciocínio do 'send_timeout' já usado no caminho Evolution (ver
    // comentário em _shared/send-errors.ts, linha ~60). Usado só aqui
    // (metaGraphPost) porque é o único caminho de metaGraphPost/Get/Delete
    // que alimenta classifyMetaError através de sendViaMetaOfficial/
    // markMetaMessageAsRead -- metaGraphGet/metaGraphDelete não passam por
    // classifyMetaError hoje.
    const message = e instanceof Error ? e.message : String(e)
    return { ok: false, status: 0, rawBody: `NETWORK_ERROR:${message}` }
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
    // Lido em stream contando bytes reais, abortando assim que ultrapassa
    // maxBytes -- nunca bufferiza o corpo inteiro antes de checar o limite
    // (achado real de revisão de segurança: `res.arrayBuffer()` direto
    // baixaria a resposta inteira em memória antes de rejeitar, mesma
    // classe de problema que `readBodyLimited` em meta-whatsapp-webhook/
    // index.ts já evita para o corpo do webhook). Quem controla o
    // conteúdo/tamanho da mídia é quem manda a mensagem pro número da
    // empresa -- endpoint sem autenticação prévia por trás do próprio
    // wamid, então o cap precisa agir cedo, não só no resultado final.
    const reader = res.body?.getReader()
    if (!reader) {
      return { ok: true, status: res.status, bytes: new Uint8Array(0) }
    }
    const chunks: Uint8Array[] = []
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel()
          return { ok: false, status: res.status, errorText: `mídia excede o limite de ${maxBytes} bytes` }
        }
        chunks.push(value)
      }
    }
    const merged = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    return { ok: true, status: res.status, bytes: merged }
  } catch (e) {
    return { ok: false, status: 0, errorText: e instanceof Error ? e.message : String(e) }
  }
}

// A Graph API deleta template por NOME, não por ID (diferente de
// metaGraphPost/metaGraphGet, que operam por ID de recurso) -- confirmado
// na documentação oficial de Message Templates da Meta. `path` já vem com
// a query string montada pelo chamador (mesmo padrão de metaGraphGet, que
// também não tem helper de query string estruturada).
export async function metaGraphDelete(path: string, accessToken: string): Promise<MetaGraphResult> {
  try {
    const res = await fetch(`${GRAPH_BASE}${path}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    const rawBody = await res.text()
    return { ok: res.ok, status: res.status, rawBody }
  } catch (e) {
    return { ok: false, status: 0, rawBody: e instanceof Error ? e.message : String(e) }
  }
}
