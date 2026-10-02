// Validador de mensagens interativas — passada de EDIÇÃO: roda sobre o
// template cru (com {nome} etc ainda não resolvido), bloqueia salvar, erro
// inline por `path`. A passada de ENVIO (pós-interpolação, nunca lança) é
// responsabilidade de quem monta o payload final pra Evolution
// (_shared/interactive-build.ts, Fase 7) — aqui é só a validação de edição.
//
// MANTER EM SINCRONIA com src/shared/lib/interactive/validate.ts — mesmo padrão de
// espelho de interactive-types.ts/interactive-fallback.ts. Os testes de cada
// lado usam a MESMA tabela de casos.
//
// Contagem de caracteres em CODE POINTS (`[...str].length`), nunca `.length`
// — "✅ Confirmar" tem que contar 11, não 12+ (o `.length` de string conta
// unidades UTF-16; um emoji fora do BMP ocupa 2 unidades e infla a contagem).

import { INTERACTIVE_LIMITS, type InteractiveMessage, type InteractiveButton } from './interactive-types.ts'
import { validateInteractiveForMeta } from './whatsapp/meta-interactive-validate.ts'

export interface ValidationIssue {
  path: string
  message: string
  severity: 'error' | 'warning'
}

function codePointLength(s: string): number {
  return [...s].length
}

function pushError(issues: ValidationIssue[], path: string, message: string) {
  issues.push({ path, message, severity: 'error' })
}

function pushWarning(issues: ValidationIssue[], path: string, message: string) {
  issues.push({ path, message, severity: 'warning' })
}

function checkMaxChars(issues: ValidationIssue[], path: string, value: string | undefined, max: number, label: string) {
  if (value && codePointLength(value) > max) {
    pushError(issues, path, `${label} excede ${max} caracteres (tem ${codePointLength(value)}).`)
  }
}

const URL_RE = /^https?:\/\/.+/i

