// src/features/campaigns/components/preview/useTemplateMediaPreviewUrls.ts
//
// Achado real (2026-09-30): fromTemplate() usa card.header.exampleHandle
// como fallback de URL de imagem quando nenhum override é passado -- mas
// pra um template JÁ APROVADO, exampleHandle é o HANDLE OPACO da Resumable
// Upload API da Meta (formato "4:<base64>:<mime>:<assinatura>:e:<expiry>:
// <app_id>:<waba_id>:<sig>"), nunca uma URL de imagem carregável no
// navegador -- só o editor (TemplateEditorModal) tinha preview funcionando,
// porque usa a signed URL gerada NA HORA do upload (headerPreviewUrl/
// cardsPreviewUrls, estado React efêmero). CampaignDetail/CampaignCreateModal
// nunca geravam essa signed URL de novo a partir do path persistido em
// media_assets, então sempre caíam no handle opaco -- ícone de imagem
// quebrada em produção, reportado ao vivo pelo usuário.
//
// Este hook resolve os paths do bucket privado whatsapp-template-media
// (mesmo bucket, mesmo padrão de createSignedUrl de uploadTemplateMedia.ts)
// de volta em signed URLs válidas por 1h, com cache de 30min (o PATH não
// muda entre re-renders, só a URL assinada expira).

import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'

export interface TemplateMediaPreviewUrls {
  headerUrl?: string
  cardsUrls?: (string | undefined)[]
}

export function extractPaths(mediaAssets: Record<string, unknown> | null | undefined): { header?: string; cards?: (string | undefined)[] } {
  const header = typeof mediaAssets?.header === 'string' ? mediaAssets.header : undefined
  const cards = Array.isArray(mediaAssets?.cards)
    ? (mediaAssets.cards as unknown[]).map(c => typeof c === 'string' ? c : undefined)
    : undefined
  return { header, cards }
}

export function useTemplateMediaPreviewUrls(mediaAssets: Record<string, unknown> | null | undefined): TemplateMediaPreviewUrls {
  const { header, cards } = extractPaths(mediaAssets)
  const allPaths = [header, ...(cards ?? [])].filter((p): p is string => !!p)

  const { data } = useQuery({
    queryKey: ['template-media-preview-urls', ...allPaths],
    queryFn: async (): Promise<TemplateMediaPreviewUrls> => {
      const results = await Promise.all(
        allPaths.map(p => supabase.storage.from('whatsapp-template-media').createSignedUrl(p, 3600)),
      )
      const urlByPath = new Map(allPaths.map((p, i) => [p, results[i].data?.signedUrl]))
      return {
        headerUrl: header ? urlByPath.get(header) : undefined,
        cardsUrls: cards?.map(p => p ? urlByPath.get(p) : undefined),
      }
    },
    enabled: allPaths.length > 0,
    staleTime: 30 * 60 * 1000,
  })

  return data ?? {}
}
