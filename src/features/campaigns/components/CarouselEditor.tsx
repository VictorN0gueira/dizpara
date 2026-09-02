import { useRef, useState } from 'react'
import { Plus, Trash, Image as ImageIcon, ArrowUp, ArrowDown, CircleNotch, Rows, Link as LinkIcon, Copy, ChatCircleDots } from '@phosphor-icons/react'
import { INTERACTIVE_LIMITS, type InteractiveMessage, type CarouselCard, type UrlButton, type CopyButton, type ReplyButton } from '@/shared/lib/interactive/types'

type CardButton = UrlButton | CopyButton | ReplyButton

function codePointLength(s: string): number {
  return [...s].length
}

let genCounter = 0
function genReplyId(): string {
  genCounter += 1
  return `card_opt_${Date.now()}_${genCounter}`
}

function emptyCard(): CarouselCard {
  return { body: '', imageUrl: '', buttons: [] }
}

/**
 * Editor de carrossel (kind: 'carousel') — Fase 13 da feature de
 * interativas. Diferente do desenho original do plano (upload em lote via
 * Promise.all no submit da campanha, com risco de 409 por colisão de
 * `Date.now()`), o upload aqui é POR CARD e IMEDIATO — assim que o usuário
 * escolhe a imagem, ela já sobe e `card.imageUrl` já vira uma URL http(s)
 * real. Isso é necessário porque `validateInteractive` (Fase 3) exige
 * `imageUrl` válido pra bloquear salvar, e mídia da campanha nunca passa
 * por essa validação (é `null` até o submit) — mas a imagem do carrossel
 * PASSA. Upload imediato e independente por card também elimina de raiz o
 * risco de colisão de path em `Promise.all` (nunca há dois uploads
 * simultâneos do mesmo componente) e a necessidade de "abortar em falha
 * parcial" (cada card falha e recupera isoladamente — nunca há upload de
 * outro card pra desfazer).
 *
 * `onUploadImage` é injetado pelo chamador (CampaignCreateModal), que tem
 * acesso a `supabase`/`org` — o editor em si nunca importa Supabase,
 * seguindo o mesmo princípio de "periferia entra por slot" do resto do
 * composer.
 */