function isValidUrl(u: string): boolean {
  if (!URL_RE.test(u)) return false
  try {
    const parsed = new URL(u)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

// Validação de chave PIX por tipo — regras práticas, não exaustivas (o Banco
// Central não expõe validação pública; isto pega os erros mais comuns).
function isValidPixKey(keyType: string, key: string): boolean {
  const k = key.trim()
  switch (keyType) {
    case 'cpf': return /^\d{11}$/.test(k.replace(/\D/g, ''))
    case 'cnpj': return /^\d{14}$/.test(k.replace(/\D/g, ''))
    case 'email': return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(k)
    // Fase 24.7 (ALTO): aceitava telefone sem DDI ("1199999999" — 10 dígitos,
    // só DDD+número), que o DICT rejeita — chave PIX por telefone exige o
    // código do país (+55). Exige 55 + DDD (2) + número (8 ou 9) = 12-13 dígitos.
    case 'phone': return /^55\d{10,11}$/.test(k.replace(/[\s()+-]/g, ''))
    case 'random': return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(k)
    default: return false
  }
}

function validateButtonsCommon(
  issues: ValidationIssue[],
  buttons: InteractiveButton[],
  pathPrefix: string,
  labelChars: number,
) {
  const ids = new Set<string>()
  buttons.forEach((b, i) => {
    const path = `${pathPrefix}[${i}]`
    checkMaxChars(issues, `${path}.label`, b.label, labelChars, 'Rótulo do botão')
    if (!b.label || b.label.trim().length === 0) {
      pushError(issues, `${path}.label`, 'Rótulo do botão não pode ficar vazio.')
    }
    if (b.kind === 'reply') {
      if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(b.id)) {
        pushError(issues, `${path}.id`, 'ID do botão inválido — use letras, números, _.:- (máx. 64 caracteres).')
      }
      if (ids.has(b.id)) {
        pushError(issues, `${path}.id`, `ID duplicado: "${b.id}" já usado em outro botão.`)
      }
      ids.add(b.id)
    }
    if (b.kind === 'url' && !isValidUrl(b.url)) {
      pushError(issues, `${path}.url`, 'URL inválida — use http:// ou https://.')
    }
    if (b.kind === 'copy' && (!b.copyCode || b.copyCode.trim().length === 0)) {
      pushError(issues, `${path}.copyCode`, 'Código a copiar não pode ficar vazio.')
    }
    if (b.kind === 'pix' && !isValidPixKey(b.keyType, b.key)) {
      pushError(issues, `${path}.key`, `Chave PIX inválida para o tipo "${b.keyType}".`)
    }
  })
}

/**
 * Valida o template cru (edição). Retorna a lista de problemas — vazia
 * significa válido. `severity: 'error'` bloqueia salvar; `'warning'` não.
 */
export function validateInteractive(msg: InteractiveMessage, opts?: { provider?: 'evolution' | 'meta_official' }): ValidationIssue[] {
  // Fase 3 (Bloco 2b): despacha pro validador da Meta quando o provider é
  // meta_official -- comportamento por default (sem opts, ou
  // provider='evolution') é 100% idêntico ao que já existia antes desta
  // mudança, verificado pela suíte de testes original sem alteração.
  if (opts?.provider === 'meta_official') {
    return validateInteractiveForMeta(msg)
  }

  const issues: ValidationIssue[] = []

  if (msg.v !== 1) {
    pushError(issues, 'v', `Versão de payload não suportada: ${msg.v}.`)
    return issues // sem `v` reconhecido, não dá pra validar o resto com confiança
  }

  checkMaxChars(issues, 'title', msg.title, INTERACTIVE_LIMITS.titleChars, 'Título')
  checkMaxChars(issues, 'footer', msg.footer, INTERACTIVE_LIMITS.footerChars, 'Rodapé')

  // Achado real do dono (2026-10-02, captura de WhatsApp real em produção):
  // reply/list/cta/pix fundem title+description num único texto via
  // `*title*\n\ndescription` (achado do probe 2026-07-26) -- a Evolution
  // SEMPRE aplica esse template, mesmo com title vazio (gera a string
  // literal "**" visível, ou "undefined" antes do fix de interactive-build.ts).
  // Não existe valor "limpo" de title que produza uma mensagem sem essa
  // linha -- a única correção real é nunca deixar o título vazio chegar
  // aqui. Espelha a mesma checagem em src/shared/lib/interactive/validate.ts.
  if (['reply', 'list', 'cta', 'pix'].includes(msg.kind) && !msg.title?.trim()) {
    pushError(issues, 'title', 'Título é obrigatório — a Evolution sempre exibe essa linha, mesmo vazia.')
  }

  switch (msg.kind) {
    case 'reply': {
      const buttons = (msg.buttons ?? []).filter(b => b.kind === 'reply')
      const { minButtons, maxButtons, labelChars } = INTERACTIVE_LIMITS.reply
      if (buttons.length < minButtons || buttons.length > maxButtons) {
        pushError(issues, 'buttons', `Reply exige entre ${minButtons} e ${maxButtons} botões (tem ${buttons.length}).`)
      }
      validateButtonsCommon(issues, buttons, 'buttons', labelChars)
      break
    }

    case 'cta': {
      const buttons = (msg.buttons ?? []).filter(b => b.kind === 'url' || b.kind === 'copy')
      const { minButtons, maxButtons, labelChars } = INTERACTIVE_LIMITS.cta
      if (buttons.length < minButtons || buttons.length > maxButtons) {
        pushError(issues, 'buttons', `CTA exige entre ${minButtons} e ${maxButtons} botões (tem ${buttons.length}) — a Evolution aceita no máximo 2 botões CTA por mensagem.`)
      }
      validateButtonsCommon(issues, buttons, 'buttons', labelChars)
      break
    }

    case 'pix': {
      const buttons = (msg.buttons ?? []).filter(b => b.kind === 'pix')
      if (buttons.length !== 1) {
        pushError(issues, 'buttons', `PIX exige exatamente 1 botão (tem ${buttons.length}).`)
      }
      validateButtonsCommon(issues, buttons, 'buttons', INTERACTIVE_LIMITS.pix.labelChars)
      buttons.forEach((b, i) => {
        if (b.kind === 'pix') {
          // Fase 29.3: merchantName é o campo 59 do BR Code (nome do
          // favorecido) — obrigatório no padrão PIX, 1-25 chars. checkMaxChars
          // só valida o MÁXIMO (com `if (value && ...)`, pula silenciosamente
          // quando vazio) — sem este check, uma campanha PIX sem nome do
          // recebedor gera QR/copia-e-cola que o app do banco do lead rejeita.
          if (!b.merchantName || b.merchantName.trim().length === 0) {
            pushError(issues, `buttons[${i}].merchantName`, 'Nome do favorecido é obrigatório.')
          }
          checkMaxChars(issues, `buttons[${i}].merchantName`, b.merchantName, INTERACTIVE_LIMITS.pix.merchantNameChars, 'Nome do favorecido')
        }
      })
      break
    }

    case 'list': {
      const list = msg.list
      const lim = INTERACTIVE_LIMITS.list
      if (!list) {
        pushError(issues, 'list', 'Lista não configurada.')
        break
      }
      checkMaxChars(issues, 'list.buttonText', list.buttonText, lim.buttonTextChars, 'Texto do botão')
      // Achado MEDIUM da auditoria 2026-10-02: mesma classe do bug do título
      // (checkMaxChars não rejeita string vazia) -- a Evolution usa isso como
      // label do botão que abre a lista; vazio renderiza um botão sem texto.
      if (!list.buttonText?.trim()) {
        pushError(issues, 'list.buttonText', 'Texto do botão é obrigatório.')
      }
      if (list.sections.length < lim.minSections || list.sections.length > lim.maxSections) {
        pushError(issues, 'list.sections', `Lista exige entre ${lim.minSections} e ${lim.maxSections} seções (tem ${list.sections.length}).`)
      }
      const rowIds = new Set<string>()
      let totalRows = 0
      list.sections.forEach((section, si) => {
        const sPath = `list.sections[${si}]`
        if (!section.title || section.title.trim().length === 0) {
          pushError(issues, `${sPath}.title`, 'Título da seção não pode ficar vazio.')
        }
        if (section.rows.length > lim.maxRowsPerSection) {
          pushError(issues, `${sPath}.rows`, `Máx. ${lim.maxRowsPerSection} linhas por seção (tem ${section.rows.length}).`)
        }
        section.rows.forEach((row, ri) => {
          totalRows += 1
          const rPath = `${sPath}.rows[${ri}]`
          checkMaxChars(issues, `${rPath}.title`, row.title, lim.rowTitleChars, 'Título da linha')
          checkMaxChars(issues, `${rPath}.description`, row.description, lim.rowDescriptionChars, 'Descrição da linha')
          if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(row.rowId)) {
            pushError(issues, `${rPath}.rowId`, 'rowId inválido — use letras, números, _.:- (máx. 64 caracteres).')
          }
          if (rowIds.has(row.rowId)) {
            pushError(issues, `${rPath}.rowId`, `rowId duplicado: "${row.rowId}" já usado em outra linha.`)
          }
          rowIds.add(row.rowId)
        })
      })
      if (totalRows < lim.minRowsTotal) {
        pushError(issues, 'list.sections', 'A lista precisa de pelo menos 1 linha no total.')
      }
      break
    }

    case 'carousel': {
      const cards = msg.carousel?.cards ?? []
      const lim = INTERACTIVE_LIMITS.carousel
      if (cards.length < lim.minCards || cards.length > lim.maxCards) {
        pushError(issues, 'carousel.cards', `Carrossel exige entre ${lim.minCards} e ${lim.maxCards} cards (tem ${cards.length}).`)
      }
      cards.forEach((card, i) => {
        const path = `carousel.cards[${i}]`
        checkMaxChars(issues, `${path}.body`, card.body, lim.cardBodyChars, 'Texto do card')
        checkMaxChars(issues, `${path}.footer`, card.footer, lim.cardFooterChars, 'Rodapé do card')
        if (!card.imageUrl || !isValidUrl(card.imageUrl)) {
          pushError(issues, `${path}.imageUrl`, 'Imagem do card precisa de uma URL http(s) válida.')
        }
        if (card.buttons.length > lim.maxButtonsPerCard) {
          pushError(issues, `${path}.buttons`, `Máx. ${lim.maxButtonsPerCard} botões por card (tem ${card.buttons.length}).`)
        }
        validateButtonsCommon(issues, card.buttons, `${path}.buttons`, INTERACTIVE_LIMITS.reply.labelChars)
      })
      break
    }

    case 'poll': {
      const poll = msg.poll
      const lim = INTERACTIVE_LIMITS.poll
      if (!poll) {
        pushError(issues, 'poll', 'Enquete não configurada.')
        break
      }
      checkMaxChars(issues, 'poll.question', poll.question, lim.questionChars, 'Pergunta')
      if (poll.options.length < lim.minOptions || poll.options.length > lim.maxOptions) {
        pushError(issues, 'poll.options', `Enquete exige entre ${lim.minOptions} e ${lim.maxOptions} opções (tem ${poll.options.length}).`)
      }
      const seen = new Set<string>()
      poll.options.forEach((o, i) => {
        if (!o.text || o.text.trim().length === 0) {
          pushError(issues, `poll.options[${i}].text`, 'Opção não pode ficar vazia.')
        }
        const norm = o.text.trim().toLowerCase()
        if (seen.has(norm)) {
          pushError(issues, `poll.options[${i}].text`, `Opção duplicada: "${o.text}".`)
        }
        seen.add(norm)
      })
      if (poll.selectableCount < 1 || poll.selectableCount > poll.options.length) {
        pushError(issues, 'poll.selectableCount', `selectableCount precisa estar entre 1 e ${poll.options.length}.`)
      }
      break
    }

    case 'location': {
      const loc = msg.location
      if (!loc) {
        pushError(issues, 'location', 'Localização não configurada.')
        break
      }
      // Fase 24.5 (MÉDIO): Number.isFinite pega NaN/Infinity — o range check
      // sozinho (`< -90 || > 90`) deixa passar NaN, porque as duas
      // comparações são false pra NaN.
      if (!Number.isFinite(loc.latitude) || loc.latitude < -90 || loc.latitude > 90) {
        pushError(issues, 'location.latitude', 'Latitude precisa estar entre -90 e 90.')
      }
      if (!Number.isFinite(loc.longitude) || loc.longitude < -180 || loc.longitude > 180) {
        pushError(issues, 'location.longitude', 'Longitude precisa estar entre -180 e 180.')
      }
      // (0,0) é o Golfo da Guiné — o valor default de LocationEditor.tsx
      // quando o usuário nunca preencheu ou limpou o campo (Number('') → 0).
      // Nunca é uma localização de negócio real; tratar como "não preenchido".
      if (loc.latitude === 0 && loc.longitude === 0) {
        pushError(issues, 'location', 'Preencha as coordenadas reais — (0, 0) é o valor padrão, não uma localização real.')
      }
      break
    }

    case 'contact': {
      const contacts = msg.contact?.contacts ?? []
      const lim = INTERACTIVE_LIMITS.contact
      if (contacts.length < lim.minContacts || contacts.length > lim.maxContacts) {
        pushError(issues, 'contact.contacts', `Exige entre ${lim.minContacts} e ${lim.maxContacts} contatos (tem ${contacts.length}).`)
      }
      contacts.forEach((c, i) => {
        const path = `contact.contacts[${i}]`
        if (!c.fullName || c.fullName.trim().length === 0) {
          pushError(issues, `${path}.fullName`, 'Nome não pode ficar vazio.')
        }
        if (!/^\+?\d{10,13}$/.test(c.phone.replace(/[\s()-]/g, ''))) {
          pushError(issues, `${path}.phone`, 'Telefone inválido — use DDI+DDD+número (10 a 13 dígitos).')
        }
        if (c.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) {
          pushError(issues, `${path}.email`, 'E-mail inválido.')
        }
      })
      break
    }

    default: {
      // Nunca deveria chegar aqui com os 8 kinds cobertos — defensivo pra
      // versões futuras do payload que este código ainda não conhece.
      pushWarning(issues, 'kind', `Tipo desconhecido: "${msg.kind}".`)
    }
  }

  return issues
}

export function hasErrors(issues: ValidationIssue[]): boolean {
  return issues.some(i => i.severity === 'error')
}
