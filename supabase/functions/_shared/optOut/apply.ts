// Aplica o sinal detectado por `detectOptOutSignal` nos 3 pontos de entrada
// (webhook Evolution, webhook Meta, e-mail inbound). Fonte única: evita a classe
// de bug "motores irmãos" que já mordeu trigger-processor/flow-processor.
//
// Efeitos por nível:
//   optout → unsubscribed_whatsapp (ou _email) = true + nota em leads.notes + notificação 🚫
//   pause  → contact_pause_at/_reason + notificação ⏸️ informativa
//   flag   → contact_flag_at/_reason + notificação ⚠️ ("sem pausar")
//
// Nunca lança: erros são capturados e devolvidos num resultado para o chamador
// decidir (padrão idêntico ao try/catch que já envolvia o detector antigo).
// `channel` = 'whatsapp' ou 'email' — diferencia o texto da nota e a coluna de
// descadastro.

import type { OptOutSignal } from './detect.ts'
import { formatBrtDateTime } from '../brt-time.ts'

export type OptOutChannel = 'whatsapp' | 'email'

export interface OptOutApplyResult {
  acted: 'optout' | 'pause' | 'flag' | 'none'
  error?: Error
}

interface SupabaseClientLike {
  // Interface estreita: só o que usamos. Facilita mock em teste e evita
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

// Lição CLAUDE.md 2026-10-05: `data` e `error` do postgrest-js são mutuamente
// exclusivos — um UPDATE barrado por RLS/trigger devolve `error`, não lança. O
// `applyOptOutSignal` antigo (Task 5 do plano, revertida) devolvia `acted:'optout'`
// sem ter descadastrado. Agora cada chamada passa por `failIfErr`.
async function failIfErr<T extends { error: unknown }>(op: Promise<T>, where: string): Promise<void> {
  const r = await op
  if (r.error) {
    const msg = (r.error as { message?: string })?.message ?? JSON.stringify(r.error)
    throw new Error(`${where}: ${msg}`)
  }
}

export async function applyOptOutSignal(opts: ApplyOptions): Promise<OptOutApplyResult> {
  const { supabase, signal, leadId, orgId, channel } = opts
  const reasonText = `${signal.category}: "${signal.phrase}"`
  try {
    if (signal.level === 'optout') {
      // Busca nome + notes ANTES do update para não sobrescrever notas existentes
      // e reaproveitar o nome no título da notificação.
      const sel = await supabase.from('leads').select('name, notes').eq('id', leadId).maybeSingle()
      if (sel.error) throw new Error(`leads.select(optout): ${(sel.error as { message?: string }).message ?? JSON.stringify(sel.error)}`)
      const lead = (sel.data ?? null) as { name: string | null; notes: string | null } | null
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

      await failIfErr(supabase.from('leads').update(update).eq('id', leadId), 'leads.update(optout)')
      await failIfErr(supabase.from('notifications').insert({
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
      }), 'notifications.insert(optout)')
      return { acted: 'optout' }
    }

    if (signal.level === 'pause') {
      await failIfErr(supabase.from('leads').update({
        contact_pause_at: new Date().toISOString(),
        contact_pause_reason: reasonText,
      }).eq('id', leadId), 'leads.update(pause)')

      const sel = await supabase.from('leads').select('name').eq('id', leadId).maybeSingle()
      if (sel.error) throw new Error(`leads.select(pause): ${(sel.error as { message?: string }).message ?? JSON.stringify(sel.error)}`)
      const lead = (sel.data ?? null) as { name: string | null } | null
      await failIfErr(supabase.from('notifications').insert({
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
      }), 'notifications.insert(pause)')
      return { acted: 'pause' }
    }

    // flag — só sinaliza, não pausa envio
    await failIfErr(supabase.from('leads').update({
      contact_flag_at: new Date().toISOString(),
      contact_flag_reason: reasonText,
    }).eq('id', leadId), 'leads.update(flag)')
    const sel = await supabase.from('leads').select('name').eq('id', leadId).maybeSingle()
    if (sel.error) throw new Error(`leads.select(flag): ${(sel.error as { message?: string }).message ?? JSON.stringify(sel.error)}`)
    const lead = (sel.data ?? null) as { name: string | null } | null
    await failIfErr(supabase.from('notifications').insert({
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
    }), 'notifications.insert(flag)')
    return { acted: 'flag' }
  } catch (e) {
    return { acted: 'none', error: e instanceof Error ? e : new Error(String(e)) }
  }
}
