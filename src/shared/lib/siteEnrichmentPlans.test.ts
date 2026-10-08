import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  SITE_ENRICH_LIMITS,
  SITE_ENRICH_OPENS_AT,
  isSiteEnrichOpen,
  siteEnrichDowngradeNote,
  siteEnrichOpensLabel,
  siteEnrichQuotaText,
  stripSiteEnrichDate,
} from './siteEnrichment'
import { TERMS_RELEASE } from './termsVersion'

// Enriquecimento pelo site nas telas de plano (landing, Billing, upgrade/downgrade): a cota por plano e a data em que o recurso abre
// existem em 3 lugares (banco, frontend, e-mails). Estes testes travam o frontend contra a migration 605 e as regras de data.

const PLAN_ORDER = ['basico', 'inicial', 'pro', 'business'] as const
const BEFORE = Date.parse('2026-11-11T23:59:59-03:00')
const AT = Date.parse('2026-11-12T00:00:00-03:00')

function repoRoot(): string {
  let dir = process.cwd()
  for (let level = 0; level < 6; level++) {
    if (existsSync(join(dir, 'supabase', 'migrations'))) return dir
    dir = dirname(dir)
  }
  throw new Error('Raiz do repositório (supabase/migrations) não encontrada a partir de ' + process.cwd())
}

/**
 * A definição VIVA de `plan_resource_limit` é a da migration de MAIOR número que a recria (o CASE já foi reescrito em 230, 417, 553, 560, 561, 566 e 605 — e
 * reescrita que esquece um ramo é a armadilha do CLAUDE.md). Ler sempre a 605 deixaria este teste verde mesmo se uma migration futura mudasse o valor ou
 * perdesse o ramo.
 */
