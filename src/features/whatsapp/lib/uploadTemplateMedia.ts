// src/features/whatsapp/lib/uploadTemplateMedia.ts
//
// Upload direto pro bucket privado whatsapp-template-media (migration 533) --
// mesmo padrão já estabelecido em CampaignCreateModal.tsx (uploadCarouselImage
// + signCampaignMediaUrl): valida tamanho/MIME no client, sobe direto via
// client do Supabase Storage (sem Edge Function no meio), gera signed URL só
// pra exibir no preview local. O path (não a signed URL) é o que vai pro
// backend em media_assets -- o backend baixa o arquivo de novo no
// submit/edit pra gerar o header_handle da Meta (Bloco 4a).

import { supabase } from '@/shared/lib/supabase'

export type TemplateMediaFormat = 'IMAGE' | 'VIDEO' | 'DOCUMENT'

const MAX_SIZE_BYTES: Record<TemplateMediaFormat, number> = {
  IMAGE: 5 * 1024 * 1024, VIDEO: 16 * 1024 * 1024, DOCUMENT: 20 * 1024 * 1024,
}
// Bucket whatsapp-template-media NÃO inclui image/gif (diferente de
// campaign-media) -- confirmado na migration 533.
const ALLOWED_MIME: Record<TemplateMediaFormat, Set<string>> = {
  IMAGE: new Set(['image/jpeg', 'image/png', 'image/webp']),
  VIDEO: new Set(['video/mp4']),
  DOCUMENT: new Set(['application/pdf']),
}
const FORMAT_LABEL: Record<TemplateMediaFormat, string> = { IMAGE: 'imagem', VIDEO: 'vídeo', DOCUMENT: 'documento' }

export interface UploadedTemplateMedia {
  path: string
  previewUrl: string
}

export async function uploadTemplateMedia(orgId: string, file: File, format: TemplateMediaFormat, slot: string): Promise<UploadedTemplateMedia> {
  if (file.size > MAX_SIZE_BYTES[format]) {
    const maxMb = MAX_SIZE_BYTES[format] / 1024 / 1024
    throw new Error(`Arquivo muito grande (${(file.size / 1024 / 1024).toFixed(1)} MB). Máximo pra ${FORMAT_LABEL[format]}: ${maxMb} MB.`)
  }
  if (!ALLOWED_MIME[format].has(file.type)) {
    throw new Error(`Formato não suportado pra ${FORMAT_LABEL[format]}.`)
  }
  const ext = file.name.split('.').pop() ?? 'bin'
  const path = `${orgId}/${slot}-${Date.now()}.${ext}`
  const { error: uploadErr } = await supabase.storage.from('whatsapp-template-media').upload(path, file, { contentType: file.type, upsert: false })
  if (uploadErr) throw new Error(`Erro ao enviar arquivo: ${uploadErr.message}`)
  const { data, error: signErr } = await supabase.storage.from('whatsapp-template-media').createSignedUrl(path, 3600)
  if (signErr || !data?.signedUrl) throw new Error(`Erro ao gerar preview: ${signErr?.message ?? 'signedUrl ausente'}`)
  return { path, previewUrl: data.signedUrl }
}
