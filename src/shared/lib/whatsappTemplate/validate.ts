// src/shared/lib/whatsappTemplate/validate.ts
//
// Espelho frontend de supabase/functions/_shared/whatsapp/template-validate.ts.
//
// Validação completa de um ParsedTemplate ANTES de submeter/editar na Meta
// -- fecha o gap real achado nesta sessão: manage-whatsapp-templates/index.ts
// hoje trata `components` como blob opaco, sem checar NENHUM limite (a Meta
// é quem rejeita, com um 502 cru). Regras confirmadas por documentação
// oficial + spikes ao vivo do Bloco 0 (ver limits.ts).

import { TEMPLATE_LIMITS } from './limits'
import type { ParsedTemplate } from './types'

export interface TemplateValidationIssue {
  path: string
  message: string
}

// Achado ao vivo Bloco 0 (S1): "Confira as ofertas, {{1}}!" foi REJEITADO
// pela Meta (variável seguida só de pontuação, sem letra depois, conta como
// "no fim do texto"). Remove pontuação/espaço das bordas antes de checar se
// sobra {{...}} colado no início/fim.
function hasVariableAtEdge(text: string): boolean {
  const trimmed = text.replace(/^[\s.,!?;:]+|[\s.,!?;:]+$/g, '')
  return /^\{\{\d+\}\}/.test(trimmed) || /\{\{\d+\}\}$/.test(trimmed)
}

