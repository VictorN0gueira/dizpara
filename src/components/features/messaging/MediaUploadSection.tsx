import { Paperclip, Image, FileText, VideoCamera, X } from '@phosphor-icons/react'
import { Label } from '@/components/ui/label'

// ── Media upload section ──────────────────────────────────────────────────────
// Extraído verbatim de CampaignCreateModal.tsx (Fase 9 da feature de
// interativas) — zero mudança de comportamento.
export function MediaUploadSection({
  mediaFile,
  mediaPreviewUrl,
  mediaType,
  onSelect,
  onRemove,
  fileInputRef,
}: {
  mediaFile: File | null
  mediaPreviewUrl: string | null
  mediaType: string | null
  onSelect: (e: React.ChangeEvent<HTMLInputElement>) => void
  onRemove: () => void
  fileInputRef: React.RefObject<HTMLInputElement>
}) {
  return (
    <div className="space-y-1.5">
      <Label className="flex items-center gap-1.5">
        <Paperclip size={12} className="text-muted-foreground" />
        Mídia anexada <span className="text-muted-foreground font-normal">(opcional)</span>
      </Label>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,video/mp4,video/quicktime,application/pdf,.doc,.docx"
        className="hidden"
        onChange={onSelect}
      />

      {!mediaFile ? (
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="w-full border-2 border-dashed border-border rounded-xl p-4 flex flex-col items-center gap-2 text-muted-foreground hover:border-brand-blue/40 hover:bg-brand-blue/3 transition-all group"
        >
          <div className="flex gap-3">
            <Image size={20} className="opacity-50 group-hover:opacity-80 group-hover:text-brand-blue transition-all" weight="duotone" />
            <FileText size={20} className="opacity-50 group-hover:opacity-80 group-hover:text-brand-blue transition-all" weight="duotone" />
            <VideoCamera size={20} className="opacity-50 group-hover:opacity-80 group-hover:text-brand-blue transition-all" weight="duotone" />
          </div>
          <div className="text-center">
            <p className="text-xs font-medium group-hover:text-brand-blue transition-colors">Clique para anexar arquivo</p>
            <p className="text-[10px] mt-0.5">Imagem, vídeo, PDF ou documento · Máx 50 MB</p>
          </div>
        </button>
      ) : (
        <div className="flex items-center gap-3 p-3 rounded-xl border bg-muted/30">
          {/* Thumbnail / icon */}
          <div className="w-12 h-12 rounded-lg overflow-hidden flex-shrink-0 flex items-center justify-center border bg-muted">
            {mediaPreviewUrl && mediaType === 'image' ? (
              <img src={mediaPreviewUrl} alt="" className="w-full h-full object-cover" />
            ) : mediaType === 'video' ? (
              <VideoCamera size={20} className="text-brand-blue" weight="fill" />
            ) : (
              <FileText size={20} className="text-brand-blue" weight="fill" />
            )}
          </div>

          {/* Info */}
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium truncate">{mediaFile.name}</p>
            <p className="text-[11px] text-muted-foreground">
              {(mediaFile.size / 1024 / 1024).toFixed(1)} MB · {
                mediaType === 'image' ? 'Imagem' :
                mediaType === 'video' ? 'Vídeo' :
                'Documento'
              }
            </p>
          </div>

          {/* Actions */}
          <div className="flex gap-1.5 flex-shrink-0">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="text-[11px] text-brand-blue hover:underline font-medium"
            >
              Trocar
            </button>
            <button
              type="button"
              onClick={onRemove}
              className="p-1 rounded-lg hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
