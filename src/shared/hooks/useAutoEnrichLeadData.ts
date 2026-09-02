import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'
import { invalidateLeads } from '@/shared/lib/invalidate'
import { rdapLookup, pickAutoApply, isDotBrDomain, extractDomain } from '@/shared/lib/rdap'
import type { DbLead } from '@/shared/types/database'
import type { RdapLookupResult } from '@/shared/lib/rdap'

// Cache dos domínios JÁ processados pra não bater no mesmo domínio duas vezes
// numa sessão (vários leads podem compartilhar domínio — ex: filiais). Guarda
// o resultado inteiro (não só um status) pra poder reaplicar email/cnpj num
// outro lead da mesma filial sem repetir a consulta RDAP.
const sessionDomainCache = new Map<string, RdapLookupResult | 'failed'>()
// Cache de leads já tentados nesta sessão (evita reprocessar entre re-renders)
const sessionAttemptedLeads = new Set<string>()

const MAX_CACHE_SIZE = 5_000
function pruneCache() {
  if (sessionDomainCache.size > MAX_CACHE_SIZE) {
    const toDelete = [...sessionDomainCache.keys()].slice(0, MAX_CACHE_SIZE / 2)
    toDelete.forEach(k => sessionDomainCache.delete(k))
  }
  if (sessionAttemptedLeads.size > MAX_CACHE_SIZE) {
    const toDelete = [...sessionAttemptedLeads].slice(0, MAX_CACHE_SIZE / 2)
    toDelete.forEach(k => sessionAttemptedLeads.delete(k))
  }
}

// Throttle: 1 lookup a cada 600ms pra ser educado com o registro.br
// (consultas vindas de IPs residenciais distintos via cada admin)
const THROTTLE_MS = 600

/**
 * Enriquece email E CNPJ de leads .br automaticamente em background, com UMA
 * única consulta RDAP por domínio (nunca duas) — o mesmo lookup que já
 * buscava e-mail agora também lê o CNPJ do titular do domínio, se exposto.
 *
 * Funciona porque o RDAP do registro.br tem CORS aberto — chamar do navegador
 * usa o IP residencial do admin, evitando o bloqueio que ocorre quando uma
 * Edge Function compartilhada faz a mesma chamada.
 *
 * E-mail só aplica automático quando o candidato é unambiguous (kind=owner,
 * rank<=2, único) — caso contrário fica pendente pro picker manual. CNPJ
 * aplica direto quando o RDAP expõe (não há ambiguidade: um domínio tem no
 * máximo um titular) — nunca aplicamos CPF, só CNPJ, mesmo que o domínio
 * pertença a uma pessoa física.
 */
export function useAutoEnrichLeadData(leads: DbLead[] | undefined) {
  const qc = useQueryClient()
  const runningRef = useRef(false)

  useEffect(() => {
    if (!leads || leads.length === 0) return

    pruneCache()
    // Filtra: website .br + (sem email OU sem cnpj) + ainda não tentado nesta sessão
    const candidates = leads.filter(l =>
      (!l.email || !l.cnpj) &&
      isDotBrDomain(l.website) &&
      !sessionAttemptedLeads.has(l.id),
    )
    if (candidates.length === 0) return
    if (runningRef.current) return

    runningRef.current = true
    let cancelled = false
    const ctrl = new AbortController()

    async function run() {
      let appliedAny = false
      for (const lead of candidates) {
        if (cancelled) break
        sessionAttemptedLeads.add(lead.id)

        const domain = extractDomain(lead.website)
        const cached = domain ? sessionDomainCache.get(domain) : undefined
        const isCacheHit = cached !== undefined

        try {
          const result: RdapLookupResult | 'failed' = isCacheHit
            ? (cached as RdapLookupResult | 'failed')
            : await rdapLookup(lead.website ?? '', ctrl.signal)
          if (cancelled) break

          if (result === 'failed' || !result.supported) {
            if (!isCacheHit && domain) sessionDomainCache.set(domain, result)
            continue
          }
          if (!isCacheHit && domain) sessionDomainCache.set(domain, result)

          let appliedThisLead = false

          if (!lead.email && result.emails.length > 0) {
            const pick = pickAutoApply(result.emails)
            if (pick) {
              // .is('email', null) evita overwrite caso alguém tenha preenchido manualmente.
              const { error } = await supabase
                .from('leads')
                .update({ email: pick.address, email_source: 'rdap' })
                .eq('id', lead.id)
                .is('email', null)
              if (!error) appliedThisLead = true
            }
          }

          if (!lead.cnpj && result.cnpj) {
            // .is('cnpj', null) evita overwrite caso alguém tenha preenchido manualmente.
            const { error } = await supabase
              .from('leads')
              .update({ cnpj: result.cnpj })
              .eq('id', lead.id)
              .is('cnpj', null)
            if (!error) appliedThisLead = true
          }

          if (appliedThisLead) appliedAny = true
        } catch {
          // Falha real de rede (não a 'Falha de rede' que rdapLookup já
          // devolve como valor normal) — cacheia como 'failed' pra não repetir
          // pra outro lead do mesmo domínio nesta sessão.
          if (!isCacheHit && domain) sessionDomainCache.set(domain, 'failed')
        }

        // Throttle: só espera quando de fato consultou a rede — um hit de
        // cache (domínio já resolvido nesta sessão) não precisa ser educado
        // com o registro.br porque não gerou requisição nenhuma.
        if (!cancelled && !isCacheHit) await new Promise(r => setTimeout(r, THROTTLE_MS))
      }

      if (appliedAny && !cancelled) invalidateLeads(qc)
      runningRef.current = false
    }

    run()

    return () => {
      cancelled = true
      ctrl.abort()
      runningRef.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leads?.map(l => l.id).join('|')])
}
