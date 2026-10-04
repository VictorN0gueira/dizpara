// src/features/whatsapp/lib/templatesEdgeClient.ts
//
// Helper compartilhado entre WhatsAppTemplates.tsx e TemplateEditorModal.tsx
// pra chamar supabase/functions/manage-whatsapp-templates -- mesmo padrão de
// `callEdge`/`callManage` já usado em Connections.tsx:1046-1065,1120-1143
// (sessão via supabase.auth.getSession(), Bearer token + apikey, erro
// extraído de json.error).
//
// `TemplatesEdgeRequest` é uma união discriminada por `action` (em vez de
// `Record<string, unknown>` solto) -- achado de revisão (typescript-reviewer):
// um `Record<string, unknown>` tem index signature, então TS NÃO aplica
// excess-property-checking em literais passados nas call sites, e um typo
// como `acton: 'sync'` compilaria silenciosamente e só falharia em runtime
// contra a Edge Function. Union discriminada fecha esse buraco.
import { supabase } from '@/shared/lib/supabase'
import type { WhatsAppTemplateCategory, WhatsAppTemplateParameterFormat } from '@/shared/types/database'

export type TemplatesEdgeRequest =
  | {
      action: 'create'
      instance_id: string
      name: string
      language: string
      category: WhatsAppTemplateCategory
      parameter_format?: WhatsAppTemplateParameterFormat
      components: Record<string, unknown>[]
      variable_map: string[]
      media_assets?: Record<string, unknown>
    }
  | { action: 'submit'; template_id: string }
  | { action: 'sync'; instance_id: string }
  | { action: 'delete'; template_id: string }
  | {
      action: 'edit'
      template_id: string
      components: Record<string, unknown>[]
      variable_map: string[]
      category: WhatsAppTemplateCategory
      media_assets?: Record<string, unknown>
    }
  | { action: 'request_appeal'; template_id: string }

/** Extrai um número de uma resposta JSON não tipada, com fallback seguro. */
export function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' ? value : fallback
}

export async function callTemplatesEdge(body: TemplatesEdgeRequest): Promise<Record<string, unknown>> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Sessão expirada')
  const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/manage-whatsapp-templates`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${session.access_token}`,
      'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
    },
    body: JSON.stringify(body),
  })
  // res.json() é `Promise<any>` -- tipamos como `unknown` explicitamente e
  // validamos o shape antes de tocar em `.error`, senão um corpo inesperado
  // (ex.: página de erro 502 de proxy com Content-Type json por engano)
  // lançaria um TypeError críptico em vez da mensagem de erro pretendida.
  const json: unknown = await res.json()
  if (typeof json !== 'object' || json === null) {
    throw new Error(`Resposta inesperada do servidor (${res.status})`)
  }
  const record = json as Record<string, unknown>
  if (!res.ok) {
    throw new Error(typeof record.error === 'string' ? record.error : `Erro ${res.status}`)
  }
  return record
}
