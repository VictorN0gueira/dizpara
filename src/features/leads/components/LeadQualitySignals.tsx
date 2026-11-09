import { Buildings, Globe, NotePencil, BellSlash, Broadcast as RadarIcon, Star, WhatsappLogo, EnvelopeSimple, Prohibit } from '@phosphor-icons/react'
import { Badge } from '@/shared/ui/badge'
import { safeHttpUrl } from '@/shared/lib/safeUrl'

// Camada compartilhada de sinais do lead (Fase 2.0 do plano de melhorias) —
// extraído de src/components/features/pipeline/LeadCardParts.tsx, que já
// tinha esse embrião só pro Pipeline. Agora é consumido por TODAS as
// superfícies que mostram lead: lista de Leads, Pipeline/Kanban, grupos e,
// principalmente, a seleção de destinatários de campanha — é ali que mandar
// mensagem pra quem pediu pra parar ou não tem WhatsApp válido causa dano.
//
// Regra do plano: nenhum sinal novo entra em uma tela só. Ou entra aqui, ou
// não entra.
export interface LeadQualitySignalsData {
  whatsapp_valid: boolean | null
  company_name: string | null
  cnpj: string | null
  rating: number | null
  review_count: number | null
  category: string | null
  website: string | null
  notes: string | null
  radar_status: 'pendente' | 'aceito' | 'arquivado' | null
  unsubscribed_email: boolean
  unsubscribed_whatsapp: boolean
  /** Necessário pra confirmar que o e-mail ainda existe antes de mostrar o badge "E-mail estimado" (ver isEstimatedEmail abaixo). */
  email?: string | null
  /** 'rdap' = e-mail estimado a partir do domínio, não confirmado pelo lead */
  email_source?: string | null
  /** Google Places business_status — 'CLOSED_PERMANENTLY' | 'CLOSED_TEMPORARILY' | 'OPERATIONAL' | null */
  business_status?: string | null
}

export function LeadQualitySignals({ lead }: { lead: LeadQualitySignalsData }) {
  const hasCompany = !!(lead.company_name || lead.cnpj)
  // Só http(s) vira link (safeUrl.ts): `website` é gravável por qualquer membro da org e o React 18 não bloqueia `javascript:` em href.
  const websiteHref = safeHttpUrl(lead.website)
  const hasWebsite = !!websiteHref
  const isOptedOut = lead.unsubscribed_email || lead.unsubscribed_whatsapp
  const isClosed = lead.business_status === 'CLOSED_PERMANENTLY'
  // !!lead.email é obrigatório aqui — sem essa checagem, apagar o e-mail
  // manualmente (sem resetar email_source no banco) deixava o badge "E-mail
  // estimado" órfão (sem link mailto, mas ainda visível). Achado ao vivo
  // durante a verificação do plano de sinais no Radar (2026-07-26). Mesmo
  // guard que LeadDetailModal.tsx já usa corretamente.
  const isEstimatedEmail = !!lead.email && lead.email_source === 'rdap'
  const hasAny = lead.radar_status === 'aceito' || lead.whatsapp_valid != null || hasCompany ||
    lead.rating != null || !!lead.category || hasWebsite || !!lead.notes || isOptedOut ||
    isClosed || isEstimatedEmail

  if (!hasAny) return null

  return (
    <div className="flex items-center gap-1.5 flex-wrap mb-1.5 text-[10px]">
      {lead.radar_status === 'aceito' && (
        <span
          title="Encontrado pelo Radar de Oportunidades"
          className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded bg-fuchsia-100 dark:bg-fuchsia-950/40 text-fuchsia-700 dark:text-fuchsia-400"
        >
          <RadarIcon size={9} /> Radar
        </span>
      )}
      {lead.whatsapp_valid === true && (
        <span title="WhatsApp válido" className="text-green-600 dark:text-green-400">
          <WhatsappLogo size={11} weight="fill" />
        </span>
      )}
      {lead.whatsapp_valid === false && (
        <span title="WhatsApp inválido" className="text-red-400">
          <WhatsappLogo size={11} />
        </span>
      )}
      {isEstimatedEmail && (
        <span
          title="E-mail estimado a partir do domínio (RDAP) — não confirmado diretamente pelo lead"
          className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded bg-sky-100 dark:bg-sky-950/40 text-sky-700 dark:text-sky-400"
        >
          <EnvelopeSimple size={9} /> E-mail estimado
        </span>
      )}
      {hasCompany && (
        <span
          title={lead.cnpj ?? undefined}
          className="inline-flex items-center gap-0.5 text-muted-foreground truncate max-w-[100px]"
        >
          <Buildings size={10} className="shrink-0" /> {lead.company_name ?? lead.cnpj}
        </span>
      )}
      {lead.rating != null && (
        <span className="inline-flex items-center gap-0.5 text-amber-500">
          <Star size={9} weight="fill" /> {lead.rating.toFixed(1)}
          {lead.review_count != null && ` (${lead.review_count})`}
        </span>
      )}
      {lead.category && (
        <Badge variant="outline" className="text-[9px] px-1 py-0 h-3.5 leading-none">
          {lead.category}
        </Badge>
      )}
      {hasWebsite && (
        <a
          href={websiteHref!}
          target="_blank"
          rel="noopener noreferrer"
          onClick={e => e.stopPropagation()}
          onPointerDown={e => e.stopPropagation()}
          title={lead.website ?? undefined}
          aria-label={`Visitar site: ${lead.website}`}
          className="text-brand-blue hover:opacity-70"
        >
          <Globe size={10} />
        </a>
      )}
      {lead.notes && (
        <span title="Tem anotação">
          <NotePencil size={10} className="text-muted-foreground" />
        </span>
      )}
      {isClosed && (
        <span title="Google Maps marca este estabelecimento como fechado permanentemente" className="inline-flex items-center gap-0.5 text-red-500">
          <Prohibit size={10} /> Fechado permanentemente
        </span>
      )}
      {isOptedOut && (
        <span title="Descadastrado — não perturbe" className="inline-flex items-center gap-0.5 text-red-500">
          <BellSlash size={10} /> Opt-out
        </span>
      )}
    </div>
  )
}
