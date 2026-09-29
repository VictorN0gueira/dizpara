// supabase/functions/_shared/whatsapp/template-bindings.ts
//
// TemplateBindings v1 -- como cada slot dinâmico de um template (variável
// do body, mídia do header, sufixo de URL de botão, código de cupom, card
// de carrossel) é preenchido num envio real: valor fixo, campo do lead, ou
// mídia própria do template. Ver seção "Arquitetura" do plano macro da
// Fase 3 pro contrato completo.

import { interpolateVars, type MessageVarsLead } from '../message-vars.ts'
import type { ParsedTemplate } from './template-types.ts'

export type BindingSource = 'lead' | 'fixed' | 'template_default' | 'storage'

export interface LeadBinding { src: 'lead'; field: 'nome' | 'email' | 'telefone' | 'cidade' | 'empresa'; fallback?: string }
export interface FixedBinding { src: 'fixed'; value: string }
export interface TemplateDefaultMediaBinding { src: 'template_default' }
export interface StorageMediaBinding { src: 'storage'; path: string; mime: string }

export type BodyBinding = LeadBinding | FixedBinding
export type MediaBinding = TemplateDefaultMediaBinding | StorageMediaBinding | LeadBinding | FixedBinding

export interface ButtonBinding {
  type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER' | 'COPY_CODE'
  intent?: string // só QUICK_REPLY -- ver dzp1.<idx>.<intent> no Bloco 7
  suffix?: BodyBinding // só URL com variável no fim
  coupon?: BodyBinding // só COPY_CODE
}

export interface CardBindings {
  header?: MediaBinding
  body?: Record<string, BodyBinding>
  buttons?: Record<string, ButtonBinding>
}

export interface TemplateBindings {
  v: 1
  body?: Record<string, BodyBinding> // chave = "1","2"... (POSITIONAL) ou nome da variável (NAMED)
  header?: { text?: BodyBinding; media?: MediaBinding }
  buttons?: Record<string, ButtonBinding> // chave = índice do botão na Meta ("0","1"...)
  cards?: CardBindings[] // carrossel -- 1 entrada por card, na mesma ordem de ParsedTemplate.cards
}

// ---------------------------------------------------------------------------
// Slots -- o que PRECISA ser preenchido pra este template, derivado do
// modelo parseado (usado pelo formulário do wizard, Bloco 6, pra saber
// quantos campos desenhar).
// ---------------------------------------------------------------------------

export interface BindingSlot {
  path: string // ex.: "body.1", "header.media", "buttons.2.suffix", "cards.0.header"
  label: string
  kind: 'body_text' | 'header_media' | 'header_text' | 'button_url_suffix' | 'button_coupon' | 'button_intent'
}