export function CarouselEditor({
  value,
  onChange,
  onUploadImage,
}: {
  value: InteractiveMessage
  onChange: (next: InteractiveMessage) => void
  onUploadImage: (file: File, cardIndex: number) => Promise<string>
}) {
  const cards = value.carousel?.cards ?? []
  const limits = INTERACTIVE_LIMITS.carousel
  const [uploadingIdx, setUploadingIdx] = useState<number | null>(null)
  const [uploadError, setUploadError] = useState<{ idx: number; message: string } | null>(null)
  const fileInputs = useRef<Record<number, HTMLInputElement | null>>({})

  function setCards(next: CarouselCard[]) {
    onChange({ ...value, carousel: { cards: next } })
  }

  function updateCard(idx: number, patch: Partial<CarouselCard>) {
    setCards(cards.map((c, i) => (i === idx ? { ...c, ...patch } : c)))
  }

  function addCard() {
    if (cards.length >= limits.maxCards) return
    setCards([...cards, emptyCard()])
  }

  function removeCard(idx: number) {
    if (cards.length <= limits.minCards) return
    setCards(cards.filter((_, i) => i !== idx))
  }

  function moveCard(idx: number, dir: -1 | 1) {
    const target = idx + dir
    if (target < 0 || target >= cards.length) return
    const next = [...cards]
    ;[next[idx], next[target]] = [next[target], next[idx]]
    setCards(next)
  }

  async function handleFileSelect(idx: number, file: File | undefined) {
    if (!file) return
    setUploadError(null)
    setUploadingIdx(idx)
    try {
      const url = await onUploadImage(file, idx)
      updateCard(idx, { imageUrl: url })
    } catch (err) {
      setUploadError({ idx, message: err instanceof Error ? err.message : 'Erro ao enviar imagem' })
    } finally {
      setUploadingIdx(null)
    }
  }

  function addButton(cardIdx: number) {
    const card = cards[cardIdx]
    if (card.buttons.length >= limits.maxButtonsPerCard) return
    const btn: CardButton = { kind: 'reply', label: 'Ver mais', id: genReplyId() }
    updateCard(cardIdx, { buttons: [...card.buttons, btn] })
  }

  function updateButton(cardIdx: number, btnIdx: number, patch: Partial<CardButton>) {
    const card = cards[cardIdx]
    const buttons = card.buttons.map((b, i) => (i === btnIdx ? ({ ...b, ...patch } as CardButton) : b))
    updateCard(cardIdx, { buttons })
  }

  function setButtonType(cardIdx: number, btnIdx: number, kind: CardButton['kind']) {
    const card = cards[cardIdx]
    const current = card.buttons[btnIdx]
    const next: CardButton = kind === 'url'
      ? { kind: 'url', label: current.label, url: '' }
      : kind === 'copy'
        ? { kind: 'copy', label: current.label, copyCode: '' }
        : { kind: 'reply', label: current.label, id: genReplyId() }
    updateCard(cardIdx, { buttons: card.buttons.map((b, i) => (i === btnIdx ? next : b)) })
  }

  function removeButton(cardIdx: number, btnIdx: number) {
    const card = cards[cardIdx]
    updateCard(cardIdx, { buttons: card.buttons.filter((_, i) => i !== btnIdx) })
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1.5">
          <Rows size={12} /> Cards ({cards.length}/{limits.maxCards})
        </p>
        {cards.length < limits.maxCards && (
          <button
            type="button"
            onClick={addCard}
            className="flex items-center gap-1 text-[11px] font-semibold text-brand-blue hover:text-brand-blue/80 transition-colors"
          >
            <Plus size={11} /> Adicionar card
          </button>
        )}
      </div>

      <div className="space-y-3">
        {cards.map((card, idx) => {
          const bodyLen = codePointLength(card.body)
          const footerLen = codePointLength(card.footer ?? '')
          const isUploading = uploadingIdx === idx
          return (
            <div key={idx} className="p-2.5 rounded-xl border bg-muted/20 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold text-muted-foreground">Card {idx + 1}</span>
                <div className="flex items-center gap-1">
                  <button type="button" disabled={idx === 0} onClick={() => moveCard(idx, -1)} className="p-1 rounded hover:bg-muted disabled:opacity-30 text-muted-foreground" title="Mover pra cima">
                    <ArrowUp size={12} />
                  </button>
                  <button type="button" disabled={idx === cards.length - 1} onClick={() => moveCard(idx, 1)} className="p-1 rounded hover:bg-muted disabled:opacity-30 text-muted-foreground" title="Mover pra baixo">
                    <ArrowDown size={12} />
                  </button>
                  {cards.length > limits.minCards && (
                    <button type="button" onClick={() => removeCard(idx)} className="p-1 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive" title="Remover card">
                      <Trash size={12} />
                    </button>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <input
                  ref={el => { fileInputs.current[idx] = el }}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={e => handleFileSelect(idx, e.target.files?.[0])}
                />
                <button
                  type="button"
                  onClick={() => fileInputs.current[idx]?.click()}
                  disabled={isUploading}
                  className="w-16 h-16 rounded-lg border-2 border-dashed border-border flex items-center justify-center overflow-hidden flex-shrink-0 hover:border-brand-blue/40 transition-colors disabled:opacity-60"
                >
                  {isUploading ? (
                    <CircleNotch size={18} className="animate-spin text-muted-foreground" />
                  ) : card.imageUrl ? (
                    <img src={card.imageUrl} alt="" className="w-full h-full object-cover" />
                  ) : (
                    <ImageIcon size={18} className="text-muted-foreground" />
                  )}
                </button>
                <div className="flex-1 min-w-0">
                  <textarea
                    value={card.body}
                    onChange={e => updateCard(idx, { body: e.target.value })}
                    placeholder="Texto do card"
                    rows={2}
                    className="w-full border border-input rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors resize-none"
                  />
                  <p className="text-[10px] text-muted-foreground text-right">{bodyLen}/{limits.cardBodyChars}</p>
                </div>
              </div>
              {uploadError?.idx === idx && (
                <p className="text-[10px] text-destructive">{uploadError.message}</p>
              )}

              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={card.footer ?? ''}
                  onChange={e => updateCard(idx, { footer: e.target.value || undefined })}
                  placeholder="Rodapé do card (opcional)"
                  className="flex-1 border border-input rounded-lg px-2.5 py-1.5 text-[11px] bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
                />
                <span className="text-[10px] text-muted-foreground flex-shrink-0">{footerLen}/{limits.cardFooterChars}</span>
              </div>

              <div className="space-y-1.5">
                {card.buttons.map((btn, bIdx) => (
                  <div key={bIdx} className="flex items-center gap-1.5">
                    <div className="flex rounded-lg border border-input overflow-hidden flex-shrink-0">
                      <button type="button" onClick={() => setButtonType(idx, bIdx, 'reply')} className={`px-1.5 py-1 text-[9px] font-semibold flex items-center gap-0.5 ${btn.kind === 'reply' ? 'bg-brand-blue text-white' : 'bg-background text-muted-foreground hover:bg-muted'}`}>
                        <ChatCircleDots size={9} />
                      </button>
                      <button type="button" onClick={() => setButtonType(idx, bIdx, 'url')} className={`px-1.5 py-1 text-[9px] font-semibold flex items-center gap-0.5 ${btn.kind === 'url' ? 'bg-brand-blue text-white' : 'bg-background text-muted-foreground hover:bg-muted'}`}>
                        <LinkIcon size={9} />
                      </button>
                      <button type="button" onClick={() => setButtonType(idx, bIdx, 'copy')} className={`px-1.5 py-1 text-[9px] font-semibold flex items-center gap-0.5 ${btn.kind === 'copy' ? 'bg-brand-blue text-white' : 'bg-background text-muted-foreground hover:bg-muted'}`}>
                        <Copy size={9} />
                      </button>
                    </div>
                    <input
                      type="text"
                      value={btn.label}
                      onChange={e => updateButton(idx, bIdx, { label: e.target.value })}
                      placeholder="Rótulo"
                      className="flex-1 border border-input rounded-lg px-2 py-1 text-[11px] bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
                    />
                    {btn.kind === 'url' && (
                      <input
                        type="text"
                        value={btn.url}
                        onChange={e => updateButton(idx, bIdx, { url: e.target.value })}
                        placeholder="https://..."
                        className="flex-1 border border-input rounded-lg px-2 py-1 text-[11px] bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
                      />
                    )}
                    {btn.kind === 'copy' && (
                      <input
                        type="text"
                        value={btn.copyCode}
                        onChange={e => updateButton(idx, bIdx, { copyCode: e.target.value })}
                        placeholder="Código"
                        className="flex-1 border border-input rounded-lg px-2 py-1 text-[11px] bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
                      />
                    )}
                    <button type="button" onClick={() => removeButton(idx, bIdx)} className="p-1 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive flex-shrink-0">
                      <Trash size={11} />
                    </button>
                  </div>
                ))}
                {card.buttons.length < limits.maxButtonsPerCard && (
                  <button type="button" onClick={() => addButton(idx)} className="flex items-center gap-1 text-[10px] font-semibold text-brand-blue hover:text-brand-blue/80 transition-colors">
                    <Plus size={9} /> Botão no card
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
