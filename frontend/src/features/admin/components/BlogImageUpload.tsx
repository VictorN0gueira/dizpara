import { useRef, useState } from 'react'
import { X, CircleNotch } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { supabase } from '@/shared/lib/supabase'
import { Input } from '@/shared/ui/input'
import { Button } from '@/shared/ui/button'

const MAX_IMAGE_SIZE = 10 * 1024 * 1024 // 10 MB — mesmo limite do bucket blog-media (migration 465)
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp']
const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
}

export async function uploadBlogImage(file: File): Promise<string> {
  if (file.size > MAX_IMAGE_SIZE) {
    throw new Error(`Arquivo muito grande (${(file.size / 1024 / 1024).toFixed(1)} MB). Máximo: 10 MB.`)
  }
  if (!ALLOWED_TYPES.includes(file.type)) {
    throw new Error('Formato não suportado. Use JPEG, PNG, GIF ou WebP.')
  }
  // Extensão derivada do MIME já validado acima (allowlist fixa), nunca de
  // file.name — um File pode ser construído em JS com qualquer nome
  // (ex.: contendo "/"), o que poderia produzir uma key de storage com
  // path traversal se a extensão viesse dali.
  const path = `${crypto.randomUUID()}.${EXT_BY_MIME[file.type]}`
  const { error: uploadErr } = await supabase.storage
    .from('blog-media')
    .upload(path, file, { contentType: file.type, upsert: false })
  if (uploadErr) throw new Error(`Erro ao enviar imagem: ${uploadErr.message}`)
  const { data } = supabase.storage.from('blog-media').getPublicUrl(path)
  return data.publicUrl
}

// Campo de imagem com 2 caminhos: enviar arquivo (upload real pro bucket
// público blog-media) ou colar um link externo já pronto — mesmo padrão de
// "upload ou link" já usado nos anexos de template de campanha
// (AdminCampaigns.tsx), adaptado pra bucket público (getPublicUrl em vez de
// createSignedUrl, já que qualquer visitante do blog precisa ver a imagem).
export function BlogImageUpload({ value, onChange, label = 'Imagem' }: {
  value: string
  onChange: (url: string) => void
  label?: string
}) {
  const [uploading, setUploading] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  async function handleFile(file: File) {
    setUploading(true)
    try {
      const url = await uploadBlogImage(file)
      onChange(url)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao enviar imagem')
    } finally {
      setUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  return (
    <div className="space-y-1">
      <label className="text-xs font-semibold">{label}</label>
      <div className="flex gap-2">
        <Input
          value={value}
          onChange={e => onChange(e.target.value)}
          placeholder="Cole um link ou envie um arquivo"
          className="flex-1"
          disabled={uploading}
        />
        <input
          ref={fileInputRef}
          type="file"
          accept={ALLOWED_TYPES.join(',')}
          className="hidden"
          onChange={e => {
            const file = e.target.files?.[0]
            if (file) handleFile(file)
          }}
        />
        <Button type="button" variant="outline" disabled={uploading} onClick={() => fileInputRef.current?.click()}>
          {uploading ? <CircleNotch size={14} className="animate-spin" /> : 'Enviar arquivo'}
        </Button>
        {value && (
          <Button type="button" variant="ghost" onClick={() => onChange('')} title="Remover imagem">
            <X size={12} />
          </Button>
        )}
      </div>
      {value && (
        <img src={value} alt="" className="mt-2 max-h-32 rounded-lg border object-cover" />
      )}
    </div>
  )
}
