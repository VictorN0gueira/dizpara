// supabase/functions/_shared/whatsapp/template-media-resolve.ts
//
// Resolve mídia de um ParsedTemplate ANTES de submeter/editar pra Meta:
// baixa o arquivo já enviado pelo frontend pro bucket privado
// whatsapp-template-media (migration 533, path {org_id}/{arquivo}) e gera
// um header_handle FRESCO via Resumable Upload API
// (meta-media.ts:resumableUpload, Bloco 2b) -- nunca reaproveita um handle
// antigo (achado ao vivo do Bloco 0: editar header depois exige novo
// upload, o handle da Meta não é reutilizável entre submissões).
//
// Templates que já têm exampleHandle (ex.: edição que não mexeu na mídia)
// não tentam baixar/subir de novo -- só resolve o que está faltando.

import { resumableUpload } from './meta-media.ts'
import type { ParsedTemplate } from './template-types.ts'

const MIME_BY_FORMAT: Record<'IMAGE' | 'VIDEO' | 'DOCUMENT', string> = {
  IMAGE: 'image/png', VIDEO: 'video/mp4', DOCUMENT: 'application/pdf',
}

export interface TemplateMediaAssets {
  header?: string // path no bucket whatsapp-template-media, ex.: "org1/header-123.png"
  cards?: (string | null | undefined)[] // 1 por card do carrossel, mesma ordem de ParsedTemplate.cards
}

// deno-lint-ignore no-explicit-any
async function downloadMedia(supabase: any, path: string): Promise<Uint8Array<ArrayBuffer>> {
  const { data, error } = await supabase.storage.from('whatsapp-template-media').download(path)
  if (error || !data) throw new Error(`Falha ao baixar mídia (${path}): ${error?.message ?? 'sem dado'}`)
  const buf = await data.arrayBuffer()
  return new Uint8Array(buf)
}

// deno-lint-ignore no-explicit-any
export async function resolveTemplateMedia(
  supabase: any,
  parsed: ParsedTemplate,
  mediaAssets: TemplateMediaAssets,
  accessToken: string,
  appId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ParsedTemplate> {
  const result: ParsedTemplate = { ...parsed }

  if (result.header && result.header.format !== 'TEXT' && !result.header.exampleHandle) {
    const path = mediaAssets.header
    if (!path) throw new Error('Mídia do cabeçalho não enviada')
    const bytes = await downloadMedia(supabase, path)
    const upload = await resumableUpload(appId, accessToken, bytes, path.split('/').pop() ?? 'header', MIME_BY_FORMAT[result.header.format], fetchImpl)
    if (!upload.ok || !upload.handle) throw new Error(`Falha no upload de mídia do cabeçalho: ${upload.rawError ?? 'sem handle'}`)
    result.header = { ...result.header, exampleHandle: upload.handle }
  }

  if (result.isCarousel && result.cards.length > 0) {
    const cards = [...result.cards]
    for (let i = 0; i < cards.length; i++) {
      const card = cards[i]
      if (card.header && !card.header.exampleHandle) {
        const path = mediaAssets.cards?.[i]
        if (!path) throw new Error(`Mídia do card ${i + 1} não enviada`)
        const bytes = await downloadMedia(supabase, path)
        const upload = await resumableUpload(appId, accessToken, bytes, path.split('/').pop() ?? `card${i}`, MIME_BY_FORMAT[card.header.format], fetchImpl)
        if (!upload.ok || !upload.handle) throw new Error(`Falha no upload de mídia do card ${i + 1}: ${upload.rawError ?? 'sem handle'}`)
        cards[i] = { ...card, header: { ...card.header, exampleHandle: upload.handle } }
      }
    }
    result.cards = cards
  }

  return result
}
