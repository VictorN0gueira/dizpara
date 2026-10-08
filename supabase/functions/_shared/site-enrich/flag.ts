// Flag do enriquecimento de leads pelo site do próprio lead (BUSINESS_SITE_ENRICH). Lido por DOIS lugares — o worker
// `enrich-lead-website` e o gancho de `collect-leads` — por isso mora aqui: os dois nunca divergem sobre o que "ligado" significa.
// Só o valor literal "on" liga. O flag nasce DESLIGADO: ligar exige a ordem do dono e o texto legal aprovado (docs/ENV.md).
//
// Lançamento escalonado: BUSINESS_SITE_ENRICH_ORGS (ids de organização separados por vírgula) restringe o recurso às organizações
// listadas. Sem a lista, vale para todas. É o que permite provar o worker em produção só com a organização do dono, sem tocar em lead
// de cliente antes do OK jurídico. Lista preenchida só com lixo NÃO liga para todo mundo (falha fechada).

type GetEnv = (key: string) => string | undefined
const denoEnv: GetEnv = (key) => Deno.env.get(key)

export function siteEnrichEnabled(getEnv: GetEnv = denoEnv): boolean {
  return (getEnv('BUSINESS_SITE_ENRICH') ?? '').trim().toLowerCase() === 'on'
}

export function siteEnrichEnabledForOrg(orgId: string, getEnv: GetEnv = denoEnv): boolean {
  if (!siteEnrichEnabled(getEnv)) return false
  const list = (getEnv('BUSINESS_SITE_ENRICH_ORGS') ?? '').trim()
  if (!list) return true
  const wanted = (orgId ?? '').trim().toLowerCase()
  if (!wanted) return false
  return list.split(',').some((item) => item.trim().toLowerCase() === wanted)
}
