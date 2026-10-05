// Aplica o sinal detectado por `detectOptOutSignal` nos 3 pontos de entrada
// (webhook Evolution, webhook Meta, e-mail inbound). Fonte única: evita que
// cada webhook reimplemente — classe de bug já documentada no CLAUDE.md
// ("motores irmãos") que mordeu `trigger-processor` e `flow-processor`.
//
// Efeitos por nível:
//   optout → unsubscribed_whatsapp=true + nota em leads.notes + notificação 🚫
//   pause  → contact_pause_at/_reason + notificação ⏸️ informativa
//   flag   → contact_flag_at/_reason + notificação ⏸️ informativa
//
// `channel` = 'whatsapp' ou 'email' — hoje só diferencia o texto da nota e
// a coluna de descadastro (unsubscribed_whatsapp vs unsubscribed_email).
//
// Nunca lança: erros são logados e devolvidos num resultado para o chamador
// decidir se interrompe o processamento (padrão idêntico ao try/catch que já
// envolvia o detector antigo).

import type { OptOutSignal } from './detect.ts'
import { formatBrtDateTime } from '../brt-time.ts'

export type OptOutChannel = 'whatsapp' | 'email'

export interface OptOutApplyResult {
  acted: 'optout' | 'pause' | 'flag' | 'none'
  error?: Error
}

interface SupabaseClientLike {
  // deliberadamente estreito: só o que usamos. Facilita mock em teste e evita
  // depender do tipo gigante do `@supabase/supabase-js`.
  from: (table: string) => {
    select: (cols: string) => { eq: (col: string, val: unknown) => { maybeSingle: () => Promise<{ data: unknown; error: unknown }> } }
    update: (patch: Record<string, unknown>) => { eq: (col: string, val: unknown) => Promise<{ error: unknown }> }
    insert: (row: Record<string, unknown>) => Promise<{ error: unknown }>
  }
}

export interface ApplyOptions {
  supabase: SupabaseClientLike
  signal: OptOutSignal
  leadId: string
  orgId: string
  channel: OptOutChannel
}

export async function applyOptOutSignal(opts: ApplyOptions): Promise<OptOutApplyResult> {
  const { supabase, signal, leadId, orgId, channel } = opts
  const reasonText = `${signal.category}: "${signal.phrase}"`
  try {
    if (signal.level === 'optout') {
      // Busca nome + notes ANTES do update para não sobrescrever notas existentes
      // e reaproveitar o nome no título da notificação.
      const { data: raw } = await supabase.from('leads').select('name, notes').eq('id', leadId).maybeSingle()
      const lead = (raw ?? null) as { name: string | null; notes: string | null } | null
      const dateStr = formatBrtDateTime(new Date())
      const channelLabel = channel === 'email' ? 'e-mail' : 'WhatsApp'
      const noteText =
        `Descadastrado via ${channelLabel} em ${dateStr} (horário de Brasília).\n\n` +
        `Detector automático identificou pedido de parada: "${signal.phrase}" (${signal.category}).`
      const existingNotes = (lead?.notes ?? '').trim()
      const updatedNotes = existingNotes ? `${existingNotes}\n${noteText}` : noteText

      const update: Record<string, unknown> = {
        unsubscribed_at: new Date().toISOString(),
        unsubscribed_reason: 'opt_out',
        notes: updatedNotes,
      }
      if (channel === 'whatsapp') update.unsubscribed_whatsapp = true
      else update.unsubscribed_email = true

      await supabase.from('leads').update(update).eq('id', leadId)

      await supabase.from('notifications').insert({
        org_id: orgId,
        title: `🚫 ${lead?.name ?? 'Lead'} se descadastrou do ${channelLabel}`,
        body: `Detector automático: "${signal.phrase}". Trecho: "${signal.excerpt}". Envios futuros para este contato foram bloqueados automaticamente.`,
        type: 'warning',
        link: `/leads?id=${leadId}`,
        category: 'leads',
        metadata: {
          detected_phrase: signal.phrase,
          category: signal.category,
          channel,
          message_excerpt: signal.excerpt,
        },
      })
      return { acted: 'optout' }
    }

    if (signal.level === 'pause') {
      await supabase.from('leads').update({
        contact_pause_at: new Date().toISOString(),
        contact_pause_reason: reasonText,
      }).eq('id', leadId)

      const { data: raw } = await supabase.from('leads').select('name, notes').eq('id', leadId).maybeSingle()
      const lead = (raw ?? null) as { name: string | null; notes: string | null } | null
      await supabase.from('notifications').insert({
        org_id: orgId,
        title: `⏸️ ${lead?.name ?? 'Lead'} pode ter pedido pra parar`,
        body: `Mensagem recebida: "${signal.excerpt}". Palavra detectada: "${signal.phrase}" (${signal.category}). Clique para revisar.`,
        type: 'warning',
        link: `/leads?id=${leadId}`,
        category: 'leads',
        metadata: {
          action_kind: 'confirm_optout',
          lead_id: leadId,
          detected_phrase: signal.phrase,
          category: signal.category,
          channel,
          message_excerpt: signal.excerpt,
        },
      })
      return { acted: 'pause' }
    }

    // flag
    await supabase.from('leads').update({
      contact_flag_at: new Date().toISOString(),
      contact_flag_reason: reasonText,
    }).eq('id', leadId)
    const { data: raw } = await supabase.from('leads').select('name, notes').eq('id', leadId).maybeSingle()
    const lead = (raw ?? null) as { name: string | null; notes: string | null } | null
    await supabase.from('notifications').insert({
      org_id: orgId,
      title: `⚠️ ${lead?.name ?? 'Lead'} enviou mensagem para revisar`,
      body: `Mensagem recebida: "${signal.excerpt}". Palavra detectada: "${signal.phrase}" (${signal.category}). Envio NÃO foi pausado — clique para revisar.`,
      type: 'info',
      link: `/leads?id=${leadId}`,
      category: 'leads',
      metadata: {
        action_kind: 'confirm_optout',
        lead_id: leadId,
        detected_phrase: signal.phrase,
        category: signal.category,
        channel,
        message_excerpt: signal.excerpt,
      },
    })
    return { acted: 'flag' }
  } catch (e) {
    return { acted: 'none', error: e instanceof Error ? e : new Error(String(e)) }
  }
}
