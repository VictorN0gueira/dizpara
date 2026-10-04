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
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Label } from '@/shared/ui/label'
import { Input } from '@/shared/ui/input'
import { ChatsCircle } from '@phosphor-icons/react'
import { INTERACTIVE_LIMITS } from '@/shared/lib/interactive/types'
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
import { coerceForProvider, type WhatsAppProvider } from '@/shared/lib/interactive/providers'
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
  // 'outside_24h_window' é exclusivo do canal Meta -- evaluateInteractiveGate
  // nunca devolve esse motivo (é 100% Evolution); os call sites pro Meta
  // passam este valor direto quando within24hSetWizard está vazio.
  gateReason?: 'ok' | 'warmup' | 'no_connection' | 'outside_24h_window'
  gateDayNumber?: number
  onUploadCarouselImage: (file: File, cardIndex: number) => Promise<string>
  /** Provider do WhatsApp desta campanha/step -- filtra o seletor
   * (InteractiveKindPicker, via getPickerKindsForProvider) e limpa um kind
   * que deixou de ser suportado ao trocar de conexão (ex.: PIX configurado
   * na Evolution, usuário troca o card/instância pra Meta -- ver efeito
   * abaixo). Default 'evolution' preserva o comportamento de sempre pra
   * quem não passa a prop. */
  provider?: WhatsAppProvider
}

export function InteractiveComposer({
  value,
  onChange,
  disabled,
  gateReason,
  gateDayNumber,
  onUploadCarouselImage,
  provider = 'evolution',
}: InteractiveComposerProps) {
  // Stash local -- guarda a forma anterior ao trocar de tipo no picker, pra
  // não perder conteúdo já preenchido se o usuário voltar pro tipo anterior.
  // Confirmado lendo migrate.ts: switchKind é puro (retorna {next, stash}
  // novos, nunca muta por referência), então basta repassar o stash anterior
  // e guardar o novo a cada chamada.
  const [stash, setStash] = useState<InteractiveStash>({})

  // Troca de conexão (Evolution <-> Meta) pode invalidar o tipo já
  // configurado -- nunca deixa "sumir calado" (mesmo princípio de
  // coerceForProvider, providers.ts): avisa via toast e limpa o campo em
  // vez de deixar uma config que o seletor nem mostra mais (InteractiveKindPicker
  // já escondeu o chip) e que o backend rejeitaria/degradaria no envio.
  // Roda de novo a cada edição de `value` também (não só troca de provider)
  // por simplicidade -- coerceForProvider é barato e idempotente (devolve o
  // mesmo value sem warning quando já é compatível), sem risco de loop (uma
  // vez que `value` vira null, a próxima chamada já não aciona o `if`).
  useEffect(() => {
    const { message, warning } = coerceForProvider(value, provider)
    if (warning) {
      toast.warning(warning)
      onChange(message)
    }
  }, [value, provider, onChange])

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
      {disabled && gateReason === 'outside_24h_window' && (
        <p className="text-[11px] text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/20 border border-amber-300/70 dark:border-amber-800/50 rounded-lg px-2.5 py-1.5">
          Nenhum lead selecionado está dentro da janela de 24h de conversa com este número — mensagem interativa livre só funciona nesse período. Fora dela, use um template aprovado.
        </p>
      )}

      <InteractiveKindPicker selected={value?.kind ?? null} onSelect={handleSelect} disabled={disabled} provider={provider} />

      {/* Achado real do dono (2026-10-02, captura de WhatsApp real em
          produção): reply/list/cta/pix fundem title+description num único
          texto via `*title*\n\ndescription` (achado do probe 2026-07-26) --
          a Evolution SEMPRE aplica esse template, mesmo com title vazio
          (string literal "**" visível, ou "undefined" antes do fix de
          interactive-build.ts). Esse campo nunca existiu em NENHUM editor
          (ButtonsEditor/ListEditor/CtaEditor/PixEditor) -- toda mensagem
          desses 4 tipos já enviada por este wizard tinha título ausente.
          Campo único aqui, compartilhado pelos 4 kinds que o usam. */}
      {!disabled && value && ['reply', 'list', 'cta', 'pix'].includes(value.kind) && (
        <div className="space-y-1">
          <Input
            value={value.title ?? ''}
            onChange={e => onChange({ ...value, title: e.target.value })}
            placeholder="Título (obrigatório — aparece em negrito no topo da mensagem)"
            maxLength={INTERACTIVE_LIMITS.titleChars}
          />
          {!value.title?.trim() && (
            <p className="text-[11px] text-destructive">Título é obrigatório para este tipo de mensagem.</p>
          )}
        </div>
      )}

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
