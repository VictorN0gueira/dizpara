import { useQuery } from '@tanstack/react-query'
import { useOrg } from '@/app/providers/OrgContext'
import { fetchSiteEnrichStatus } from '@/shared/lib/siteEnrichmentApi'
import type { SiteEnrichStatus } from '@/shared/lib/siteEnrichment'

export const SITE_ENRICH_STATUS_KEY = 'site-enrich-status'

/**
 * Estado do enriquecimento pelo site para a organização de quem está logado: se o recurso está liberado, se este usuário pode usá-lo e
 * a cota do mês. UMA queryKey para a tela inteira (modal do lead e barra em massa leem o mesmo cache). Falha = desligado (o botão some).
 */
export function useSiteEnrichStatus() {
  const { org } = useOrg()
  return useQuery<SiteEnrichStatus>({
    queryKey: [SITE_ENRICH_STATUS_KEY, org?.id],
    queryFn: fetchSiteEnrichStatus,
    enabled: !!org?.id,
    staleTime: 60_000,
  })
}
