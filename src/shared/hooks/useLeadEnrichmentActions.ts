import { useState } from 'react'
import { supabase } from '@/shared/lib/supabase'
import { rdapLookup, pickAutoApply, isDotBrDomain, type FoundEmail } from '@/shared/lib/rdap'
import { toast } from 'sonner'

// Extraído de Leads.tsx (Fase 4.1 do plano de melhorias) para ser reusado
// também pelo Radar de Oportunidades — mesma lógica, mesmo rate limit, sem
// duplicação (a duplicação de lógica já causou bugs reais neste projeto:
// filtro de export 3x, podeContatar, cota de IA).
export interface EnrichableLead {
  id: string
  name: string
  email: string | null
  cnpj: string | null
  phone: string | null
  website: string | null
  // Opcional: os dois chamadores (Leads.tsx, Radar.tsx) passam DbLead[], que
  // sempre tem esse campo — declarado aqui pra bulkEnrichCnpj poder pular
  // quem já foi enriquecido (achado 14.7 da auditoria) sem exigir um shape
  // maior de quem só usa as outras ações do hook.
  company_status?: string | null
}

export interface AmbiguousEmailItem {
  lead: EnrichableLead
  candidates: FoundEmail[]
  chosen: string | null
}

interface UseLeadEnrichmentActionsArgs {
  /** Leads/oportunidades atualmente carregados (a ação só opera sobre quem está aqui E selecionado). */
  leads: EnrichableLead[]
  selected: Set<string>
  /** Id da instância de WhatsApp conectada da org, ou null se nenhuma. */
  connectedWaInstanceId: string | null
  /** Chamado após buscar e-mails, descobrir CNPJ, validar WhatsApp, ou aplicar picks ambíguos. */
  onEnriched: () => void
  /** Chamado especificamente após "Enriquecer CNPJ" (além de onEnriched) — em Leads.tsx isso também invalida smart lists. */
  onCnpjEnriched: () => void
}

