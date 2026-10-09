import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CircleNotch, FacebookLogo, Globe, InstagramLogo, LinkedinLogo, WhatsappLogo } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { invalidateLeads } from '@/shared/lib/invalidate'
import { Button } from '@/shared/ui/button'
import { SITE_ENRICH_STATUS_KEY, useSiteEnrichStatus } from '@/shared/hooks/useSiteEnrichStatus'
import { requestSiteEnrichment } from '@/shared/lib/siteEnrichmentApi'
import {
  describeEnrichmentCompletion,
  describeSiteEnrichResult,
  formatSiteEnrichedAt,
  safeSocialHref,
  SITE_ENRICH_WAIT_MAX_MS,
  siteEnrichResultLabel,
  type SocialKind,
} from '@/shared/lib/siteEnrichment'
import type { DbLead } from '@/shared/types/database'

// Bloco "Enriquecer pelo site" do modal do lead (migrations 605–607): o que a leitura do site público do lead já achou (redes sociais,
// origem do e-mail, última leitura) e o botão para pedir uma nova. A elegibilidade, a cota e a permissão são do SERVIDOR; aqui o botão
// só aparece quando o recurso está liberado para a organização e este usuário pode usá-lo.
//
// O e-mail e a origem dele vêm do `lead` que o PAI passa (o Realtime da lista o mantém fresco), nunca da consulta deste bloco — senão o
// selo "E-mail encontrado no site" podia contradizer um e-mail recém-editado. A consulta daqui cobre só o que o pai não carrega.

interface LeadSiteData {
  instagram_url: string | null
  facebook_url: string | null
  linkedin_url: string | null
  whatsapp_link: string | null
  site_enriched_at: string | null
  site_enriched_result: string | null
}

const POLL_MS = 5_000
// O prazo cobre as 3 tentativas do servidor (ver SITE_ENRICH_WAIT_MAX_MS). Alguns motivos (pagamento pendente, recurso desligado, domínio
// bloqueado, falha do worker) encerram a fila SEM marcar o lead: aí a marca nunca muda e este aviso é o único retorno. Site fora do ar NÃO
// cai aqui: depois das 3 tentativas o lead é marcado como falho e o toast de erro aparece.
const WAIT_TIMEOUT_MESSAGE = 'Ainda sem resultado. Em alguns casos (como o recurso indisponível no momento) o lead não chega a ser marcado. Tente de novo mais tarde.'

const SOCIALS: Array<{ kind: SocialKind; field: keyof LeadSiteData; Icon: typeof InstagramLogo }> = [
  { kind: 'instagram', field: 'instagram_url', Icon: InstagramLogo },
  { kind: 'facebook', field: 'facebook_url', Icon: FacebookLogo },
  { kind: 'linkedin', field: 'linkedin_url', Icon: LinkedinLogo },
  { kind: 'whatsapp', field: 'whatsapp_link', Icon: WhatsappLogo },
]

/** "instagram.com/loja" — o link sem esquema nem "www.", só para exibir. */
function displayUrl(href: string): string {
  const url = new URL(href)
  return `${url.hostname.replace(/^www\./, '')}${url.pathname.replace(/\/$/, '')}`
}

interface Props {
  lead: Pick<DbLead, 'id' | 'website' | 'email' | 'email_source'>
  /** Só os testes mudam estes dois (padrão: consulta a cada 5 s, desiste em 3 min). */
  pollMs?: number
  waitMaxMs?: number
}

