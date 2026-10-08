// Cota de enriquecimento de leads pelo site por plano + data de abertura do recurso (usadas nos e-mails de compra e troca de plano).
// Os mesmos valores vivem no banco (migration 605, `plan_resource_limit`) e no frontend (src/shared/lib/siteEnrichment.ts): espelho manual
// sem teste vira divergência silenciosa (CLAUDE.md). Estes testes leem os dois lados e falham se algo divergir.

import { assertEquals, assert } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { LEAD_ENRICHMENT_LIMITS, SITE_ENRICH_OPENS_AT, isSiteEnrichOpen } from './plan-limits.ts'

const PLANS = ['basico', 'inicial', 'pro', 'business'] as const

// A definição VIVA de plan_resource_limit é a da migration de MAIOR número que a recria (o CASE já foi reescrito em 230, 417, 553, 560, 561, 566 e 605;
// reescrita que esquece um ramo é a armadilha do CLAUDE.md). Ler sempre a 605 deixaria o teste verde mesmo se uma migration futura mudasse o valor.
async function latestPlanResourceLimitMigration(): Promise<{ file: string; sql: string }> {
  const dir = new URL('../../migrations/', import.meta.url)
  const names: string[] = []
  for await (const entry of Deno.readDir(dir)) {
    if (entry.isFile && /^\d+_.+\.sql$/.test(entry.name)) names.push(entry.name)
  }
  names.sort((a, b) => parseInt(b, 10) - parseInt(a, 10))
  for (const name of names) {
    const sql = await Deno.readTextFile(new URL(name, dir))
    if (/create\s+(or\s+replace\s+)?function\s+(public\.)?plan_resource_limit\s*\(/i.test(sql)) return { file: name, sql }
  }
  throw new Error('Nenhuma migration define plan_resource_limit')
}

Deno.test('LEAD_ENRICHMENT_LIMITS == plan_resource_limit(…, lead_enrichment_monthly) da migration MAIS RECENTE que recria a função', async () => {
  const { file, sql } = await latestPlanResourceLimitMigration()
  const start = sql.indexOf("p_resource = 'lead_enrichment_monthly'")
  assert(start >= 0, `ramo lead_enrichment_monthly ausente em ${file}: a reescrita mais recente de plan_resource_limit perdeu o ramo (ou o mudou de forma)`)
  const block = sql.slice(start, sql.indexOf('ELSE 0', start))
  const fromSql = PLANS.map((plan) => {
    const m = new RegExp(`WHEN '${plan}'\\s+THEN\\s+(\\d+)`).exec(block)
    assert(m, `plano ${plan} ausente no ramo`)
    return Number(m![1])
  })
  assertEquals(PLANS.map((p) => LEAD_ENRICHMENT_LIMITS[p]), fromSql)
})

Deno.test('espelho do frontend: mesmos limites e mesma data de abertura que src/shared/lib/siteEnrichment.ts', async () => {
  const front = await Deno.readTextFile(new URL('../../../src/shared/lib/siteEnrichment.ts', import.meta.url))
  const date = /SITE_ENRICH_OPENS_AT\s*=\s*'([^']+)'/.exec(front)
  assert(date, 'SITE_ENRICH_OPENS_AT não encontrada no frontend')
  assertEquals(SITE_ENRICH_OPENS_AT, date![1])
  const limits = /SITE_ENRICH_LIMITS:[^=]*=\s*\{([^}]+)\}/.exec(front)
  assert(limits, 'SITE_ENRICH_LIMITS não encontrada no frontend')
  for (const plan of PLANS) {
    const m = new RegExp(`${plan}:\\s*(\\d+)`).exec(limits![1])
    assert(m, `plano ${plan} ausente no frontend`)
    assertEquals(LEAD_ENRICHMENT_LIMITS[plan], Number(m![1]), `plano ${plan}`)
  }
})

Deno.test('isSiteEnrichOpen: fechado antes da vigência (12/11/2026 00:00 em Brasília), aberto na vigência e depois', () => {
  const at = Date.parse('2026-11-12T00:00:00-03:00')
  assertEquals(Date.parse(SITE_ENRICH_OPENS_AT), at)
  assertEquals(isSiteEnrichOpen(at - 1000), false)
  assertEquals(isSiteEnrichOpen(at), true)
  assertEquals(isSiteEnrichOpen(at + 86_400_000), true)
})
