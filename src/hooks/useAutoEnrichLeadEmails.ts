import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { invalidateLeads } from '@/lib/invalidate'
import { rdapLookup, pickAutoApply, isDotBrDomain } from '@/lib/rdap'
import type { DbLead } from '@/types/database'

// Cache dos domínios JÁ processados pra não bater no mesmo domínio duas vezes
// numa sessão (vários leads podem compartilhar domínio — ex: filiais).
const sessionDomainCache = new Map<string, 'applied' | 'skipped' | 'failed'>()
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
 * Enriquece emails de leads .br sem email, automaticamente em background.
 *
 * Funciona porque o RDAP do registro.br tem CORS aberto — chamar do navegador
 * usa o IP residencial do admin, evitando o bloqueio que ocorre quando uma
 * Edge Function compartilhada faz a mesma chamada.
 *
 * Aplica auto SÓ quando o candidato é unambiguous (kind=owner, rank<=2, único).
 * Caso contrário, deixa o lead sem email (admin pode decidir manualmente depois
 * em uma fase futura, se quiser).
 */
export function useAutoEnrichLeadEmails(leads: DbLead[] | undefined) {
  const qc = useQueryClient()
  const runningRef = useRef(false)

  useEffect(() => {
    if (!leads || leads.length === 0) return

    pruneCache()
    // Filtra: sem email + website .br + ainda não tentado nesta sessão
    const candidates = leads.filter(l =>
      !l.email &&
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

        try {
          const result = await rdapLookup(lead.website ?? '', ctrl.signal)
          if (cancelled) break

          if (!result.supported || result.emails.length === 0) {
            sessionDomainCache.set(result.domain, 'skipped')
            continue
          }

          const pick = pickAutoApply(result.emails)
          if (!pick) {
            sessionDomainCache.set(result.domain, 'skipped')
            continue
          }

          // Aplica no banco — RLS confirma ownership via JWT.
          // .is('email', null) evita overwrite caso alguém tenha preenchido manualmente.
          const { error } = await supabase
            .from('leads')
            .update({ email: pick.address, email_source: 'rdap' })
            .eq('id', lead.id)
            .is('email', null)
          if (error) {
            sessionDomainCache.set(result.domain, 'failed')
            continue
          }

          sessionDomainCache.set(result.domain, 'applied')
          appliedAny = true
        } catch {
          // silent — não interrompe a fila
        }

        // Throttle: espera antes do próximo
        if (!cancelled) await new Promise(r => setTimeout(r, THROTTLE_MS))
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
