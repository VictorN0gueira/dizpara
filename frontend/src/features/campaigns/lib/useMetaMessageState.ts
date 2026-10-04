// src/features/campaigns/lib/useMetaMessageState.ts
//
// Estado unificado de "como esta campanha/passo vai mandar a mensagem Meta"
// -- modo (template/free/combined), template escolhido e seus bindings.
// Não substitui os useState de corpo/mídia/interativa já existentes em
// CampaignCreateModal.tsx (fora de escopo do Bloco 6b-1) -- só adiciona o
// conceito de modo+bindings por cima, que hoje não existe (era um binário
// implícito "tem template = isTemplateMode", sem noção de 'combined').
import { useState, useCallback } from 'react'
import { parseTemplateComponents } from '@/shared/lib/whatsappTemplate/parse'
import { defaultBindings, type TemplateBindings } from '@/shared/lib/whatsappTemplate/bindings'
import { resolveMessageMode, type MessageMode } from '@/shared/lib/whatsappTemplate/messageMode'
import type { DbWhatsAppTemplate } from '@/shared/types/database'

export interface MetaMessageState {
  mode: MessageMode
  template: DbWhatsAppTemplate | null
  bindings: TemplateBindings | undefined
}

export interface UseMetaMessageStateResult extends MetaMessageState {
  setMode: (mode: MessageMode) => void
  selectTemplate: (tpl: DbWhatsAppTemplate | null) => void
  updateBindings: (partial: Partial<TemplateBindings>) => void
}

export function useMetaMessageState(): UseMetaMessageStateResult {
  const [template, setTemplate] = useState<DbWhatsAppTemplate | null>(null)
  const [explicitMode, setExplicitMode] = useState<MessageMode | null>(null)
  const [bindings, setBindings] = useState<TemplateBindings | undefined>(undefined)

  const mode = resolveMessageMode(explicitMode, !!template)

  const selectTemplate = useCallback((tpl: DbWhatsAppTemplate | null) => {
    setTemplate(tpl)
    if (!tpl) {
      setExplicitMode(null)
      setBindings(undefined)
      return
    }
    const parsed = parseTemplateComponents(tpl.components as unknown[])
    setBindings(defaultBindings(parsed))
    // primeira escolha de template assume modo 'template' -- o usuário pode
    // trocar pra 'combined' depois via setMode, mantendo o template e os
    // bindings já preenchidos.
    setExplicitMode(prev => prev ?? 'template')
  }, [])

  const updateBindings = useCallback((partial: Partial<TemplateBindings>) => {
    setBindings(prev => prev ? { ...prev, ...partial } : (partial as TemplateBindings))
  }, [])

  return { mode, template, bindings, setMode: setExplicitMode, selectTemplate, updateBindings }
}