export function deriveBindingSlots(tpl: ParsedTemplate): BindingSlot[] {
  const slots: BindingSlot[] = []

  const bodyVarNames = Object.keys(tpl.bodyNamedExample).length > 0
    ? Object.keys(tpl.bodyNamedExample)
    : (tpl.body.match(/\{\{(\d+)\}\}/g) ?? []).map(m => m.replace(/\D/g, ''))
  for (const name of bodyVarNames) {
    slots.push({ path: `body.${name}`, label: `Variável {{${name}}} do corpo`, kind: 'body_text' })
  }

  if (tpl.header?.format === 'TEXT' && tpl.header.hasVariable) {
    slots.push({ path: 'header.text', label: 'Variável do cabeçalho', kind: 'header_text' })
  } else if (tpl.header && tpl.header.format !== 'TEXT') {
    slots.push({ path: 'header.media', label: 'Mídia do cabeçalho', kind: 'header_media' })
  }

  tpl.buttons.forEach((b, i) => {
    if (b.kind === 'URL' && b.hasVariable) slots.push({ path: `buttons.${i}.suffix`, label: `Link dinâmico do botão "${b.text}"`, kind: 'button_url_suffix' })
    if (b.kind === 'COPY_CODE') slots.push({ path: `buttons.${i}.coupon`, label: `Código do botão "${b.text}"`, kind: 'button_coupon' })
    if (b.kind === 'QUICK_REPLY') slots.push({ path: `buttons.${i}.intent`, label: `Intenção do botão "${b.text}"`, kind: 'button_intent' })
  })

  tpl.cards.forEach((card, ci) => {
    if (card.header) slots.push({ path: `cards.${ci}.header`, label: `Mídia do card ${ci + 1}`, kind: 'header_media' })

    const cardBodyVarNames = (card.body.match(/\{\{(\d+)\}\}/g) ?? []).map(m => m.replace(/\D/g, ''))
    for (const name of cardBodyVarNames) {
      slots.push({ path: `cards.${ci}.body.${name}`, label: `Variável {{${name}}} do card ${ci + 1}`, kind: 'body_text' })
    }

    card.buttons.forEach((b, bi) => {
      if (b.kind === 'URL' && b.hasVariable) slots.push({ path: `cards.${ci}.buttons.${bi}.suffix`, label: `Link dinâmico do card ${ci + 1}`, kind: 'button_url_suffix' })
      if (b.kind === 'COPY_CODE') slots.push({ path: `cards.${ci}.buttons.${bi}.coupon`, label: `Código do card ${ci + 1}`, kind: 'button_coupon' })
      if (b.kind === 'QUICK_REPLY') slots.push({ path: `cards.${ci}.buttons.${bi}.intent`, label: `Intenção do botão do card ${ci + 1}`, kind: 'button_intent' })
    })
  })

  return slots
}

// ---------------------------------------------------------------------------
// Defaults -- toda mídia começa como "usar a do template" (template_default);
// toda variável de texto tenta adivinhar o campo do lead pelo NOME da
// variável (mesmo vocabulário de VAR_TO_COLUMN, ver messageVariables.ts),
// caindo pra 'fixed' vazio se não reconhecer.
// ---------------------------------------------------------------------------

const NAME_TO_LEAD_FIELD: Record<string, LeadBinding['field']> = {
  nome: 'nome', empresa: 'empresa', cidade: 'cidade', email: 'email', telefone: 'telefone',
}

export function defaultBindings(tpl: ParsedTemplate): TemplateBindings {
  const bindings: TemplateBindings = { v: 1 }
  const slots = deriveBindingSlots(tpl)

  for (const slot of slots) {
    if (slot.kind === 'body_text' && slot.path.startsWith('body.')) {
      const varName = slot.path.split('.')[1]
      const guessed = NAME_TO_LEAD_FIELD[varName]
      bindings.body ??= {}
      bindings.body[varName] = guessed ? { src: 'lead', field: guessed } : { src: 'fixed', value: '' }
    } else if (slot.kind === 'header_media' && slot.path === 'header.media') {
      bindings.header ??= {}
      bindings.header.media = { src: 'template_default' }
    } else if (slot.kind === 'header_text' && slot.path === 'header.text') {
      bindings.header ??= {}
      bindings.header.text = { src: 'fixed', value: '' }
    } else if (slot.path.startsWith('buttons.')) {
      const idx = slot.path.split('.')[1]
      bindings.buttons ??= {}
      bindings.buttons[idx] ??= { type: 'QUICK_REPLY' }
      if (slot.kind === 'button_url_suffix') bindings.buttons[idx] = { ...bindings.buttons[idx], type: 'URL', suffix: { src: 'fixed', value: '' } }
      if (slot.kind === 'button_coupon') bindings.buttons[idx] = { ...bindings.buttons[idx], type: 'COPY_CODE', coupon: { src: 'fixed', value: '' } }
      if (slot.kind === 'button_intent') bindings.buttons[idx] = { ...bindings.buttons[idx], type: 'QUICK_REPLY', intent: undefined }
    } else if (slot.path.startsWith('cards.')) {
      const ci = Number(slot.path.split('.')[1])
      bindings.cards ??= []
      while (bindings.cards.length <= ci) bindings.cards.push({})
      const key = slot.path.split('.')[3]
      if (slot.kind === 'header_media') {
        bindings.cards[ci].header = { src: 'template_default' }
      } else if (slot.kind === 'body_text') {
        const guessed = NAME_TO_LEAD_FIELD[key]
        bindings.cards[ci].body ??= {}
        bindings.cards[ci].body![key] = guessed ? { src: 'lead', field: guessed } : { src: 'fixed', value: '' }
      } else if (slot.kind === 'button_url_suffix' || slot.kind === 'button_coupon' || slot.kind === 'button_intent') {
        bindings.cards[ci].buttons ??= {}
        const current = bindings.cards[ci].buttons![key] ?? { type: 'QUICK_REPLY' as const }
        if (slot.kind === 'button_url_suffix') bindings.cards[ci].buttons![key] = { ...current, type: 'URL', suffix: { src: 'fixed', value: '' } }
        if (slot.kind === 'button_coupon') bindings.cards[ci].buttons![key] = { ...current, type: 'COPY_CODE', coupon: { src: 'fixed', value: '' } }
        if (slot.kind === 'button_intent') bindings.cards[ci].buttons![key] = { ...current, type: 'QUICK_REPLY', intent: undefined }
      }
    }
  }
  return bindings
}