function latestPlanResourceLimitMigration(root: string): { file: string; sql: string } {
  const dir = join(root, 'supabase', 'migrations')
  const files = readdirSync(dir)
    .filter((f) => /^\d+_.+\.sql$/.test(f))
    .sort((a, b) => parseInt(b, 10) - parseInt(a, 10))
  for (const file of files) {
    const sql = readFileSync(join(dir, file), 'utf8')
    if (/create\s+(or\s+replace\s+)?function\s+(public\.)?plan_resource_limit\s*\(/i.test(sql)) return { file, sql }
  }
  throw new Error('Nenhuma migration define plan_resource_limit')
}

describe('cota de enriquecimento por plano', () => {
  it('SITE_ENRICH_LIMITS == plan_resource_limit(…, lead_enrichment_monthly) da migration MAIS RECENTE que recria a função', () => {
    const { file, sql } = latestPlanResourceLimitMigration(repoRoot())
    const start = sql.indexOf("p_resource = 'lead_enrichment_monthly'")
    expect(start, `ramo lead_enrichment_monthly ausente em ${file}: a reescrita mais recente de plan_resource_limit perdeu o ramo (ou o mudou de forma)`).toBeGreaterThanOrEqual(0)
    const block = sql.slice(start, sql.indexOf('ELSE 0', start))
    const fromSql = PLAN_ORDER.map((plan) => {
      const match = new RegExp(`WHEN '${plan}'\\s+THEN\\s+(\\d+)`).exec(block)
      expect(match, `plano ${plan} ausente no ramo`).not.toBeNull()
      return Number(match![1])
    })
    expect(PLAN_ORDER.map((p) => SITE_ENRICH_LIMITS[p])).toEqual(fromSql)
  })

  it('cresce com o plano (nunca um plano maior com cota menor)', () => {
    const values = PLAN_ORDER.map((p) => SITE_ENRICH_LIMITS[p])
    expect([...values].sort((a, b) => a - b)).toEqual(values)
  })

  it('as cópias literais da cota em texto corrido (Ajuda e Changelog) acompanham SITE_ENRICH_LIMITS', () => {
    const fmt = (n: number) => n.toLocaleString('pt-BR')
    const spelled = `Básico ${fmt(SITE_ENRICH_LIMITS.basico)}, Starter ${fmt(SITE_ENRICH_LIMITS.inicial)}, Pro ${fmt(SITE_ENRICH_LIMITS.pro)} e Business ${fmt(SITE_ENRICH_LIMITS.business)}`
    for (const rel of ['Ajuda.tsx', 'Changelog.tsx']) {
      const source = readFileSync(join(repoRoot(), 'src', 'features', 'legal', rel), 'utf8')
      expect(source, `${rel} repete a cota à mão e divergiu de SITE_ENRICH_LIMITS`).toContain(spelled)
    }
  })
})

describe('abertura do recurso (vigência do texto legal)', () => {
  it('abre em 12/11/2026 00:00 no horário de Brasília', () => {
    expect(Date.parse(SITE_ENRICH_OPENS_AT)).toBe(AT)
  })

  it('é o MESMO instante da vigência dos Termos (TERMS_RELEASE.effectiveAt): quem remarca uma remarca a outra', () => {
    // O gate de termos e a Ajuda leem TERMS_RELEASE; a Landing, a Billing, os e-mails e o Changelog leem SITE_ENRICH_OPENS_AT. Sem este teste, remarcar
    // só a vigência dos Termos deixaria o resto anunciando a data antiga com tudo verde (o banco, `site_enrich_config.effective_at`, é a 3ª cópia).
    expect(Date.parse(SITE_ENRICH_OPENS_AT)).toBe(Date.parse(TERMS_RELEASE.effectiveAt))
  })

  it('isSiteEnrichOpen: fechado um segundo antes, aberto na vigência e depois', () => {
    expect(isSiteEnrichOpen(BEFORE)).toBe(false)
    expect(isSiteEnrichOpen(AT)).toBe(true)
    expect(isSiteEnrichOpen(AT + 86_400_000)).toBe(true)
  })

  it('siteEnrichOpensLabel: a data em formato brasileiro', () => {
    expect(siteEnrichOpensLabel()).toBe('a partir de 12/11/2026')
  })
})

describe('siteEnrichDowngradeNote (diálogo de downgrade do Billing)', () => {
  it('só avisa quando a cota realmente diminui', () => {
    expect(siteEnrichDowngradeNote('basico', 'inicial', AT)).toBeNull()
    expect(siteEnrichDowngradeNote('pro', 'pro', AT)).toBeNull()
  })

  it('com o recurso aberto explica o efeito: o uso do mês continua contando e novos pedidos pausam acima do novo limite', () => {
    const note = siteEnrichDowngradeNote('pro', 'inicial', AT)
    expect(note).toContain('2.600')
    expect(note).toContain('900')
    expect(note).toMatch(/já usou neste mês continua contando/i)
    expect(note).toMatch(/próximo mês/i)
  })

  it('antes da abertura diz a data e não promete efeito imediato', () => {
    const note = siteEnrichDowngradeNote('business', 'basico', BEFORE)
    expect(note).toContain('a partir de 12/11/2026')
    expect(note).toContain('30.000')
    expect(note).toContain('400')
    expect(note).not.toMatch(/já usou neste mês/i)
  })
})

describe('stripSiteEnrichDate (organização que já tem o recurso liberado antes da vigência)', () => {
  it('tira a data das 3 formas do texto: bullet, linha da matriz e parêntese composto', () => {
    expect(stripSiteEnrichDate(siteEnrichQuotaText('inicial', BEFORE))).toBe('900 leituras/mês')
    expect(stripSiteEnrichDate('Enriquecimento de leads pelo site: 900 leituras/mês (a partir de 12/11/2026)')).toBe('Enriquecimento de leads pelo site: 900 leituras/mês')
    expect(stripSiteEnrichDate('Enriquecimento de leads pelo site (leituras/mês, a partir de 12/11/2026)')).toBe('Enriquecimento de leads pelo site (leituras/mês)')
    expect(stripSiteEnrichDate('Usar o botão (usa a cota mensal da organização; a partir de 12/11/2026)')).toBe('Usar o botão (usa a cota mensal da organização)')
  })

  it('não mexe em texto sem a data', () => {
    expect(stripSiteEnrichDate('Leads capturados/mês via Google Maps')).toBe('Leads capturados/mês via Google Maps')
    expect(stripSiteEnrichDate('Enriquecimento de leads pelo site (leituras/mês)')).toBe('Enriquecimento de leads pelo site (leituras/mês)')
  })
})

describe('siteEnrichQuotaText', () => {
  it('antes da abertura anuncia a data (a funcionalidade ainda não está liberada ao cliente)', () => {
    expect(siteEnrichQuotaText('inicial', BEFORE)).toBe('900 leituras/mês (a partir de 12/11/2026)')
  })

  it('depois da abertura some o aviso de data', () => {
    expect(siteEnrichQuotaText('inicial', AT)).toBe('900 leituras/mês')
  })

  it('formata milhar em português e cobre os 4 planos', () => {
    expect(siteEnrichQuotaText('basico', AT)).toBe('400 leituras/mês')
    expect(siteEnrichQuotaText('pro', AT)).toBe('2.600 leituras/mês')
    expect(siteEnrichQuotaText('business', AT)).toBe('30.000 leituras/mês')
  })
})
