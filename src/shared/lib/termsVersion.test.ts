import { describe, expect, it } from 'vitest'
import {
  formatTermsDate, isTermsVersionAccepted, termsChangesForDisplay, termsChangesSince, termsEffectiveLine,
  TERMS_CHANGES, TERMS_CHANGES_COLLAPSED_COUNT, TERMS_NOTICE_DAYS, TERMS_PUBLISHED_AT, TERMS_RELEASE, TERMS_VERSION,
  type TermsRelease,
} from './termsVersion'

// Todas as versões já publicadas, da mais antiga para a mais nova. A atual TEM que ser a última e maior que todas as outras: o
// servidor (record_terms_acceptance, migration 589) e o cliente comparam como TEXTO ordenado, então uma versão "mais nova" que
// ordena ANTES da anterior (ex.: '2026-10-05-accept' < '2026-10-accept', porque '0' < 'a') não força o re-aceite e, pior, o servidor
// a trata como regressão. Quem publicar uma nova versão acrescenta aqui — e este teste falha se a ordem estiver errada.
const PUBLISHED_VERSIONS = ['2026-05-accept', '2026-07-accept', '2026-09-accept', '2026-10-accept', '2026-10b-accept', '2026-10c-accept', '2026-10d-accept', '2026-10e-accept']

describe('TERMS_VERSION (versão publicada)', () => {
  it('segue o formato AAAA-MM[letra]-accept (o servidor e o cliente só ordenam certo assim)', () => {
    for (const v of [...PUBLISHED_VERSIONS, TERMS_VERSION]) expect(v).toMatch(/^\d{4}-\d{2}[a-z]?-accept$/)
  })

  it('a data de publicação (dd/mm/aaaa, horário de Brasília) e o resumo do que mudou existem para o modal', () => {
    expect(TERMS_PUBLISHED_AT).toMatch(/^\d{2}\/\d{2}\/\d{4}$/)
    expect(TERMS_CHANGES.length).toBeGreaterThan(0)
    for (const change of TERMS_CHANGES) {
      expect(change.text.trim().length).toBeGreaterThan(10)
      expect(change.text).not.toMatch(/\bUTC\b/) // o produto fala em horário de Brasília, nunca em padrão internacional
    }
  })

  it('é a última versão publicada', () => {
    expect(TERMS_VERSION).toBe(PUBLISHED_VERSIONS[PUBLISHED_VERSIONS.length - 1])
  })

  it('a lista está em ordem estritamente crescente pelo mesmo critério do servidor (comparação bit a bit, como COLLATE "C")', () => {
    for (let i = 1; i < PUBLISHED_VERSIONS.length; i++) {
      expect(PUBLISHED_VERSIONS[i] > PUBLISHED_VERSIONS[i - 1]).toBe(true)
    }
  })

  it('quem aceitou QUALQUER versão anterior precisa aceitar a atual (o bump realmente força o re-aceite)', () => {
    for (const old of PUBLISHED_VERSIONS.slice(0, -1)) {
      expect(isTermsVersionAccepted(old, TERMS_VERSION)).toBe(false)
    }
  })

  it('quem já aceitou a atual não vê o modal de novo (recarregar, entrar de novo, aba nova)', () => {
    expect(isTermsVersionAccepted(TERMS_VERSION, TERMS_VERSION)).toBe(true)
  })

  it('ABA ANTIGA (bundle com a versão anterior) com o perfil já na versão nova: NÃO reabre o modal (o incidente de 03/10)', () => {
    for (let i = 0; i < PUBLISHED_VERSIONS.length - 1; i++) {
      expect(isTermsVersionAccepted(TERMS_VERSION, PUBLISHED_VERSIONS[i])).toBe(true)
    }
  })
})