// ---------------------------------------------------------------------------
// Validação -- todo slot derivado do template precisa ter binding
// correspondente preenchido (nunca vazio quando src='fixed').
// ---------------------------------------------------------------------------

export interface BindingValidationIssue { path: string; message: string }

function isBodyBindingFilled(b: BodyBinding | undefined): boolean {
  if (!b) return false
  return b.src === 'lead' || (b.src === 'fixed' && b.value.trim().length > 0)
}

export function validateBindings(tpl: ParsedTemplate, bindings: TemplateBindings, orgId: string): BindingValidationIssue[] {
  const issues: BindingValidationIssue[] = []
  const slots = deriveBindingSlots(tpl)

  for (const slot of slots) {
    if (slot.kind === 'body_text' && slot.path.startsWith('body.')) {
      const varName = slot.path.split('.')[1]
      if (!isBodyBindingFilled(bindings.body?.[varName])) issues.push({ path: slot.path, message: `Preencha ${slot.label}` })
    } else if (slot.path === 'header.media') {
      const m = bindings.header?.media
      if (!m) issues.push({ path: slot.path, message: 'Selecione a mídia do cabeçalho' })
      else if (m.src === 'storage' && !m.path.startsWith(`${orgId}/`)) {
        // Anti-exfiltração: um binding de storage só pode apontar pra
        // dentro da própria pasta da org -- nunca aceitar um path de fora
        // vindo de um payload manipulado (mesma classe de defesa já usada
        // nas policies de storage.objects do projeto).
        issues.push({ path: slot.path, message: 'Caminho de mídia inválido' })
      }
    } else if (slot.path === 'header.text') {
      if (!isBodyBindingFilled(bindings.header?.text)) issues.push({ path: slot.path, message: 'Preencha a variável do cabeçalho' })
    } else if (slot.kind === 'button_url_suffix' && slot.path.startsWith('buttons.')) {
      const [, idx] = slot.path.split('.')
      if (!isBodyBindingFilled(bindings.buttons?.[idx]?.suffix)) issues.push({ path: slot.path, message: `Preencha ${slot.label}` })
    } else if (slot.kind === 'button_coupon' && slot.path.startsWith('buttons.')) {
      const [, idx] = slot.path.split('.')
      if (!isBodyBindingFilled(bindings.buttons?.[idx]?.coupon)) issues.push({ path: slot.path, message: `Preencha ${slot.label}` })
    } else if (slot.path.startsWith('cards.')) {
      const ci = Number(slot.path.split('.')[1])
      const key = slot.path.split('.')[3]
      if (slot.kind === 'header_media') {
        if (!bindings.cards?.[ci]?.header) issues.push({ path: slot.path, message: `Selecione a mídia do card ${ci + 1}` })
      } else if (slot.kind === 'body_text') {
        if (!isBodyBindingFilled(bindings.cards?.[ci]?.body?.[key])) issues.push({ path: slot.path, message: `Preencha ${slot.label}` })
      } else if (slot.kind === 'button_url_suffix') {
        if (!isBodyBindingFilled(bindings.cards?.[ci]?.buttons?.[key]?.suffix)) issues.push({ path: slot.path, message: `Preencha ${slot.label}` })
      } else if (slot.kind === 'button_coupon') {
        if (!isBodyBindingFilled(bindings.cards?.[ci]?.buttons?.[key]?.coupon)) issues.push({ path: slot.path, message: `Preencha ${slot.label}` })
      }
    }
  }
  return issues
}

