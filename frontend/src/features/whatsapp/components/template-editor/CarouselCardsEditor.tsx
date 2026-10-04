// src/features/whatsapp/components/template-editor/CarouselCardsEditor.tsx
//
// Botões de carrossel são SLOTS COMPARTILHADOS entre todos os cards -- a
// Meta exige que todo card tenha exatamente os mesmos tipos de botão, na
// mesma ordem (confirmado via documentação oficial, 2026-09-29). O tipo é
// decidido uma vez (seção "Botões do carrossel" abaixo) e replicado pra
// todos os cards via addCarouselButton/setCarouselButtonKind/
// removeCarouselButton (templateDraft.ts); texto e URL/telefone continuam
// editáveis individualmente por card (cada card tipicamente aponta pra uma
// oferta/produto diferente) via updateCard, que já existia.
import { useState } from 'react'
import { Plus, Trash, Image as ImageIcon, CircleNotch, Link as LinkIcon, Phone, ChatCircleDots } from '@phosphor-icons/react'
import { TEMPLATE_LIMITS } from '@/shared/lib/whatsappTemplate/limits'
import { uploadTemplateMedia } from '../../lib/uploadTemplateMedia'
import type { ParsedCard, ParsedButton } from '@/shared/lib/whatsappTemplate/types'

// COPY_CODE não é suportado pela Meta dentro de card de carrossel (só
// QUICK_REPLY/URL/PHONE_NUMBER) -- diferente do TemplateButtonsEditor
// (modo não-carrossel), que oferece os 4 tipos.
const CAROUSEL_BUTTON_KINDS: { kind: Exclude<ParsedButton['kind'], 'COPY_CODE'>; label: string; icon: typeof ChatCircleDots }[] = [
  { kind: 'QUICK_REPLY', label: 'Resposta rápida', icon: ChatCircleDots },
  { kind: 'URL', label: 'Link', icon: LinkIcon },
  { kind: 'PHONE_NUMBER', label: 'Telefone', icon: Phone },
]

function emptyButtonOfKind(kind: ParsedButton['kind']): ParsedButton {
  switch (kind) {
    case 'QUICK_REPLY': return { kind, text: 'Quero esta' }
    case 'URL': return { kind, text: 'Ver mais', url: 'https://', hasVariable: false }
    case 'PHONE_NUMBER': return { kind, text: 'Ligar', phoneNumber: '' }
    case 'COPY_CODE': return { kind, text: 'Copiar código', example: [''] }
  }
}

function updateCardButtonField(card: ParsedCard, buttonIndex: number, patch: Partial<ParsedButton>): ParsedCard {
  return { ...card, buttons: card.buttons.map((b, i) => i === buttonIndex ? { ...b, ...patch } as ParsedButton : b) }
}

export function CarouselCardsEditor({
  cards, previewUrls, orgId, disabled, onAddCard, onRemoveCard, onUpdateCard, onCardMediaUploaded,
  onAddCarouselButton, onRemoveCarouselButton,
}: {
  cards: ParsedCard[]
  previewUrls: (string | undefined)[]
  orgId: string
  disabled?: boolean
  onAddCard: () => void
  onRemoveCard: (index: number) => void
  onUpdateCard: (index: number, card: ParsedCard) => void
  onCardMediaUploaded: (index: number, path: string, previewUrl: string) => void
  onAddCarouselButton: (button: ParsedButton) => void
  onRemoveCarouselButton: (index: number) => void
}) {
  const [uploadingIdx, setUploadingIdx] = useState<number | null>(null)
  const [uploadError, setUploadError] = useState<{ idx: number; message: string } | null>(null)
  const lim = TEMPLATE_LIMITS.carousel
  // Slots de botão = os botões do PRIMEIRO card (todos os cards são
  // sincronizados, então qualquer um serviria de referência).
  const buttonSlots = cards[0]?.buttons ?? []
  const atButtonLimit = buttonSlots.length >= lim.maxButtonsPerCard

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
    <div className="space-y-3">
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <p className="text-[11px] font-semibold text-muted-foreground">Botões do carrossel ({buttonSlots.length}/{lim.maxButtonsPerCard})</p>
          {!atButtonLimit && !disabled && (
            <div className="flex gap-1">
              {CAROUSEL_BUTTON_KINDS.map(({ kind, label, icon: Icon }) => (
                <button key={kind} type="button" onClick={() => onAddCarouselButton(emptyButtonOfKind(kind))} className="flex items-center gap-1 text-[10px] font-semibold text-brand-blue hover:text-brand-blue/80 transition-colors px-1.5 py-0.5 rounded-md border border-brand-blue/20">
                  <Icon size={10} /> {label}
                </button>
              ))}
            </div>
          )}
        </div>
        <p className="text-[10px] text-muted-foreground">
          O tipo de cada botão é o mesmo em todos os cards (exigência da Meta) -- o texto e o link/telefone podem ser diferentes por card, editados abaixo.
        </p>
        {buttonSlots.length > 0 && (
          <div className="space-y-1">
            {buttonSlots.map((b, bi) => {
              const meta = CAROUSEL_BUTTON_KINDS.find(k => k.kind === b.kind)
              const Icon = meta?.icon ?? ChatCircleDots
              return (
                <div key={bi} className="flex items-center gap-2 px-2 py-1 rounded-lg border bg-muted/20 text-[11px]">
                  <Icon size={12} className="text-muted-foreground flex-shrink-0" />
                  <span className="flex-1">{meta?.label ?? b.kind}</span>
                  {!disabled && (
                    <button type="button" onClick={() => onRemoveCarouselButton(bi)} className="p-1 text-muted-foreground hover:text-destructive" title="Remover botão de todos os cards">
                      <Trash size={11} />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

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

              <textarea
                value={card.body} disabled={disabled} rows={2}
                onChange={e => onUpdateCard(idx, { ...card, body: e.target.value })}
                placeholder="Texto do card"
                className={`w-full border rounded-lg px-2 py-1 text-[11px] bg-background resize-none focus:outline-none focus:ring-2 ${bodyOverLimit ? 'border-destructive' : 'border-input focus:ring-brand-blue/30'}`}
              />
              <p className={`text-[9px] text-right ${bodyOverLimit ? 'text-destructive' : 'text-muted-foreground'}`}>{card.body.length}/{lim.cardBodyChars}</p>

              {card.buttons.length > 0 && (
                <div className="space-y-1">
                  {card.buttons.map((b, bi) => (
                    <div key={bi} className="flex items-center gap-1">
                      <input
                        type="text" value={b.text} disabled={disabled}
                        onChange={e => onUpdateCard(idx, updateCardButtonField(card, bi, { text: e.target.value }))}
                        className="flex-1 border rounded-md px-1.5 py-1 text-[10px] bg-background"
                        placeholder="Texto do botão"
                      />
                      {b.kind === 'URL' && (
                        <input
                          type="text" value={b.url} disabled={disabled}
                          onChange={e => onUpdateCard(idx, updateCardButtonField(card, bi, { url: e.target.value }))}
                          className="flex-1 border rounded-md px-1.5 py-1 text-[10px] bg-background"
                          placeholder="URL"
                        />
                      )}
                      {b.kind === 'PHONE_NUMBER' && (
                        <input
                          type="text" value={b.phoneNumber} disabled={disabled}
                          onChange={e => onUpdateCard(idx, updateCardButtonField(card, bi, { phoneNumber: e.target.value }))}
                          className="flex-1 border rounded-md px-1.5 py-1 text-[10px] bg-background"
                          placeholder="+5581999999999"
                        />
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
