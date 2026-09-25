// src/features/whatsapp/components/template-editor/HeaderEditor.tsx
import { useState } from 'react'
import { Image as ImageIcon, VideoCamera, FileText, X, CircleNotch } from '@phosphor-icons/react'
import { CustomSelect } from '@/shared/ui/custom-select'
import { TEMPLATE_LIMITS } from '@/shared/lib/whatsappTemplate/limits'
import { uploadTemplateMedia, type TemplateMediaFormat } from '../../lib/uploadTemplateMedia'
import type { ParsedTemplate } from '@/shared/lib/whatsappTemplate/types'

type HeaderValue = ParsedTemplate['header']

const FORMAT_OPTIONS = [
  { value: 'none', label: 'Sem cabeçalho' },
  { value: 'TEXT', label: 'Texto' },
  { value: 'IMAGE', label: 'Imagem' },
  { value: 'VIDEO', label: 'Vídeo' },
  { value: 'DOCUMENT', label: 'Documento (PDF)' },
]

export function HeaderEditor({
  value, previewUrl, orgId, disabled, onFormatChange, onTextChange, onMediaUploaded,
}: {
  value: HeaderValue
  previewUrl?: string
  orgId: string
  disabled?: boolean
  onFormatChange: (format: 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT' | null) => void
  onTextChange: (text: string, hasVariable: boolean) => void
  onMediaUploaded: (path: string, previewUrl: string) => void
}) {
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const format = value?.format ?? 'none'

  async function handleFile(file: File | undefined) {
    if (!file || !value || value.format === 'TEXT') return
    setError(null)
    setUploading(true)
    try {
      const result = await uploadTemplateMedia(orgId, file, value.format as TemplateMediaFormat, 'header')
      onMediaUploaded(result.path, result.previewUrl)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao enviar arquivo')
    } finally {
      setUploading(false)
    }
  }

  return (
    <div className="space-y-1.5">
      <label className="text-xs font-semibold">Cabeçalho (opcional)</label>
      <CustomSelect
        value={format}
        onValueChange={v => onFormatChange(v === 'none' ? null : (v as 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT'))}
        options={FORMAT_OPTIONS}
        disabled={disabled}
      />

      {value?.format === 'TEXT' && (
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={value.text}
            onChange={e => onTextChange(e.target.value, /\{\{1\}\}/.test(e.target.value))}
            maxLength={TEMPLATE_LIMITS.header.textChars}
            placeholder="Ex: Confirmação de {{1}}"
            disabled={disabled}
            className="flex-1 border rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
          />
          <span className="text-[10px] text-muted-foreground flex-shrink-0">{value.text.length}/{TEMPLATE_LIMITS.header.textChars}</span>
        </div>
      )}

      {value && value.format !== 'TEXT' && (
        <div className="flex items-center gap-2">
          <input type="file" id="header-media-input" className="hidden" accept={value.format === 'IMAGE' ? 'image/jpeg,image/png,image/webp' : value.format === 'VIDEO' ? 'video/mp4' : 'application/pdf'} onChange={e => handleFile(e.target.files?.[0])} />
          <label
            htmlFor="header-media-input"
            className="w-16 h-16 rounded-lg border-2 border-dashed border-border flex items-center justify-center overflow-hidden flex-shrink-0 cursor-pointer hover:border-brand-blue/40 transition-colors"
          >
            {uploading ? <CircleNotch size={18} className="animate-spin text-muted-foreground" />
              : previewUrl ? (value.format === 'IMAGE' ? <img src={previewUrl} alt="" className="w-full h-full object-cover" /> : <FileText size={18} className="text-muted-foreground" />)
              : value.format === 'IMAGE' ? <ImageIcon size={18} className="text-muted-foreground" />
              : value.format === 'VIDEO' ? <VideoCamera size={18} className="text-muted-foreground" />
              : <FileText size={18} className="text-muted-foreground" />}
          </label>
          <p className="text-[10px] text-muted-foreground">
            {value.format === 'IMAGE' && 'JPEG/PNG/WebP, até 5 MB'}
            {value.format === 'VIDEO' && 'MP4, até 16 MB'}
            {value.format === 'DOCUMENT' && 'PDF, até 20 MB'}
          </p>
        </div>
      )}
      {error && <p className="text-[10px] text-destructive flex items-center gap-1"><X size={10} /> {error}</p>}
    </div>
  )
}
