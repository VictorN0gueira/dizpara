import { useState, useCallback } from 'react'
import { createPortal } from 'react-dom'
import Cropper from 'react-easy-crop'
import type { Area } from 'react-easy-crop'
import { X, MagnifyingGlassMinus, MagnifyingGlassPlus, Check, CircleNotch } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'

const OUTPUT_SIZE = 400

// Recorta a área selecionada e devolve um JPEG quadrado 400x400
async function getCroppedBlob(imageSrc: string, crop: Area): Promise<Blob> {
  const image = new Image()
  image.src = imageSrc
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve()
    image.onerror = () => reject(new Error('Falha ao carregar imagem'))
  })

  const canvas = document.createElement('canvas')
  canvas.width = OUTPUT_SIZE
  canvas.height = OUTPUT_SIZE
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas não suportado neste navegador')

  ctx.drawImage(
    image,
    crop.x, crop.y, crop.width, crop.height,
    0, 0, OUTPUT_SIZE, OUTPUT_SIZE,
  )

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      b => b ? resolve(b) : reject(new Error('Falha ao gerar imagem')),
      'image/jpeg',
      0.9,
    )
  })
}

export function AvatarCropModal({ imageSrc, onCancel, onConfirm }: {
  imageSrc: string
  onCancel: () => void
  onConfirm: (blob: Blob) => void
}) {
  const [crop, setCrop] = useState({ x: 0, y: 0 })
  const [zoom, setZoom] = useState(1)
  const [areaPixels, setAreaPixels] = useState<Area | null>(null)
  const [processing, setProcessing] = useState(false)

  const onCropComplete = useCallback((_: Area, px: Area) => setAreaPixels(px), [])

  async function handleConfirm() {
    if (!areaPixels) return
    setProcessing(true)
    try {
      const blob = await getCroppedBlob(imageSrc, areaPixels)
      onConfirm(blob)
    } catch (err) {
      toast.error('Erro ao processar imagem: ' + (err instanceof Error ? err.message : 'Tente novamente.'))
      setProcessing(false)
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
        onClick={processing ? undefined : onCancel}
      />
      <div className="relative w-[calc(100%-2rem)] max-w-md bg-card rounded-3xl shadow-2xl overflow-hidden animate-scale-in">
        {/* Header */}
        <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b">
          <h3 className="font-bold">Ajustar foto</h3>
          <button
            onClick={onCancel}
            disabled={processing}
            className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground transition-colors disabled:opacity-40"
          >
            <X size={16} />
          </button>
        </div>

        {/* Área de recorte */}
        <div className="relative h-72 bg-zinc-900">
          <Cropper
            image={imageSrc}
            crop={crop}
            zoom={zoom}
            aspect={1}
            cropShape="round"
            showGrid={false}
            onCropChange={setCrop}
            onZoomChange={setZoom}
            onCropComplete={onCropComplete}
          />
        </div>

        {/* Controle de zoom */}
        <div className="flex items-center gap-3 px-6 pt-4">
          <button
            type="button"
            onClick={() => setZoom(z => Math.max(1, +(z - 0.2).toFixed(2)))}
            className="text-muted-foreground hover:text-foreground transition-colors"
          >
            <MagnifyingGlassMinus size={18} />
          </button>
          <input
            type="range"
            min={1}
            max={3}
            step={0.01}
            value={zoom}
            onChange={e => setZoom(Number(e.target.value))}
            className="flex-1 accent-brand-cyan h-2 cursor-pointer"
          />
          <button
            type="button"
            onClick={() => setZoom(z => Math.min(3, +(z + 0.2).toFixed(2)))}
            className="text-muted-foreground hover:text-foreground transition-colors"
          >
            <MagnifyingGlassPlus size={18} />
          </button>
        </div>
        <p className="px-6 pt-1.5 pb-1 text-[11px] text-muted-foreground">
          Arraste a imagem para reposicionar · use o controle para dar zoom
        </p>

        {/* Footer */}
        <div className="border-t px-6 py-4 flex justify-end gap-2">
          <Button variant="outline" onClick={onCancel} disabled={processing}>Cancelar</Button>
          <Button onClick={handleConfirm} disabled={processing || !areaPixels} className="btn-shimmer">
            {processing
              ? <CircleNotch size={14} className="animate-spin mr-1" />
              : <Check size={14} className="mr-1" />}
            Aplicar foto
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