describe('revisão dentro do mesmo mês (sufixo de letra antes de "-accept")', () => {
  it('2026-10b vem DEPOIS de 2026-10 e ANTES de 2026-11 (o hífen ordena antes de qualquer letra)', () => {
    expect(isTermsVersionAccepted('2026-10-accept', '2026-10b-accept')).toBe(false)
    expect(isTermsVersionAccepted('2026-10b-accept', '2026-10-accept')).toBe(true)
    expect(isTermsVersionAccepted('2026-10b-accept', '2026-11-accept')).toBe(false)
    expect(isTermsVersionAccepted('2026-11-accept', '2026-10b-accept')).toBe(true)
  })

  it('revisões seguintes do mesmo mês continuam em ordem (b < c < d)', () => {
    expect(isTermsVersionAccepted('2026-10b-accept', '2026-10c-accept')).toBe(false)
    expect(isTermsVersionAccepted('2026-10c-accept', '2026-10b-accept')).toBe(true)
    expect(isTermsVersionAccepted('2026-10c-accept', '2026-10d-accept')).toBe(false)
    expect(isTermsVersionAccepted('2026-10d-accept', '2026-10c-accept')).toBe(true)
    expect(isTermsVersionAccepted('2026-10d-accept', '2026-10e-accept')).toBe(false)
    expect(isTermsVersionAccepted('2026-10e-accept', '2026-10d-accept')).toBe(true)
  })

  it('armadilha: sufixo de DATA depois do mês ordena ANTES da versão sem sufixo e NÃO força o re-aceite', () => {
    // Documenta por que o esquema é "letra", e não "dia": '2026-10-05-accept' < '2026-10-accept' ('0' < 'a').
    expect('2026-10-05-accept' < '2026-10-accept').toBe(true)
    expect(isTermsVersionAccepted('2026-10-accept', '2026-10-05-accept')).toBe(true)
  })

  it('valor de backfill (sem "-accept") nunca conta, nem com sufixo de letra', () => {
    expect(isTermsVersionAccepted('2026-10b', '2026-10b-accept')).toBe(false)
    expect(isTermsVersionAccepted('2026-12b', '2026-10b-accept')).toBe(false)
  })
})

// Incidente de 2026-10-03: depois de publicar '2026-10-accept', uma ABA ANTIGA (código velho, constante '2026-09-accept') via o perfil
// em '2026-10-accept', achava que os termos não estavam aceitos e reabria o modal bloqueante — e o aceite nela gravava a versão antiga
// por cima (corrigido no servidor pela migration 589). O código NOVO precisa tratar "perfil mais novo que o meu bundle" como aceito.
describe('isTermsVersionAccepted', () => {
  const CURRENT = '2026-10-accept'

  it('aceita quando a versão do perfil é exatamente a atual', () => {
    expect(isTermsVersionAccepted('2026-10-accept', CURRENT)).toBe(true)
  })

  it('não aceita sem versão gravada (nunca aceitou)', () => {
    expect(isTermsVersionAccepted(null, CURRENT)).toBe(false)
    expect(isTermsVersionAccepted(undefined, CURRENT)).toBe(false)
    expect(isTermsVersionAccepted('', CURRENT)).toBe(false)
  })

  it('não aceita uma versão ANTERIOR: quem aceitou os termos antigos precisa aceitar os novos', () => {
    expect(isTermsVersionAccepted('2026-09-accept', CURRENT)).toBe(false)
    expect(isTermsVersionAccepted('2026-07-accept', CURRENT)).toBe(false)
  })

  it('aceita quando o perfil tem versão MAIS NOVA que a do bundle (aba desatualizada não pede aceite de novo)', () => {
    expect(isTermsVersionAccepted('2026-11-accept', CURRENT)).toBe(true)
    expect(isTermsVersionAccepted('2027-01-accept', '2026-10-accept')).toBe(true)
  })

  it('o hífen não confunde a ordem: 2026-10 vem depois de 2026-09, não antes', () => {
    expect(isTermsVersionAccepted('2026-10-accept', '2026-09-accept')).toBe(true)
    expect(isTermsVersionAccepted('2026-09-accept', '2026-10-accept')).toBe(false)
  })

  it('valores de backfill (sem "-accept", migration 093) NUNCA contam como aceite, nem se parecerem "mais novos"', () => {
    expect(isTermsVersionAccepted('2026-05', CURRENT)).toBe(false)
    expect(isTermsVersionAccepted('2026-12', CURRENT)).toBe(false)
    expect(isTermsVersionAccepted('2026-10', CURRENT)).toBe(false)
  })
})

// "O que mudou" do modal: cada item diz em qual versão entrou, para o modal mostrar só o que é novo PARA QUEM JÁ ACEITOU uma versão
// anterior (a lista acumulava todas as versões e o modal ficava gigante, cortado em tela comum — 2026-10-07).
describe('TERMS_CHANGES (itens por versão)', () => {
  it('todo item tem uma versão publicada em "since" (formato AAAA-MM[letra]-accept) e texto', () => {
    for (const change of TERMS_CHANGES) {
      expect(change.since).toMatch(/^\d{4}-\d{2}[a-z]?-accept$/)
      expect(PUBLISHED_VERSIONS).toContain(change.since)
      expect(change.since <= TERMS_VERSION).toBe(true)
    }
  })

  it('TODA versão nova traz ao menos 1 item próprio: quem aceitou a anterior nunca vê um "O que mudou" vazio', () => {
    expect(TERMS_CHANGES.some(c => c.since === TERMS_VERSION)).toBe(true)
  })

  it('recolhido mostra no máximo 3 itens (o botão "ver mais" só faz sentido acima disso)', () => {
    expect(TERMS_CHANGES_COLLAPSED_COUNT).toBe(3)
  })
})

