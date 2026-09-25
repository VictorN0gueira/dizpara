// supabase/functions/_shared/whatsapp/template-send.ts
//
// Monta o array `components` PRONTO PRA ENVIO (não confundir com
// template-build.ts, que monta o `components` de CRIAÇÃO/EDIÇÃO do
// template em si) -- aqui é sempre um subconjunto pequeno: só os
// componentes que têm parâmetro (header com variável/mídia, body,
// botões dinâmicos), na ordem e com os índices exigidos pela Graph API
// de ENVIO. Consumido pelo Bloco 6 (pipeline), que troca o hardcode
// `[{type:'body', parameters}]` de send-whatsapp/index.ts por uma
// chamada a buildTemplateSendComponents.

import { buildNamedParameters, buildPositionalParameters, type MetaTemplateAnyParameter } from './template-params.ts'
import { resolveBodyBinding, type TemplateBindings, type ButtonBinding } from './template-bindings.ts'
import type { MessageVarsLead } from '../message-vars.ts'
import type { ParsedTemplate, ParsedButton } from './template-types.ts'
import type { MetaTemplateComponent } from './provider.ts'

export interface ResolvedMedia {
  // Header/card: 'id' (media_id já enviado pra Meta) tem prioridade sobre
  // 'link' quando os dois vierem preenchidos -- confirmado ao vivo no
  // Bloco 0 que ambos funcionam, mas 'id' não depende de URL externa
  // acessível pela Meta (decisão registrada no spec de spikes).
  id?: string
  link?: string
}

export interface TemplateSendResult {
  components: MetaTemplateComponent[]
  renderedText: string // corpo já com as variáveis resolvidas, pra gravar em whatsapp_messages.body (bug corrigido: hoje grava body_text da campanha, não o texto real enviado)
}

// Divergência do plano (achado ao vivo no `deno check`): a assinatura
// original usava um tipo condicional (`TemplateBindings['buttons'] extends
// Record<string, infer V> ? V : never`) aplicado diretamente sobre um
// indexed-access type, não sobre um type parameter genérico -- por isso o
// TypeScript não distribui a condicional sobre a união `Record<...> |
// undefined` e resolve o tipo inteiro pra `never`. Import direto de
// `ButtonBinding` (já exportado por template-bindings.ts) é o tipo real
// que essa expressão tentava produzir.
function paramFromButton(b: ParsedButton, binding: ButtonBinding | undefined, index: number): MetaTemplateComponent | null {
  if (b.kind === 'QUICK_REPLY') {
    const intent = binding?.intent ?? '-'
    return { type: 'button', sub_type: 'quick_reply', index: String(index), parameters: [{ type: 'payload', payload: `dzp1.${index}.${intent}` } as unknown as MetaTemplateAnyParameter] }
  }
  if (b.kind === 'URL' && b.hasVariable) {
    const suffix = binding?.suffix ? resolveBodyBinding(binding.suffix, {} as MessageVarsLead, new Date()) : ''
    return { type: 'button', sub_type: 'url', index: String(index), parameters: [{ type: 'text', text: encodeURIComponent(suffix) } as MetaTemplateAnyParameter] }
  }
  if (b.kind === 'COPY_CODE') {
    const coupon = binding?.coupon ? resolveBodyBinding(binding.coupon, {} as MessageVarsLead, new Date()) : ''
    return { type: 'button', sub_type: 'copy_code', index: String(index), parameters: [{ type: 'coupon_code', coupon_code: coupon } as unknown as MetaTemplateAnyParameter] }
  }
  return null // PHONE_NUMBER e URL sem variável não levam `parameters` no envio
}

export function buildTemplateSendComponents(
  tpl: ParsedTemplate,
  bindings: TemplateBindings,
  lead: MessageVarsLead,
  media: { header?: ResolvedMedia; cards?: ResolvedMedia[] },
  now: Date = new Date(),
): TemplateSendResult {
  const components: MetaTemplateComponent[] = []
  let renderedText = tpl.body

  // HEADER
  if (tpl.header) {
    if (tpl.header.format === 'TEXT' && tpl.header.hasVariable) {
      const value = resolveBodyBinding(bindings.header?.text, lead, now)
      components.push({ type: 'header', parameters: [{ type: 'text', text: value || ' ' }] })
    } else if (tpl.header.format !== 'TEXT') {
      const m = media.header ?? {}
      const mediaType = tpl.header.format.toLowerCase() as 'image' | 'video' | 'document'
      components.push({ type: 'header', parameters: [{ type: mediaType, [mediaType]: m.id ? { id: m.id } : { link: m.link } } as unknown as MetaTemplateAnyParameter] })
    }
  }

  // BODY
  const isNamed = Object.keys(tpl.bodyNamedExample).length > 0
  const variableMap = isNamed ? Object.keys(tpl.bodyNamedExample) : (tpl.body.match(/\{\{(\d+)\}\}/g) ?? []).map(m => m.replace(/\D/g, ''))
  if (variableMap.length > 0) {
    const bodyParams = variableMap.map(varName => {
      const value = resolveBodyBinding(bindings.body?.[varName], lead, now)
      renderedText = isNamed
        ? renderedText.split(`{{${varName}}}`).join(value || ' ')
        : renderedText.split(`{{${varName}}}`).join(value || ' ')
      return value
    })
    const namedOrPositional = isNamed
      ? buildNamedParameters(variableMap, lead) // fallback pro vocabulário padrão -- ver Task 11 se precisar migrar buildNamedParameters pra aceitar bindings direto
      : buildPositionalParameters(variableMap, lead)
    components.push({ type: 'body', parameters: namedOrPositional.map((p, i) => ({ ...p, text: bodyParams[i] || ' ' })) })
  }

  // BUTTONS (não-carrossel)
  if (!tpl.isCarousel) {
    tpl.buttons.forEach((b, i) => {
      const comp = paramFromButton(b, bindings.buttons?.[String(i)], i)
      if (comp) components.push(comp)
    })
  }

  // CAROUSEL (Bloco 2b/6 completam o envio de card-by-card -- aqui só a
  // estrutura do componente CAROUSEL de nível superior, sem cards
  // resolvidos, já que buildTemplateSendComponents desta task cobre o
  // caminho não-carrossel por completo; carrossel ganha builder dedicado
  // quando o Bloco 6 conectar o wizard de carrossel).

  return { components, renderedText }
}
