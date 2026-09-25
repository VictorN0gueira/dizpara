// supabase/functions/_shared/whatsapp/template-send-media.ts
//
// Resolve mídia de header pra ENVIO (não confundir com
// template-media-resolve.ts, que resolve pra CRIAÇÃO/EDIÇÃO do template em
// si). O media id gerado aqui via uploadMediaViaPhoneEndpoint dura 30 dias,
// mas não há cache -- reenviamos o arquivo do Storage a cada disparo
// (decisão YAGNI, ver cabeçalho do plano do Bloco 6a). Carrossel fica de
// fora (mesma decisão de escopo de template-send.ts:buildTemplateSendComponents).
import { uploadMediaViaPhoneEndpoint } from './meta-media.ts'
import type { ParsedTemplate } from './template-types.ts'
import type { ResolvedMedia } from './template-send.ts'

const MIME_BY_FORMAT: Record<'IMAGE' | 'VIDEO' | 'DOCUMENT', string> = {
  IMAGE: 'image/png', VIDEO: 'video/mp4', DOCUMENT: 'application/pdf',
}

// deno-lint-ignore no-explicit-any
async function downloadMedia(supabase: any, path: string): Promise<Uint8Array<ArrayBuffer>> {
  const { data, error } = await supabase.storage.from('whatsapp-template-media').download(path)
  if (error || !data) throw new Error(`Falha ao baixar mídia do template (${path}): ${error?.message ?? 'sem dado'}`)
  const buf = await data.arrayBuffer()
  return new Uint8Array(buf)
}

export async function resolveSendTimeMedia(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  tpl: ParsedTemplate,
  mediaAssets: { header?: string },
  phoneNumberId: string,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ header?: ResolvedMedia }> {
  if (!tpl.header || tpl.header.format === 'TEXT') return {}
  const path = mediaAssets.header
  if (!path) throw new Error('Template com header de mídia mas sem media_assets.header gravado -- não deveria acontecer pra template já aprovado')
  const bytes = await downloadMedia(supabase, path)
  const upload = await uploadMediaViaPhoneEndpoint(phoneNumberId, accessToken, bytes, MIME_BY_FORMAT[tpl.header.format], fetchImpl)
  if (!upload.ok || !upload.mediaId) throw new Error(`Falha no upload de mídia pra envio: ${upload.rawError ?? 'sem media id'}`)
  return { header: { id: upload.mediaId } }
}
