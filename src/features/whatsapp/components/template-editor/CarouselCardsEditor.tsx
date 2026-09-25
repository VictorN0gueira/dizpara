// src/features/whatsapp/components/template-editor/CarouselCardsEditor.tsx
import { useState } from 'react'
import { Plus, Trash, Image as ImageIcon, CircleNotch } from '@phosphor-icons/react'
import { TEMPLATE_LIMITS } from '@/shared/lib/whatsappTemplate/limits'
import { uploadTemplateMedia } from '../../lib/uploadTemplateMedia'
import type { ParsedCard, ParsedButton } from '@/shared/lib/whatsappTemplate/types'

function emptyCardButton(): ParsedButton {
  return { kind: 'QUICK_REPLY', text: 'Quero esta' }
}

export function CarouselCardsEditor({
  cards, previewUrls, orgId, disabled, onAddCard, onRemoveCard, onUpdateCard, onCardMediaUploaded,
}: {
  cards: ParsedCard[]
  previewUrls: (string | undefined)[]
  orgId: string
  disabled?: boolean
  onAddCard: () => void
  onRemoveCard: (index: number) => void
  onUpdateCard: (index: number, card: ParsedCard) => void
  onCardMediaUploaded: (index: number, path: string, previewUrl: string) => void
}) {
  const [uploadingIdx, setUploadingIdx] = useState<number | null>(null)
  const [uploadError, setUploadError] = useState<{ idx: number; message: string } | null>(null)
  const lim = TEMPLATE_LIMITS.carousel

  async function handleFile(idx: number, file: File | undefined) {
    if (!file) return
    setUploadError(null)
    setUploadingIdx(idx)
    try {
      const result = await uploadTemplateMedia(orgId, file, 'IMAGE', `card-${idx}`)
      onCardMediaUploaded(idx, result.path, result.previewUrl)
    } catch (err) {
      setUploadError({ idx, message: err instanceof Error ? err.message : 'Erro ao enviar imagem' })
    } finally {
      setUploadingIdx(null)
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-[11px] font-semibold text-muted-foreground">Cards do carrossel ({cards.length}/{lim.maxCards})</p>
        {cards.length < lim.maxCards && !disabled && (
          <button type="button" onClick={onAddCard} className="flex items-center gap-1 text-[11px] font-semibold text-brand-blue hover:text-brand-blue/80">
            <Plus size={11} /> Adicionar card
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {cards.map((card, idx) => {
          const bodyOverLimit = card.body.length > lim.cardBodyChars
          const buttons = card.buttons
          return (
            <div key={idx} className="p-2.5 rounded-xl border bg-muted/20 space-y-2">
              <div className="flex items-center gap-2">
                <input type="file" id={`card-media-${idx}`} className="hidden" accept="image/jpeg,image/png,image/webp" onChange={e => handleFile(idx, e.target.files?.[0])} />
                <label htmlFor={`card-media-${idx}`} className="w-14 h-14 rounded-lg border-2 border-dashed border-border flex items-center justify-center overflow-hidden flex-shrink-0 cursor-pointer hover:border-brand-blue/40">
                  {uploadingIdx === idx ? <CircleNotch size={16} className="animate-spin text-muted-foreground" />
                    : previewUrls[idx] ? <img src={previewUrls[idx]} alt="" className="w-full h-full object-cover" />
                    : <ImageIcon size={16} className="text-muted-foreground" />}
                </label>
                <p className="text-[10px] text-muted-foreground flex-1">Imagem obrigatória (JPEG/PNG/WebP, até 5 MB)</p>
                {cards.length > lim.minCards && !disabled && (
                  <button type="button" onClick={() => onRemoveCard(idx)} className="p-1 rounded-md hover:bg-destructive/10 text-muted-foreground hover:text-destructive" title="Remover card">
                    <Trash size={13} />
                  </button>
                )}
              </div>
              {uploadError?.idx === idx && <p className="text-[10px] text-destructive">{uploadError.message}</p>}

              <div className="flex items-center gap-1.5">
                <textarea
                  value={card.body} disabled={disabled} rows={2}
                  onChange={e => onUpdateCard(idx, { ...card, body: e.target.value })}
                  placeholder="Texto do card"
                  className={`flex-1 border rounded-lg px-2 py-1 text-[11px] bg-background resize-none focus:outline-none focus:ring-2 ${bodyOverLimit ? 'border-destructive' : 'border-input focus:ring-brand-blue/30'}`}
                />
              </div>
              <p className={`text-[9px] text-right ${bodyOverLimit ? 'text-destructive' : 'text-muted-foreground'}`}>{card.body.length}/{lim.cardBodyChars}</p>

              <div className="space-y-1">
                {buttons.map((b, bi) => (
                  <div key={bi} className="flex items-center gap-1">
                    <input
                      type="text" value={b.text} disabled={disabled}
                      onChange={e => onUpdateCard(idx, { ...card, buttons: buttons.map((bb, i) => i === bi ? { ...bb, text: e.target.value } as ParsedButton : bb) })}
                      className="flex-1 border rounded-md px-1.5 py-1 text-[10px] bg-background"
                      placeholder="Texto do botão"
                    />
                    {b.kind === 'URL' && (
                      <input
                        type="text" value={b.url} disabled={disabled}
                        onChange={e => onUpdateCard(idx, { ...card, buttons: buttons.map((bb, i) => i === bi && bb.kind === 'URL' ? { ...bb, url: e.target.value } : bb) })}
                        className="flex-1 border rounded-md px-1.5 py-1 text-[10px] bg-background"
                        placeholder="URL"
                      />
                    )}
                    {!disabled && (
                      <button type="button" onClick={() => onUpdateCard(idx, { ...card, buttons: buttons.filter((_, i) => i !== bi) })} className="p-1 text-muted-foreground hover:text-destructive">
                        <Trash size={11} />
                      </button>
                    )}
                  </div>
                ))}
                {buttons.length < lim.maxButtonsPerCard && !disabled && (
                  <button type="button" onClick={() => onUpdateCard(idx, { ...card, buttons: [...buttons, emptyCardButton()] })} className="text-[10px] text-brand-blue font-semibold flex items-center gap-1">
                    <Plus size={9} /> Botão
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
