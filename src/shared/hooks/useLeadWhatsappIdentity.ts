import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'

// Identidade BSUID do lead (Task 27 do plano docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md).
// Serve só para EXIBIR o @username e saber se o lead tem identidade (histórico de
// conversa de contato que ocultou o telefone). O BSUID em si NUNCA é selecionado:
// é identificador técnico da Meta e não tem utilidade nem lugar na tela.
//
// Chave de cache ÚNICA ['lead-whatsapp-identity', leadId] -- não reimplementar esta
// consulta sob a mesma chave em outro lugar (duas queryFn com a mesma chave
// contaminam o cache uma da outra; ver CLAUDE.md).

export interface LeadIdentityRow {
  username: string | null
  superseded_at: string | null
  last_seen_at: string | null
}

export interface LeadWhatsappIdentity {
  /** Username do WhatsApp (sem o "@") do vínculo mais recente ainda válido, se houver. */
  username: string | null
  /** O lead tem pelo menos um vínculo BSUID ainda válido (não substituído por troca de número). */
  hasIdentity: boolean
}

const EMPTY: LeadWhatsappIdentity = { username: null, hasIdentity: false }

function lastSeenMs(row: LeadIdentityRow): number {
  const t = row.last_seen_at ? Date.parse(row.last_seen_at) : NaN
  return Number.isFinite(t) ? t : 0
}

/**
 * Reduz as linhas do lead ao que a tela precisa. Ignora vínculos substituídos (o
 * usuário trocou de número e a Meta gerou BSUID novo) e escolhe, entre os válidos, o
 * username do visto mais recentemente.
 */
export function summarizeIdentities(rows: LeadIdentityRow[] | null | undefined): LeadWhatsappIdentity {
  const active = (rows ?? []).filter(r => !r.superseded_at)
  if (active.length === 0) return EMPTY
  const withUsername = active
    .filter(r => typeof r.username === 'string' && r.username.trim() !== '')
    .sort((a, b) => lastSeenMs(b) - lastSeenMs(a))
  return { username: withUsername[0]?.username?.trim() ?? null, hasIdentity: true }
}

export function useLeadWhatsappIdentity(leadId: string | null | undefined) {
  return useQuery<LeadWhatsappIdentity>({
    queryKey: ['lead-whatsapp-identity', leadId],
    queryFn: async () => {
      // Exibição best-effort: se a consulta falhar (ex.: schema ainda não aplicado), a
      // tela fica como era antes do BSUID em vez de quebrar o detalhe do lead.
      const { data, error } = await supabase
        .from('lead_whatsapp_identities')
        .select('username, superseded_at, last_seen_at')
        .eq('lead_id', leadId as string)
      if (error) return EMPTY
      return summarizeIdentities(data as LeadIdentityRow[])
    },
    enabled: !!leadId,
    staleTime: 60_000,
    retry: false,
  })
}