export function useLeadEnrichmentActions({
  leads, selected, connectedWaInstanceId, onEnriched, onCnpjEnriched,
}: UseLeadEnrichmentActionsArgs) {
  // "Buscar e-mails" — grátis (RDAP direto do navegador, sem custo de IA).
  // Reusa pickAutoApply — quando ambíguo (2+ candidatos), a ambiguidade vira
  // uma escolha manual (fila) em vez de descarte silencioso.
  const [findingEmails, setFindingEmails] = useState(false)
  const [ambiguousEmailQueue, setAmbiguousEmailQueue] = useState<AmbiguousEmailItem[]>([])

  async function bulkFindEmails() {
    const targets = leads.filter(l => selected.has(l.id) && !l.email && isDotBrDomain(l.website))
    if (targets.length === 0) {
      toast.info('Nenhum lead selecionado sem e-mail com site .br.')
      return
    }
    setFindingEmails(true)
    const ambiguous: AmbiguousEmailItem[] = []
    let applied = 0
    try {
      for (const lead of targets) {
        const result = await rdapLookup(lead.website ?? '')
        if (!result.supported || result.emails.length === 0) {
          await new Promise(r => setTimeout(r, 600))
          continue
        }
        const pick = pickAutoApply(result.emails)
        if (pick) {
          const { error } = await supabase.from('leads').update({ email: pick.address, email_source: 'rdap' }).eq('id', lead.id).is('email', null)
          if (!error) applied++
        } else {
          ambiguous.push({ lead, candidates: result.emails, chosen: null })
        }
        // Mesmo throttle de useAutoEnrichLeadData.ts — educado com o registro.br.
        await new Promise(r => setTimeout(r, 600))
      }
    } finally {
      setFindingEmails(false)
    }
    if (applied > 0) onEnriched()
    if (ambiguous.length > 0) setAmbiguousEmailQueue(ambiguous)
    toast.success(
      `${applied} e-mail${applied !== 1 ? 's' : ''} aplicado${applied !== 1 ? 's' : ''} automaticamente` +
      (ambiguous.length > 0 ? `, ${ambiguous.length} aguardando sua escolha.` : '.'),
    )
  }

  // "Descobrir CNPJ" — grátis via RDAP (mesma fonte do e-mail). Sem
  // ambiguidade — um domínio tem no máximo um titular — então aplica direto.
  const [findingCnpjRdap, setFindingCnpjRdap] = useState(false)

  async function bulkFindCnpj() {
    const targets = leads.filter(l => selected.has(l.id) && !l.cnpj && isDotBrDomain(l.website))
    if (targets.length === 0) {
      toast.info('Nenhum lead selecionado sem CNPJ com site .br.')
      return
    }
    setFindingCnpjRdap(true)
    let applied = 0
    try {
      for (const lead of targets) {
        const result = await rdapLookup(lead.website ?? '')
        if (result.supported && result.cnpj) {
          const { error } = await supabase.from('leads').update({ cnpj: result.cnpj }).eq('id', lead.id).is('cnpj', null)
          if (!error) applied++
        }
        await new Promise(r => setTimeout(r, 600))
      }
    } finally {
      setFindingCnpjRdap(false)
    }
    if (applied > 0) onEnriched()
    toast.success(`${applied} CNPJ${applied !== 1 ? 's' : ''} descoberto${applied !== 1 ? 's' : ''} via RDAP (grátis).`)
  }

  // "Enriquecer CNPJ" — API paga com rate limit real de 10/min POR ORG
  // (enrich-lead-cnpj/index.ts, RPC check_rate_limit) — ~6s por lead. Fila
  // sequencial com esse intervalo, não um loop sem espera.
  const CNPJ_RATE_LIMIT_DELAY_MS = 6_500
  const [cnpjProgress, setCnpjProgress] = useState<{ done: number; total: number } | null>(null)

  async function bulkEnrichCnpj() {
    // Fase 14 da auditoria (achado 14.7): sem pular quem já foi enriquecido,
    // selecionar o mesmo lote 2x (ou incluir leads que o auto-enrich já
    // processou) chama a API de CNPJ de novo pra nada — company_status só é
    // preenchido por essa mesma enriquecimento, então sua presença é o sinal
    // confiável de "já enriquecido".
    const targets = leads.filter(l => selected.has(l.id) && !!l.cnpj && !l.company_status)
    if (targets.length === 0) {
      toast.info('Nenhum lead selecionado tem CNPJ pendente de enriquecimento.')
      return
    }
    setCnpjProgress({ done: 0, total: targets.length })
    let okCount = 0
    for (let i = 0; i < targets.length; i++) {
      const lead = targets[i]
      try {
        // Fase 27.15: capturar a sessão UMA vez fora do loop guardava um
        // access_token que expira (~1h) antes de um lote grande terminar —
        // a partir de ~550 leads (550 * 6.5s ≈ 1h) tudo virava 401 contado
        // como falha, sem aviso. Ler a sessão a cada iteração pega o token
        // já renovado em background pelo supabase-js (autoRefreshToken).
        const { data: { session } } = await supabase.auth.getSession()
        const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/enrich-lead-cnpj`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${session?.access_token ?? ''}`,
            'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
          },
          body: JSON.stringify({ lead_id: lead.id, cnpj: lead.cnpj }),
        })
        if (res.ok) okCount++
      } catch {
        // segue a fila — um erro de rede num lead não deve travar os demais
      }
      setCnpjProgress({ done: i + 1, total: targets.length })
      if (i < targets.length - 1) await new Promise(r => setTimeout(r, CNPJ_RATE_LIMIT_DELAY_MS))
    }
    setCnpjProgress(null)
    if (okCount > 0) onCnpjEnriched()
    toast.success(`${okCount} de ${targets.length} CNPJs enriquecidos.`)
  }

  // "Validar WhatsApp em massa" — mesmo endpoint usado dentro de campanhas
  // (CampaignContactHealth.tsx), mesmo BATCH=100.
  const [validatingWhatsApp, setValidatingWhatsApp] = useState(false)

  async function bulkValidateWhatsApp() {
    if (!connectedWaInstanceId) {
      toast.error('Nenhuma instância de WhatsApp conectada. Conecte em Conexões.')
      return
    }
    const targets = leads.filter(l => selected.has(l.id) && !!l.phone)
    if (targets.length === 0) {
      toast.info('Nenhum lead selecionado tem telefone.')
      return
    }
    setValidatingWhatsApp(true)
    const ids = targets.map(l => l.id)
    const BATCH = 100
    let checked = 0, valid = 0, invalid = 0
    try {
      const { data: { session } } = await supabase.auth.getSession()
      for (let i = 0; i < ids.length; i += BATCH) {
        const batch = ids.slice(i, i + BATCH)
        const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/validate-whatsapp-numbers`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session?.access_token ?? ''}`,
          },
          body: JSON.stringify({ instance_id: connectedWaInstanceId, lead_ids: batch }),
        })
        const json = await res.json().catch(() => ({}))
        if (json?.error === 'validation_unavailable') {
          toast.error('Validação de WhatsApp indisponível no momento.')
          break
        }
        checked += json?.checked ?? 0
        valid += json?.valid ?? 0
        invalid += json?.invalid ?? 0
      }
    } finally {
      setValidatingWhatsApp(false)
    }
    if (checked > 0) onEnriched()
    toast.success(`${checked} verificados — ${valid} válidos, ${invalid} inválidos.`)
  }

  async function applyAmbiguousEmailPicks() {
    const toApply = ambiguousEmailQueue.filter(item => item.chosen)
    if (toApply.length === 0) { setAmbiguousEmailQueue([]); return }
    let applied = 0
    for (const item of toApply) {
      const { error } = await supabase.from('leads').update({ email: item.chosen, email_source: 'rdap' }).eq('id', item.lead.id).is('email', null)
      if (!error) applied++
    }
    setAmbiguousEmailQueue([])
    if (applied > 0) onEnriched()
    toast.success(`${applied} e-mail${applied !== 1 ? 's' : ''} aplicado${applied !== 1 ? 's' : ''}.`)
  }

  return {
    findingEmails, bulkFindEmails,
    findingCnpjRdap, bulkFindCnpj,
    cnpjProgress, bulkEnrichCnpj,
    validatingWhatsApp, bulkValidateWhatsApp,
    ambiguousEmailQueue, setAmbiguousEmailQueue, applyAmbiguousEmailPicks,
  }
}
