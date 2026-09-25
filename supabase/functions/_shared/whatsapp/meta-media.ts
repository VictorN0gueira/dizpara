// supabase/functions/_shared/whatsapp/meta-media.ts
//
// Helpers de I/O pra upload de mídia na Graph API -- dois fluxos DISTINTOS
// confirmados ao vivo no Bloco 0 (docs/superpowers/specs/2026-09-23-meta-
// fase3-spikes.md):
//
// 1. resumableUpload: Resumable Upload API (/{APP_ID}/uploads ->
//    /upload:{id}) -- única forma de gerar o `header_handle` exigido na
//    CRIAÇÃO/EDIÇÃO de um template com header de mídia (S1). Usado pelo
//    Bloco 4 (estúdio de templates).
// 2. uploadMediaViaPhoneEndpoint: upload direto (/{phone_number_id}/media)
//    -- gera um media_id reutilizável por 30 dias, usado no ENVIO (de
//    template ou de mensagem livre) quando se prefere `id` em vez de
//    `link` (T2/F7 do Bloco 0). Usado pelo Bloco 6 (pipeline de envio).
//
// `fetchImpl` é injetável (mesmo padrão de whatsapp-deliver.ts) pra
// permitir teste sem rede real.

const GRAPH_BASE = 'https://graph.facebook.com/v21.0'

export interface MetaUploadResult {
  ok: boolean
  handle?: string // "h" devolvido pelo Resumable Upload -- vira example.header_handle
  mediaId?: string // "id" devolvido pelo /media -- vira image.id / video.id no envio
  rawError?: string
}

export async function resumableUpload(
  appId: string,
  accessToken: string,
  // Uint8Array<ArrayBuffer> (não o default genérico Uint8Array<ArrayBufferLike>)
  // -- BodyInit/BlobPart exigem um ArrayBuffer não-compartilhado; o parâmetro
  // sem essa anotação explícita perde essa garantia dentro da função e
  // `deno check` rejeita `body: file` mais abaixo (achado real ao rodar
  // `deno check`, TS2769/TS2322 -- TS 5.7+ tornou Uint8Array genérico).
  file: Uint8Array<ArrayBuffer>,
  fileName: string,
  fileType: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MetaUploadResult> {
  const startRes = await fetchImpl(
    `${GRAPH_BASE}/${appId}/uploads?file_name=${encodeURIComponent(fileName)}&file_length=${file.byteLength}&file_type=${encodeURIComponent(fileType)}`,
    { method: 'POST', headers: { Authorization: `Bearer ${accessToken}` } },
  )
  if (!startRes.ok) {
    return { ok: false, rawError: await startRes.text() }
  }
  const startBody = await startRes.json() as { id?: string }
  if (!startBody.id) {
    return { ok: false, rawError: 'Resposta do início de upload sem id de sessão' }
  }

  const uploadRes = await fetchImpl(`${GRAPH_BASE}/${startBody.id}`, {
    method: 'POST',
    headers: { Authorization: `OAuth ${accessToken}`, file_offset: '0' },
    body: file,
  })
  if (!uploadRes.ok) {
    return { ok: false, rawError: await uploadRes.text() }
  }
  const uploadBody = await uploadRes.json() as { h?: string }
  if (!uploadBody.h) {
    return { ok: false, rawError: 'Resposta do upload sem handle (h)' }
  }
  return { ok: true, handle: uploadBody.h }
}

export async function uploadMediaViaPhoneEndpoint(
  phoneNumberId: string,
  accessToken: string,
  // Ver comentário equivalente em resumableUpload acima.
  file: Uint8Array<ArrayBuffer>,
  mimeType: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MetaUploadResult> {
  const form = new FormData()
  form.append('messaging_product', 'whatsapp')
  form.append('type', mimeType)
  form.append('file', new Blob([file], { type: mimeType }))

  const res = await fetchImpl(`${GRAPH_BASE}/${phoneNumberId}/media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    body: form,
  })
  if (!res.ok) {
    return { ok: false, rawError: await res.text() }
  }
  const body = await res.json() as { id?: string }
  if (!body.id) {
    return { ok: false, rawError: 'Resposta do upload de mídia sem id' }
  }
  return { ok: true, mediaId: body.id }
}