// Detecta bindings "obsoletos" -- salvos pra uma versão anterior do
// template que já mudou de shape (ex.: editou o template e adicionou uma
// variável nova) -- usado pelo wizard (Bloco 6) pra avisar "revise os
// campos" em vez de silenciosamente mandar um valor errado.
export function bindingsStale(tpl: ParsedTemplate, bindings: TemplateBindings): boolean {
  const currentPaths = new Set(deriveBindingSlots(tpl).map(s => s.path))
  const savedPaths = new Set<string>()
  for (const k of Object.keys(bindings.body ?? {})) savedPaths.add(`body.${k}`)
  if (bindings.header?.media) savedPaths.add('header.media')
  if (bindings.header?.text) savedPaths.add('header.text')
  for (const [idx, b] of Object.entries(bindings.buttons ?? {})) {
    if (b.suffix) savedPaths.add(`buttons.${idx}.suffix`)
    if (b.coupon) savedPaths.add(`buttons.${idx}.coupon`)
  }
  // Diferença em qualquer direção (slot novo sem binding, ou binding de
  // slot que não existe mais) conta como stale.
  for (const p of currentPaths) if (!savedPaths.has(p) && (p.endsWith('.media') || p.endsWith('.text') || p.includes('body.') || p.includes('.suffix') || p.includes('.coupon'))) return true
  return false
}

// ---------------------------------------------------------------------------
// Resolução -- valor REAL de um binding pra um lead específico.
// ---------------------------------------------------------------------------

export function resolveBodyBinding(binding: BodyBinding | undefined, lead: MessageVarsLead, now: Date): string {
  if (!binding) return ''
  if (binding.src === 'fixed') return binding.value
  const leadValue = interpolateVars(`{${leadFieldToVar(binding.field)}}`, lead, false, now)
  // Divergência do plano (achado ao vivo rodando os testes deste bloco):
  // interpolateVars() SEMPRE substitui um placeholder reconhecido (nome/
  // email/telefone/cidade/empresa), inclusive por string vazia quando o
  // campo do lead é null/undefined (esc(null) === '') -- nunca deixa o
  // `{placeholder}` literal pra trás. Comparar `leadValue === placeholder`
  // (versão original do plano) portanto NUNCA disparava o fallback pra
  // nenhum nome de campo real, só pra um nome não reconhecido (que o tipo
  // LeadBinding['field'] já não permite). O fallback precisa disparar
  // quando o valor resolvido é vazio, não quando o placeholder ficou intacto.
  return leadValue.trim().length > 0 ? leadValue : (binding.fallback ?? '')
}

function leadFieldToVar(field: LeadBinding['field']): string {
  return field // os nomes de campo em LeadBinding já são o próprio vocabulário de message-vars.ts (nome/email/telefone/cidade/empresa)
}
