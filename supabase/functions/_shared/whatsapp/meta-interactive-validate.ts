// supabase/functions/_shared/whatsapp/meta-interactive-validate.ts
//
// Validação de InteractiveMessage pro canal Meta (mensagem LIVRE, fora de
// template, dentro da janela de 24h). Reusa o MESMO InteractiveMessage/
// ValidationIssue da Evolution (../interactive-types.ts,
// ../interactive-validate.ts), mas contra limites diferentes
// (meta-interactive-limits.ts) e com regras estruturais próprias da Meta:
// kind não suportado vira erro (não warning), carrossel exige botão
// uniforme entre cards, cta livre só aceita 1 link (nunca copy_code).
//
// ValidationIssue é importado com `import type` de propósito: essa é a
// metade do ciclo que fica só em tipo (apagada na compilação), porque
// interactive-validate.ts importa desta função em tempo de EXECUÇÃO
// (ver Task 5) -- sem isso os dois arquivos formariam um ciclo real.

import type { InteractiveMessage, ReplyButton, UrlButton, CopyButton } from '../interactive-types.ts'
import type { ValidationIssue } from '../interactive-validate.ts'
import { META_INTERACTIVE_LIMITS, META_UNSUPPORTED_KINDS } from './meta-interactive-limits.ts'

function pushError(issues: ValidationIssue[], path: string, message: string): void {
  issues.push({ path, message, severity: 'error' })
}

function codePointLength(value: string): number {
  return [...value].length
}

function checkMaxChars(issues: ValidationIssue[], path: string, value: string | undefined, max: number, label: string): void {
  if (value && codePointLength(value) > max) {
    pushError(issues, path, `${label} excede ${max} caracteres (tem ${codePointLength(value)}).`)
  }
}

