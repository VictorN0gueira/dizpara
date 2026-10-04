// Helper pra chamar a Edge Function admin-actions com JWT do usuário logado.
// Toda mutação admin passa por aqui — concentra retry/error handling/auth.

import { supabase } from '@/shared/lib/supabase'
import type { AdminAction } from '@/shared/types/database'

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string

export interface AdminCallResult {
  ok: boolean
  audit_id?: string | null
  [key: string]: unknown
}

export async function adminCall<T extends AdminCallResult = AdminCallResult>(
  action: AdminAction,
  payload: Record<string, unknown> = {},
): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Sessão inválida — faça login novamente')

  const res = await fetch(`${SUPABASE_URL}/functions/v1/admin-actions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({ action, payload }),
  })

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error ?? 'Erro na ação admin')
  }
  return res.json() as Promise<T>
}

export interface MrrSnapshot {
  mrr_total_cents: number
  active_count: number
  by_plan: Record<string, { count: number; mrr_cents: number }>
  trialing_count: number
  generated_at: string
}

export async function fetchMrr(): Promise<MrrSnapshot> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Sessão inválida')

  const res = await fetch(`${SUPABASE_URL}/functions/v1/admin-stripe-mrr`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${session.access_token}` },
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error ?? 'Erro ao buscar MRR')
  }
  return res.json()
}

export async function adminRead<T = unknown>(
  action: string,
  payload: Record<string, unknown> = {},
): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Sessão inválida — faça login novamente')

  const res = await fetch(`${SUPABASE_URL}/functions/v1/admin-actions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({ action, payload }),
  })

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error ?? 'Erro na leitura admin')
  }
  return res.json() as Promise<T>
}

// Dispara a carga histórica de faturas Stripe pra popular billing_snapshots
// (Edge Function billing-backfill, migration 497 — Tarefa 13 do plano
// superadmin-financeiro). Mesmo padrão de fetchMrr acima.
export async function runBillingBackfill(): Promise<{ invoices_ingested: number; snapshot_rows_inserted: number }> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Sessão inválida')

  const res = await fetch(`${SUPABASE_URL}/functions/v1/billing-backfill`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${session.access_token}` },
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error ?? 'Erro ao rodar carga histórica')
  }
  return res.json()
}

export function formatBRL(cents: number) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100)
}

export interface PlatformCampaignSendResult {
  ok: boolean
  recipient_count: number
  success_count: number
  failure_count: number
}

export async function getPlatformCampaignAudienceCount(orgIds?: string[], includeLandingLeads?: boolean): Promise<number> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Sessão inválida')

  const params = new URLSearchParams({ count: 'true' })
  // orgIds !== undefined (mesmo []) → modo "orgs específicas": manda o
  // parâmetro presente. orgIds === undefined → modo "todos": omite, a
  // Edge Function trata ausência como null (sem restrição).
  if (orgIds !== undefined) params.set('org_ids', orgIds.join(','))
  if (includeLandingLeads !== undefined) params.set('include_landing_leads', String(includeLandingLeads))

  const res = await fetch(`${SUPABASE_URL}/functions/v1/send-platform-campaign?${params.toString()}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${session.access_token}` },
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error ?? 'Erro ao contar audiência')
  }
  const data = await res.json()
  return data.count as number
}

export async function sendPlatformCampaign(templateId: string, orgIds?: string[], includeLandingLeads?: boolean): Promise<PlatformCampaignSendResult> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Sessão inválida')

  const body: Record<string, unknown> = { template_id: templateId }
  // Mesma regra da contagem: só inclui a chave se o chamador passou algo
  // (mesmo array vazio) — omitir a chave por completo é o que sinaliza
  // "modo todos" pro lado do servidor.
  if (orgIds !== undefined) body.org_ids = orgIds
  if (includeLandingLeads !== undefined) body.include_landing_leads = includeLandingLeads

  const res = await fetch(`${SUPABASE_URL}/functions/v1/send-platform-campaign`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error ?? 'Erro ao enviar campanha')
  }
  return res.json()
}