describe('termsChangesSince', () => {
  const CHANGES = [
    { since: '2026-10b-accept', text: 'item da 10b' },
    { since: '2026-10c-accept', text: 'item da 10c' },
    { since: '2026-10d-accept', text: 'item da 10d' },
  ]
  const texts = (accepted: string | null | undefined) => termsChangesSince(accepted, CHANGES).map(c => c.text)

  it('quem aceitou a versão anterior vê só o que entrou depois', () => {
    expect(texts('2026-10c-accept')).toEqual(['item da 10d'])
  })

  it('quem aceitou uma versão mais antiga vê tudo o que entrou depois dela, na ordem original', () => {
    expect(texts('2026-10b-accept')).toEqual(['item da 10c', 'item da 10d'])
    expect(texts('2026-09-accept')).toEqual(['item da 10b', 'item da 10c', 'item da 10d'])
  })

  it('sem versão aceita (nunca aceitou) ou valor de backfill (sem "-accept"): mostra TUDO, nada é escondido por engano', () => {
    expect(texts(null)).toHaveLength(3)
    expect(texts(undefined)).toHaveLength(3)
    expect(texts('')).toHaveLength(3)
    expect(texts('2026-05')).toHaveLength(3)
    expect(texts('2026-12b')).toHaveLength(3)
  })

  it('perfil com versão IGUAL ou mais nova que todos os itens (aba antiga): nunca devolve lista vazia, cai em tudo', () => {
    expect(texts('2026-10d-accept')).toHaveLength(3)
    expect(texts('2026-11-accept')).toHaveLength(3)
  })

  it('usa a mesma ordenação bit a bit do servidor: a letra vem depois do mês, e o mês seguinte depois de tudo', () => {
    expect(texts('2026-10-accept')).toHaveLength(3) // 10 < 10b: tudo é novo
    expect(texts('2026-10b-accept')).toEqual(['item da 10c', 'item da 10d'])
  })

  it('com os itens reais: quem aceitou a versão ANTERIOR vê só os itens da versão atual', () => {
    const previous = PUBLISHED_VERSIONS[PUBLISHED_VERSIONS.length - 2]
    const shown = termsChangesSince(previous)
    expect(shown.length).toBeGreaterThan(0)
    expect(shown.every(c => c.since === TERMS_VERSION)).toBe(true)
  })
})

// Ordem de exibição: o MAIS NOVO primeiro. A nova coleta de dado (ex.: BSUID em 10d) não pode ficar escondida atrás de "Ver todas as
// mudanças" para quem aceitou uma versão antiga (condição do parecer jurídico de 07/10/2026, item 4.8).
describe('termsChangesForDisplay', () => {
  const CHANGES = [
    { since: '2026-10b-accept', text: 'b1' },
    { since: '2026-10b-accept', text: 'b2' },
    { since: '2026-10c-accept', text: 'c1' },
    { since: '2026-10d-accept', text: 'd1' },
  ]
  const texts = (accepted: string | null | undefined) => termsChangesForDisplay(accepted, CHANGES).map(c => c.text)

  it('versão mais nova primeiro; dentro da mesma versão, a ordem original', () => {
    expect(texts('2026-09-accept')).toEqual(['d1', 'c1', 'b1', 'b2'])
  })

  it('respeita o filtro por versão aceita (só o que é novo)', () => {
    expect(texts('2026-10c-accept')).toEqual(['d1'])
    expect(texts('2026-10b-accept')).toEqual(['d1', 'c1'])
  })

  it('sem versão aceita reconhecível: tudo, também com o mais novo primeiro', () => {
    expect(texts(null)).toEqual(['d1', 'c1', 'b1', 'b2'])
  })

  it('não altera a lista original (imutável)', () => {
    const before = CHANGES.map(c => c.text)
    termsChangesForDisplay('2026-09-accept', CHANGES)
    expect(CHANGES.map(c => c.text)).toEqual(before)
  })

  it('com os itens reais: os itens da versão atual aparecem entre os primeiros recolhidos, para QUALQUER versão aceita antiga', () => {
    const atuais = TERMS_CHANGES.filter(c => c.since === TERMS_VERSION)
    expect(atuais.length).toBeLessThanOrEqual(TERMS_CHANGES_COLLAPSED_COUNT)
    for (const aceita of PUBLISHED_VERSIONS.slice(0, -1)) {
      const recolhido = termsChangesForDisplay(aceita).slice(0, TERMS_CHANGES_COLLAPSED_COUNT).map(c => c.text)
      for (const item of atuais) expect(recolhido).toContain(item.text)
    }
  })
})

