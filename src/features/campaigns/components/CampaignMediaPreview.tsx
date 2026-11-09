import { useState } from 'react'
import { DownloadSimple, FileText, ImageBroken, VideoCamera } from '@phosphor-icons/react'
import { safeFileLabel, safeHttpUrl } from '@/shared/lib/safeUrl'

interface CampaignMediaPreviewProps {
  /** `campaigns.media_url`, como gravado (dado do tenant: nada aqui é confiável). */
  url: string
  /** `campaigns.media_type`: image, video, audio ou document. */
  type: string | null
  /** true quando algum envio da campanha gravou o evento `media_dropped` (o guard recusou a mídia e a mensagem saiu só com o texto). */
  dropped: boolean
}

const DOWNLOAD_LINK =
  'flex items-center gap-1 text-xs text-brand-blue hover:underline font-medium flex-shrink-0 ml-2'

/** Aviso no lugar da mídia: não oferece "Baixar" para um endereço que o sistema não enviou nem consegue abrir. */
function MediaNotice({ title, children, filename }: { title: string; children: string; filename: string }) {
  return (
    <div
      role="status"
      className="max-w-sm rounded-xl border border-amber-300/60 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800/60 px-4 py-3 flex items-start gap-3"
    >
      <ImageBroken size={20} className="text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" weight="fill" />
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">{title}</p>
        <p className="text-xs text-amber-800 dark:text-amber-300/90">{children}</p>
        <p className="text-[11px] text-amber-700/80 dark:text-amber-400/70 truncate">Arquivo configurado: {filename}</p>
      </div>
    </div>
  )
}

/**
 * Mídia configurada na campanha, em "Mensagem enviada". Só desenha link ou prévia para http(s) (ver safeUrl.ts); o que o guard de
 * mídia descartou no envio aparece como aviso, não como se tivesse sido entregue.
 */
export function CampaignMediaPreview({ url, type, dropped }: CampaignMediaPreviewProps) {
  const [imageFailed, setImageFailed] = useState(false)
  const safe = safeHttpUrl(url)
  const filename = safeFileLabel(url)
  const kind = type ?? 'document'

  if (!safe) {
    return (
      <MediaNotice title="Endereço da mídia inválido" filename={filename}>
        Só links http e https são aceitos. Edite a campanha e informe um link público do arquivo.
      </MediaNotice>
    )
  }

  if (dropped) {
    return (
      <MediaNotice title="Mídia não enviada" filename={filename}>
        Em pelo menos um envio desta campanha o arquivo foi descartado (link que não é público, porta diferente de 80 e 443, usuário e
        senha no link, arquivo acima de 10 MB ou servidor que não devolveu o arquivo) e a mensagem seguiu só com o texto. O motivo está
        no histórico de eventos.
      </MediaNotice>
    )
  }

  if (kind === 'image' && !imageFailed) {
    return (
      <div className="rounded-xl overflow-hidden border bg-muted/20 inline-block max-w-sm">
        <img
          src={safe}
          alt="Mídia da campanha"
          loading="lazy"
          className="w-full object-cover max-h-72"
          onError={() => setImageFailed(true)}
        />
        <div className="px-3 py-2 flex items-center justify-between border-t">
          <span className="text-xs text-muted-foreground truncate max-w-[200px]">{filename}</span>
          <a href={safe} target="_blank" rel="noopener noreferrer" className={DOWNLOAD_LINK}>
            <DownloadSimple size={12} weight="bold" /> Baixar
          </a>
        </div>
      </div>
    )
  }

  if (kind === 'video') {
    return (
      <div className="rounded-xl overflow-hidden border bg-black max-w-sm">
        <video src={safe} controls className="w-full max-h-64 object-contain" />
        <div className="px-3 py-2 flex items-center justify-between bg-muted/20">
          <div className="flex items-center gap-2 min-w-0">
            <VideoCamera size={14} className="text-brand-blue flex-shrink-0" weight="fill" />
            <span className="text-xs text-muted-foreground truncate">{filename}</span>
          </div>
          <a href={safe} target="_blank" rel="noopener noreferrer" className={DOWNLOAD_LINK}>
            <DownloadSimple size={12} weight="bold" /> Baixar
          </a>
        </div>
      </div>
    )
  }

  // Documento, áudio, ou imagem cuja prévia não carregou: cartão com o nome e o link para abrir.
  const ext = filename.includes('.') ? filename.split('.').pop()!.toUpperCase() : 'DOC'
  return (
    <a
      href={safe}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-3 px-4 py-3 rounded-xl border bg-muted/20 hover:bg-muted/40 transition-colors group max-w-sm w-full"
    >
      <div className="w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0 bg-brand-blue/10">
        <FileText size={20} className="text-brand-blue" weight="fill" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium truncate group-hover:text-brand-blue transition-colors">{filename}</p>
        <p className="text-[11px] text-muted-foreground">
          {imageFailed ? 'Prévia indisponível · Clique para abrir' : `${ext} · Clique para abrir`}
        </p>
      </div>
      <DownloadSimple size={16} className="text-muted-foreground group-hover:text-brand-blue transition-colors flex-shrink-0" weight="bold" />
    </a>
  )
}
