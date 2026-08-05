// Helper pra chamar a Edge Function admin-actions com JWT do usuário logado.
// Toda mutação admin passa por aqui — concentra retry/error handling/auth.

import { supabase } from '@/lib/supabase'
import type { AdminAction } from '@/types/database'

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
  canceled_last_30d: number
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

export function formatBRL(cents: number) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100)
}

export interface PlatformCampaignSendResult {
  ok: boolean
  recipient_count: number
  success_count: number
  failure_count: number
}

export async function getPlatformCampaignAudienceCount(): Promise<number> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Sessão inválida')

  const res = await fetch(`${SUPABASE_URL}/functions/v1/send-platform-campaign?count=true`, {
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

export async function sendPlatformCampaign(templateId: string): Promise<PlatformCampaignSendResult> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Sessão inválida')

  const res = await fetch(`${SUPABASE_URL}/functions/v1/send-platform-campaign`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({ template_id: templateId }),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error ?? 'Erro ao enviar campanha')
  }
  return res.json()
}