export function validateInteractiveForMeta(msg: InteractiveMessage): ValidationIssue[] {
  const issues: ValidationIssue[] = []

  if (META_UNSUPPORTED_KINDS.includes(msg.kind)) {
    const label = msg.kind === 'pix' ? 'PIX' : 'Enquete'
    pushError(issues, 'kind', `"${label}" não é suportado no canal WhatsApp Oficial (Meta) — disponível só na conexão via QR Code.`)
    return issues
  }

  checkMaxChars(issues, 'footer', msg.footer, META_INTERACTIVE_LIMITS.footerChars, 'Rodapé')

  switch (msg.kind) {
    case 'reply': {
      const buttons = (msg.buttons ?? []).filter((b): b is ReplyButton => b.kind === 'reply')
      const { minButtons, maxButtons, labelChars } = META_INTERACTIVE_LIMITS.reply
      if (buttons.length < minButtons || buttons.length > maxButtons) {
        pushError(issues, 'buttons', `Respostas rápidas exigem entre ${minButtons} e ${maxButtons} botões (tem ${buttons.length}).`)
      }
      buttons.forEach((b, i) => checkMaxChars(issues, `buttons[${i}].label`, b.label, labelChars, 'Texto do botão'))
      break
    }

    case 'cta': {
      const urlButtons = (msg.buttons ?? []).filter((b): b is UrlButton => b.kind === 'url')
      const copyButtons = (msg.buttons ?? []).filter((b): b is CopyButton => b.kind === 'copy')
      if (copyButtons.length > 0) {
        pushError(issues, 'buttons', 'Botão de copiar código não é suportado em mensagem livre da Meta — só em template aprovado.')
      }
      if (urlButtons.length !== META_INTERACTIVE_LIMITS.cta.maxButtons) {
        pushError(issues, 'buttons', `CTA livre da Meta exige exatamente ${META_INTERACTIVE_LIMITS.cta.maxButtons} botão de link (tem ${urlButtons.length}).`)
      }
      urlButtons.forEach((b, i) => checkMaxChars(issues, `buttons[${i}].label`, b.label, META_INTERACTIVE_LIMITS.cta.labelChars, 'Texto do botão'))
      break
    }

    case 'list': {
      const list = msg.list
      const lim = META_INTERACTIVE_LIMITS.list
      if (!list) { pushError(issues, 'list', 'Lista não configurada.'); break }
      checkMaxChars(issues, 'list.buttonText', list.buttonText, lim.buttonTextChars, 'Texto do botão')
      if (list.sections.length < lim.minSections || list.sections.length > lim.maxSections) {
        pushError(issues, 'list.sections', `Lista exige entre ${lim.minSections} e ${lim.maxSections} seções (tem ${list.sections.length}).`)
      }
      const totalRows = list.sections.reduce((sum, s) => sum + s.rows.length, 0)
      if (totalRows < lim.minRowsTotal || totalRows > lim.maxRowsTotal) {
        pushError(issues, 'list.sections', `Lista livre da Meta aceita entre ${lim.minRowsTotal} e ${lim.maxRowsTotal} linhas NO TOTAL somando todas as seções (tem ${totalRows}) — diferente do limite por seção da conexão via QR Code.`)
      }
      list.sections.forEach((section, si) => {
        section.rows.forEach((row, ri) => {
          checkMaxChars(issues, `list.sections[${si}].rows[${ri}].title`, row.title, lim.rowTitleChars, 'Título da linha')
          checkMaxChars(issues, `list.sections[${si}].rows[${ri}].description`, row.description, lim.rowDescriptionChars, 'Descrição da linha')
        })
      })
      break
    }

    case 'carousel': {
      const cards = msg.carousel?.cards ?? []
      const lim = META_INTERACTIVE_LIMITS.carousel
      if (cards.length < lim.minCards || cards.length > lim.maxCards) {
        pushError(issues, 'carousel.cards', `Carrossel livre da Meta exige entre ${lim.minCards} e ${lim.maxCards} cards (tem ${cards.length}).`)
      }
      const kinds = new Set(cards.flatMap(c => c.buttons.map(b => b.kind)))
      const unsupportedKinds = [...kinds].filter(k => k !== 'reply' && k !== 'url')
      if (unsupportedKinds.length > 0) {
        pushError(issues, 'carousel.cards', `Carrossel livre da Meta só aceita botão de resposta rápida ou de link (achado no card: ${unsupportedKinds.join(', ')}).`)
      } else if (lim.uniformButtonKind && kinds.size > 1) {
        pushError(issues, 'carousel.cards', 'Carrossel livre da Meta exige o MESMO tipo de botão em todos os cards (todos resposta rápida, ou todos link) — não é possível misturar.')
      }
      cards.forEach((card, i) => {
        const path = `carousel.cards[${i}]`
        checkMaxChars(issues, `${path}.body`, card.body, lim.cardBodyChars, 'Texto do card')
        if (!card.imageUrl && !card.videoUrl) {
          pushError(issues, `${path}.header`, 'Card precisa de imagem ou vídeo no cabeçalho.')
        }
        if (card.buttons.length === 0) {
          pushError(issues, `${path}.buttons`, 'Card de carrossel livre da Meta precisa de exatamente 1 botão.')
        } else if (card.buttons.length > lim.maxButtonsPerCard) {
          pushError(issues, `${path}.buttons`, `Máx. ${lim.maxButtonsPerCard} botão por card em carrossel livre da Meta (tem ${card.buttons.length}).`)
        }
      })
      break
    }

    case 'location': {
      const loc = msg.location
      if (!loc) { pushError(issues, 'location', 'Localização não configurada.'); break }
      if (!Number.isFinite(loc.latitude) || loc.latitude < -90 || loc.latitude > 90) {
        pushError(issues, 'location.latitude', 'Latitude precisa estar entre -90 e 90.')
      }
      if (!Number.isFinite(loc.longitude) || loc.longitude < -180 || loc.longitude > 180) {
        pushError(issues, 'location.longitude', 'Longitude precisa estar entre -180 e 180.')
      }
      break
    }

    case 'contact': {
      const contacts = msg.contact?.contacts ?? []
      if (contacts.length === 0) pushError(issues, 'contact.contacts', 'Adicione pelo menos 1 contato.')
      break
    }

    default:
      pushError(issues, 'kind', `Tipo desconhecido: "${msg.kind}".`)
  }

  return issues
}