export function validateTemplateForSubmit(
  tpl: ParsedTemplate,
  opts: { category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION' },
): TemplateValidationIssue[] {
  const issues: TemplateValidationIssue[] = []
  const push = (path: string, message: string) => issues.push({ path, message })

  if (tpl.header) {
    if (tpl.header.format === 'TEXT') {
      if (tpl.header.text.length > TEMPLATE_LIMITS.header.textChars) {
        push('header.text', `Cabeçalho de texto excede ${TEMPLATE_LIMITS.header.textChars} caracteres`)
      }
      if ((tpl.header.text.match(/\{\{\d+\}\}/g) ?? []).length > TEMPLATE_LIMITS.header.textMaxVariables) {
        push('header.text', 'Cabeçalho de texto só pode ter 1 variável')
      }
    } else if (!tpl.header.exampleHandle) {
      push('header.media', 'Cabeçalho de mídia precisa de um exemplo (imagem/vídeo/documento enviado)')
    }
  }

  if (!tpl.body.trim()) {
    push('body', 'Corpo da mensagem não pode ser vazio')
  } else {
    if (tpl.body.length > TEMPLATE_LIMITS.body.chars) {
      push('body', `Corpo excede ${TEMPLATE_LIMITS.body.chars} caracteres`)
    }
    if (hasVariableAtEdge(tpl.body)) {
      push('body', 'Variável não pode ser o primeiro nem o último elemento do corpo — a Meta rejeita (adicione texto antes/depois)')
    }
  }

  if (tpl.footer && tpl.footer.length > TEMPLATE_LIMITS.footer.chars) {
    push('footer', `Rodapé excede ${TEMPLATE_LIMITS.footer.chars} caracteres`)
  }

  if (tpl.isCarousel) {
    if (opts.category !== TEMPLATE_LIMITS.carousel.onlyCategory) {
      push('carousel', 'Carrossel só é permitido em templates de categoria MARKETING')
    }
    if (tpl.cards.length < TEMPLATE_LIMITS.carousel.minCards || tpl.cards.length > TEMPLATE_LIMITS.carousel.maxCards) {
      push('carousel.cards', `Carrossel precisa ter entre ${TEMPLATE_LIMITS.carousel.minCards} e ${TEMPLATE_LIMITS.carousel.maxCards} cards`)
    }
    tpl.cards.forEach((card, i) => {
      if (!card.header) push(`carousel.cards[${i}].header`, `Card ${i + 1}: header de imagem/vídeo é obrigatório`)
      if (card.body.length > TEMPLATE_LIMITS.carousel.cardBodyChars) push(`carousel.cards[${i}].body`, `Card ${i + 1}: corpo excede ${TEMPLATE_LIMITS.carousel.cardBodyChars} caracteres`)
      if (card.buttons.length > TEMPLATE_LIMITS.carousel.maxButtonsPerCard) push(`carousel.cards[${i}].buttons`, `Card ${i + 1}: máximo de ${TEMPLATE_LIMITS.carousel.maxButtonsPerCard} botões`)
      // A Meta só aceita QUICK_REPLY, URL e PHONE_NUMBER dentro de card de
      // carrossel -- COPY_CODE não é suportado nesse contexto (confirmado
      // via documentação oficial, 2026-09-29).
      card.buttons.forEach((b, bi) => {
        if (b.kind === 'COPY_CODE') push(`carousel.cards[${i}].buttons[${bi}]`, `Card ${i + 1}: botão "Copiar código" não é permitido em card de carrossel`)
      })
    })
    // Consistência entre cards: a Meta exige que TODOS os cards tenham
    // exatamente os mesmos tipos de botão, na mesma ordem -- confirmado via
    // documentação oficial (2026-09-29). Compara a sequência de `kind` do
    // primeiro card com a de cada card seguinte.
    if (tpl.cards.length > 1) {
      const firstKinds = tpl.cards[0].buttons.map(b => b.kind)
      const inconsistent = tpl.cards.some(card => {
        const kinds = card.buttons.map(b => b.kind)
        return kinds.length !== firstKinds.length || kinds.some((k, i) => k !== firstKinds[i])
      })
      if (inconsistent) push('carousel.cards', 'Todos os cards precisam ter os mesmos tipos de botão, na mesma ordem (exigência da Meta)')
    }
  } else {
    validateButtons(tpl.buttons, issues, 'buttons')
  }

  return issues
}

function validateButtons(buttons: ParsedTemplate['buttons'], issues: TemplateValidationIssue[], pathPrefix: string): void {
  const push = (path: string, message: string) => issues.push({ path, message })
  if (buttons.length > TEMPLATE_LIMITS.buttons.maxTotal) {
    push(pathPrefix, `Máximo de ${TEMPLATE_LIMITS.buttons.maxTotal} botões no total`)
  }
  const counts = { QUICK_REPLY: 0, URL: 0, PHONE_NUMBER: 0, COPY_CODE: 0 }
  buttons.forEach((b, i) => {
    counts[b.kind]++
    if (b.text.length > TEMPLATE_LIMITS.buttons.textChars) {
      push(`${pathPrefix}[${i}].text`, `Texto do botão excede ${TEMPLATE_LIMITS.buttons.textChars} caracteres`)
    }
    if (b.kind === 'COPY_CODE' && (b.example[0]?.length ?? 0) > TEMPLATE_LIMITS.buttons.copyCodeChars) {
      push(`${pathPrefix}[${i}].example`, `Código excede ${TEMPLATE_LIMITS.buttons.copyCodeChars} caracteres`)
    }
    if (b.kind === 'URL' && b.url && !/^https?:\/\//.test(b.url)) {
      push(`${pathPrefix}[${i}].url`, 'URL precisa começar com http:// ou https://')
    }
  })
  if (counts.URL > TEMPLATE_LIMITS.buttons.maxUrl) push(pathPrefix, `Máximo de ${TEMPLATE_LIMITS.buttons.maxUrl} botões de link`)
  if (counts.PHONE_NUMBER > TEMPLATE_LIMITS.buttons.maxPhoneNumber) push(pathPrefix, `Máximo de ${TEMPLATE_LIMITS.buttons.maxPhoneNumber} botão de telefone`)
  if (counts.COPY_CODE > TEMPLATE_LIMITS.buttons.maxCopyCode) push(pathPrefix, `Máximo de ${TEMPLATE_LIMITS.buttons.maxCopyCode} botão de copiar código`)
}

// Edição de template APROVADO: categoria nunca pode mudar (documentação
// oficial + achado real: TemplateEditorModal.tsx:386-391 hoje deixa mudar,
// bug que o Bloco 4 vai corrigir usando esta função).
export function validateCategoryLockedOnApproved(currentCategory: string, newCategory: string, status: string): TemplateValidationIssue[] {
  if (status === 'approved' && currentCategory !== newCategory) {
    return [{ path: 'category', message: 'Categoria não pode ser alterada em um template já aprovado' }]
  }
  return []
}
