// src/features/campaigns/components/wizard/meta/InteractiveComposer.tsx
//
// Componente único de "Mensagem interativa (opcional)" -- substitui os 2
// blocos quase-duplicados que existiam em CampaignCreateModal.tsx (campanha
// simples, "Bloco A", linhas 3518-3575 antes desta task; por passo de
// sequência, "Bloco B", linhas 3004-3101 antes desta task). Corrige de
// carona um bug real: o bloco de sequência nunca tinha stash de verdade
// (sempre chamava switchKind(..., {})), perdendo o conteúdo do editor ao
// trocar de tipo -- o stash agora é interno a este componente, sempre
// presente pros 2 call sites (ver Bloco 6b-2, Task 1 do plano).
import { useState } from 'react'
import { Label } from '@/shared/ui/label'
import { ChatsCircle } from '@phosphor-icons/react'
import { InteractiveKindPicker } from '../../InteractiveKindPicker'
import { ButtonsEditor } from '../../ButtonsEditor'
import { ListEditor } from '../../ListEditor'
import { CtaEditor } from '../../CtaEditor'
import { PixEditor } from '../../PixEditor'
import { PollEditor } from '../../PollEditor'
import { LocationEditor } from '../../LocationEditor'
import { ContactEditor } from '../../ContactEditor'
import { CarouselEditor } from '../../CarouselEditor'
import { switchKind, type InteractiveStash } from '@/shared/lib/interactive/migrate'
import type { InteractiveMessage, InteractiveKind } from '@/shared/lib/interactive/types'

export interface InteractiveComposerProps {
  value: InteractiveMessage | null
  onChange: (next: InteractiveMessage | null) => void
  disabled?: boolean
  // 'ok' aceito pro tipo bater 1:1 com evaluateInteractiveGate(...).reason
  // (interactiveGate.ts) -- os 2 call sites (Task 2) repassam `gate?.reason`
  // direto, sem mapear 'ok' pra undefined antes. Só 'warmup'/'no_connection'
  // realmente renderizam algo abaixo; 'ok' nunca aparece de qualquer forma
  // porque os avisos só desenham quando `disabled` também é true.
  gateReason?: 'ok' | 'warmup' | 'no_connection'
  gateDayNumber?: number
  onUploadCarouselImage: (file: File, cardIndex: number) => Promise<string>
}

export function InteractiveComposer({
  value,
  onChange,
  disabled,
  gateReason,
  gateDayNumber,
  onUploadCarouselImage,
}: InteractiveComposerProps) {
  // Stash local -- guarda a forma anterior ao trocar de tipo no picker, pra
  // não perder conteúdo já preenchido se o usuário voltar pro tipo anterior.
  // Confirmado lendo migrate.ts: switchKind é puro (retorna {next, stash}
  // novos, nunca muta por referência), então basta repassar o stash anterior
  // e guardar o novo a cada chamada.
  const [stash, setStash] = useState<InteractiveStash>({})

  function handleSelect(kind: InteractiveKind | null) {
    if (kind === null) {
      if (value) {
        setStash(prev => ({ ...prev, [value.kind]: value }))
      }
      onChange(null)
      return
    }
    const { next, stash: nextStash } = switchKind(value, kind, stash)
    setStash(nextStash)
    onChange(next)
  }

  return (
    <div className="space-y-2.5 pt-1">
      <Label className="flex items-center gap-1.5">
        <ChatsCircle size={12} className="text-muted-foreground" />
        Mensagem interativa <span className="text-muted-foreground font-normal">(opcional)</span>
      </Label>

      {disabled && gateReason === 'warmup' && (
        <p className="text-[11px] text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/20 border border-amber-300/70 dark:border-amber-800/50 rounded-lg px-2.5 py-1.5">
          Botões e listas liberam quando o número terminar o aquecimento (dia {gateDayNumber} de 10).
        </p>
      )}
      {disabled && gateReason === 'no_connection' && (
        <p className="text-[11px] text-muted-foreground bg-muted/40 border border-dashed rounded-lg px-2.5 py-1.5">
          Selecione uma conexão WhatsApp conectada para liberar botões e listas.
        </p>
      )}

      <InteractiveKindPicker selected={value?.kind ?? null} onSelect={handleSelect} disabled={disabled} />

      {!disabled && value?.kind === 'reply' && <ButtonsEditor value={value} onChange={onChange} />}
      {!disabled && value?.kind === 'list' && <ListEditor value={value} onChange={onChange} />}
      {!disabled && value?.kind === 'cta' && <CtaEditor value={value} onChange={onChange} />}
      {!disabled && value?.kind === 'pix' && <PixEditor value={value} onChange={onChange} />}
      {!disabled && value?.kind === 'poll' && <PollEditor value={value} onChange={onChange} />}
      {!disabled && value?.kind === 'location' && <LocationEditor value={value} onChange={onChange} />}
      {!disabled && value?.kind === 'contact' && <ContactEditor value={value} onChange={onChange} />}
      {!disabled && value?.kind === 'carousel' && (
        <CarouselEditor value={value} onChange={onChange} onUploadImage={onUploadCarouselImage} />
      )}
    </div>
  )
}