// Data de VIGÊNCIA (separada da de publicação): a seção 10 da Política promete e-mail 30 dias antes e bloqueio só na vigência.
describe('TERMS_RELEASE (data de vigência)', () => {
  const DAY = 24 * 60 * 60 * 1000

  it('as datas são ISO válidas com fuso, e a vigência nunca vem antes da publicação', () => {
    for (const iso of [TERMS_RELEASE.publishedAt, TERMS_RELEASE.effectiveAt]) {
      expect(Number.isNaN(Date.parse(iso))).toBe(false)
      expect(iso).toMatch(/[+-]\d{2}:\d{2}$/)
    }
    expect(Date.parse(TERMS_RELEASE.effectiveAt)).toBeGreaterThanOrEqual(Date.parse(TERMS_RELEASE.publishedAt))
  })

  it('relevante: vigência >= publicação + 30 dias; informativa: vigência = publicação', () => {
    const diff = Date.parse(TERMS_RELEASE.effectiveAt) - Date.parse(TERMS_RELEASE.publishedAt)
    if (TERMS_RELEASE.kind === 'relevante') expect(diff).toBeGreaterThanOrEqual(TERMS_NOTICE_DAYS * DAY)
    else expect(diff).toBe(0)
  })

  it('TERMS_PUBLISHED_AT é a data de publicação em Brasília (dd/mm/aaaa)', () => {
    expect(TERMS_PUBLISHED_AT).toBe(formatTermsDate(TERMS_RELEASE.publishedAt))
    expect(TERMS_PUBLISHED_AT).toBe('08/10/2026')
  })

  it('formatTermsDate usa Brasília, não UTC', () => {
    expect(formatTermsDate('2026-10-07T00:30:00-03:00')).toBe('07/10/2026')
    expect(formatTermsDate('2026-10-07T02:30:00Z')).toBe('06/10/2026') // 23:30 de 06/10 em Brasília
  })

  it('termsEffectiveLine só aparece quando a vigência é DEPOIS da publicação', () => {
    const informativa: TermsRelease = { kind: 'informativa', publishedAt: '2026-10-07T00:00:00-03:00', effectiveAt: '2026-10-07T00:00:00-03:00', inForceVersion: '2026-10c-accept' }
    const relevante: TermsRelease = { kind: 'relevante', publishedAt: '2026-10-07T00:00:00-03:00', effectiveAt: '2026-11-06T00:00:00-03:00', inForceVersion: '2026-10c-accept' }
    expect(termsEffectiveLine(informativa)).toBeNull()
    expect(termsEffectiveLine(relevante)).toBe('Em vigor a partir de 06/11/2026')
  })

  // 2026-10e: enriquecimento de leads pelo site. Nova FONTE de dado (site do lead) e novos campos (perfis sociais, link de WhatsApp) =>
  // 'relevante': e-mail 30 dias antes + a funcionalidade só abre para os clientes na vigência (runbook aviso-mudanca-termos.md).
  it('a versão atual é RELEVANTE: vigência com pelo menos 30 dias de folga e aviso aos que aceitaram a versão anterior', () => {
    expect(TERMS_RELEASE.kind).toBe('relevante')
    expect(TERMS_RELEASE.inForceVersion).toBe(PUBLISHED_VERSIONS[PUBLISHED_VERSIONS.length - 2])
    expect(termsEffectiveLine()).toBe('Em vigor a partir de 12/11/2026')
  })

  it('a vigência cai às 00:00 de Brasília e com folga sobre os 30 dias (o e-mail pode sair alguns dias depois da publicação)', () => {
    expect(TERMS_RELEASE.effectiveAt).toBe('2026-11-12T00:00:00-03:00')
    const slack = Date.parse(TERMS_RELEASE.effectiveAt) - Date.parse(TERMS_RELEASE.publishedAt) - TERMS_NOTICE_DAYS * 24 * 60 * 60 * 1000
    expect(slack).toBeGreaterThanOrEqual(2 * 24 * 60 * 60 * 1000)
  })

  it('o item do "O que mudou" da versão atual descreve o enriquecimento pelo site e diz que só vale na vigência', () => {
    const atuais = TERMS_CHANGES.filter(c => c.since === TERMS_VERSION)
    expect(atuais.length).toBeGreaterThanOrEqual(1)
    const text = atuais.map(c => c.text).join(' ')
    expect(text).toMatch(/enriquecimento de leads pelo site/i)
    expect(text).toMatch(/vigência/i)
  })
})
