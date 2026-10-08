import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { siteEnrichEnabled, siteEnrichEnabledForOrg } from './flag.ts'

// O flag BUSINESS_SITE_ENRICH liga o enriquecimento pelo site do lead. Só o valor literal "on" liga: um erro de digitação
// ("true", "1", "enabled", "of") nunca pode ativar um crawler em produção por engano.

const env = (value: string | undefined) => (key: string) => (key === 'BUSINESS_SITE_ENRICH' ? value : 'on')

Deno.test('só "on" liga (sem diferenciar maiúsculas nem espaços nas pontas)', () => {
  for (const v of ['on', 'ON', ' On ', 'on\n']) assertEquals(siteEnrichEnabled(env(v)), true, JSON.stringify(v))
})

Deno.test('ausente, vazio, off e qualquer outro texto desligam', () => {
  for (const v of [undefined, '', '  ', 'off', 'true', '1', 'yes', 'enabled', 'onn', 'of', 'on,off']) {
    assertEquals(siteEnrichEnabled(env(v)), false, JSON.stringify(v))
  }
})

Deno.test('lê SÓ a variável BUSINESS_SITE_ENRICH (outra variável "on" não liga)', () => {
  assertEquals(siteEnrichEnabled((key) => (key === 'OUTRA_COISA' ? 'on' : undefined)), false)
})

// ── lançamento escalonado: BUSINESS_SITE_ENRICH_ORGS limita o recurso a organizações específicas ──────────────────────────────────
// Sem a lista, o flag vale para TODAS as organizações (lançamento completo). Com a lista, só para as listadas — é o que permite provar
// o worker em produção com a organização do dono sem tocar em lead de cliente antes de o texto legal ser aprovado.
const ORG_A = '1ebf2337-4e4e-4180-839b-3da2a7218f77'
const ORG_B = 'd4b012c5-a1ca-401b-b00d-28f732cc364b'
const envOrgs = (flag: string | undefined, orgs: string | undefined) => (key: string) =>
  key === 'BUSINESS_SITE_ENRICH' ? flag : key === 'BUSINESS_SITE_ENRICH_ORGS' ? orgs : undefined

Deno.test('flag ligado e SEM lista: vale para qualquer organização', () => {
  for (const orgs of [undefined, '', '   ']) assertEquals(siteEnrichEnabledForOrg(ORG_A, envOrgs('on', orgs)), true, JSON.stringify(orgs))
})

Deno.test('flag ligado COM lista: só as organizações listadas (sem diferenciar caixa nem espaços; lixo na lista é ignorado)', () => {
  assertEquals(siteEnrichEnabledForOrg(ORG_A, envOrgs('on', ORG_A)), true)
  assertEquals(siteEnrichEnabledForOrg(ORG_B, envOrgs('on', ORG_A)), false)
  assertEquals(siteEnrichEnabledForOrg(ORG_B, envOrgs('on', ` ${ORG_A.toUpperCase()} , ${ORG_B} ,, lixo `)), true)
  assertEquals(siteEnrichEnabledForOrg(ORG_A, envOrgs('on', ` ${ORG_A.toUpperCase()} , ${ORG_B} `)), true)
})

Deno.test('lista preenchida só com lixo NÃO liga para todo mundo (falha fechada)', () => {
  assertEquals(siteEnrichEnabledForOrg(ORG_A, envOrgs('on', 'lixo,, ;')), false)
})

Deno.test('flag desligado ganha da lista: organização listada continua desligada', () => {
  for (const flag of [undefined, '', 'off', 'true']) assertEquals(siteEnrichEnabledForOrg(ORG_A, envOrgs(flag, ORG_A)), false, String(flag))
})

Deno.test('id vazio/inválido nunca é habilitado quando há lista', () => {
  assertEquals(siteEnrichEnabledForOrg('', envOrgs('on', ORG_A)), false)
})