export function LeadSiteEnrichment({ lead, pollMs = POLL_MS, waitMaxMs = SITE_ENRICH_WAIT_MAX_MS }: Props) {
  const qc = useQueryClient()
  const { data: status } = useSiteEnrichStatus()
  const [requesting, setRequesting] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const baseline = useRef<string | null>(null)

  const { data } = useQuery<LeadSiteData | null>({
    queryKey: ['lead-site-data', lead.id],
    queryFn: async () => {
      const { data: row, error } = await supabase
        .from('leads')
        .select('instagram_url, facebook_url, linkedin_url, whatsapp_link, site_enriched_at, site_enriched_result')
        .eq('id', lead.id)
        .maybeSingle()
      if (error) throw error
      return row as LeadSiteData | null
    },
    staleTime: 30_000,
    refetchInterval: waiting ? pollMs : false,
  })

  // O pai pode passar OUTRO lead sem remontar o bloco (link direto `?id=`, Realtime): a espera e o baseline eram do lead anterior e
  // dariam toast falso ou botão preso no novo. O pai também usa `key={lead.id}`; isto é a segunda barreira.
  useEffect(() => {
    setWaiting(false)
    baseline.current = null
  }, [lead.id])

  // A leitura terminou quando a marca gravada no lead mudou desde o pedido (compara com o que existia ao clicar, sem depender do relógio do
  // navegador). A marca muda também quando a leitura FALHOU ou foi pulada — o aviso segue o desfecho real, nunca um "concluída" genérico.
  useEffect(() => {
    if (!waiting || !data) return
    if ((data.site_enriched_at ?? null) !== baseline.current) {
      setWaiting(false)
      invalidateLeads(qc)
      const outcome = describeEnrichmentCompletion(data.site_enriched_result)
      toast[outcome.kind](outcome.message)
    }
  }, [waiting, data, qc])

  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => {
      setWaiting(false)
      toast.info(WAIT_TIMEOUT_MESSAGE)
    }, waitMaxMs)
    return () => clearTimeout(timer)
  }, [waiting, waitMaxMs])

  async function handleRequest() {
    // Sem os dados do lead carregados o baseline sairia nulo e a primeira resposta com marca preenchida viraria "terminou" na hora.
    if (requesting || waiting || data === undefined) return
    const before = data?.site_enriched_at ?? null
    setRequesting(true)
    try {
      const result = await requestSiteEnrichment([lead.id])
      const outcome = describeSiteEnrichResult(result, 1)
      toast[outcome.kind](outcome.message)
      qc.invalidateQueries({ queryKey: [SITE_ENRICH_STATUS_KEY] })
      if (result.ok && result.enqueued > 0) {
        baseline.current = before
        setWaiting(true)
      }
    } finally {
      setRequesting(false)
    }
  }

  const links = SOCIALS.flatMap(({ kind, field, Icon }) => {
    const href = safeSocialHref(data?.[field], kind)
    return href ? [{ kind, href, Icon }] : []
  })
  const readLabel = siteEnrichResultLabel(data?.site_enriched_result)
  const readAt = formatSiteEnrichedAt(data?.site_enriched_at)
  const canRequest = !!status?.enabled && !!status.can_enrich && !!lead.website?.trim()
  const quotaHint = status?.quota_limit !== undefined ? `Usa 1 da cota do mês (${status.quota_used ?? 0} de ${status.quota_limit}).` : null

  return (
    <div className="space-y-1.5 mt-2">
      {links.map(({ kind, href, Icon }) => (
        <div key={kind} className="flex items-center gap-2.5 text-sm">
          <span className="text-muted-foreground flex-shrink-0"><Icon size={14} /></span>
          <a href={href} target="_blank" rel="noopener noreferrer" className="text-foreground hover:text-brand-blue transition-colors truncate">
            {displayUrl(href)}
          </a>
        </div>
      ))}
      {lead.email && lead.email_source === 'website' && (
        <p className="text-[10px] text-muted-foreground/70 italic flex items-center gap-1">
          <Globe size={9} /> E-mail encontrado no site do lead
        </p>
      )}
      {readLabel && readAt && (
        <p className="text-[10px] text-muted-foreground/70">{readLabel} · {readAt}</p>
      )}
      {canRequest && (
        <div className="space-y-1">
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs"
            disabled={requesting || waiting || data === undefined}
            aria-busy={requesting || waiting}
            onClick={handleRequest}
            title="Lê a página inicial e as páginas de contato do site do lead (respeitando o robots.txt) para achar e-mail e redes sociais."
          >
            {requesting || waiting ? <CircleNotch size={13} className="animate-spin" /> : <Globe size={13} />}
            {waiting ? 'Lendo o site…' : 'Enriquecer pelo site'}
          </Button>
          {/* o custo e o andamento em TEXTO (não só em title): teclado, toque e leitor de tela não alcançam o title */}
          {quotaHint && <p className="text-[10px] text-muted-foreground/70">{quotaHint}</p>}
          <p role="status" aria-live="polite" className="text-[10px] text-muted-foreground">
            {waiting ? 'Lendo o site do lead… pode levar alguns minutos. Se o site estiver fora do ar, tentamos até 3 vezes (uns 6 minutos).' : ''}
          </p>
        </div>
      )}
    </div>
  )
}
