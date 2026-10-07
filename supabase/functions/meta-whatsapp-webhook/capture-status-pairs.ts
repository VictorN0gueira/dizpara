// Captura de pares BSUID <-> lead pelos `statuses` (Task 18 do plano
// docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md; spec §5.3).
//
// `delivered`/`read` trazem `recipient_id` (telefone) E `recipient_user_id`
// (BSUID) enquanto o telefone ainda vem: é a melhor chance de aprender o par do
// lead que o DizPara JÁ tem (mensagem enviada por telefone). Quando o usuário
// adotar username e o telefone sumir, o par já estará na tabela.
//
// É o caminho de MAIOR volume do webhook, então:
//  - interruptor PRÓPRIO (BSUID_CAPTURE_STATUSES, ainda dependente de BSUID_SUPPORT),
//    ligado por último;
//  - roda DEPOIS de handleStatuses (a sequência atual fica intacta);
//  - custo limitado: 1 leitura em lote por requisição, no máximo
//    MAX_STATUS_PAIRS_PER_REQUEST pares (dedup em memória por BSUID), só os que
//    ainda NÃO existem consultam o telefone/gravam, com teto de tempo total;
//  - best-effort: nunca lança; falha vira aviso só com o código do erro.
//
// Nunca cria lead. Privacidade: nenhum BSUID/telefone vai para log.

import { bsuidCaptureStatusesEnabled } from '../_shared/whatsapp/bsuid-flags.ts'
import { linkIdentity, looksLikeBsuid } from '../_shared/whatsapp/lead-identity.ts'
import type { MetaStatus } from './extract-meta.ts'

export const MAX_STATUS_PAIRS_PER_REQUEST = 20
/** Teto de tempo total da captura numa requisição (cada busca por telefone não tem timeout próprio). */
export const STATUS_CAPTURE_BUDGET_MS = 4000

export interface StatusCaptureContext {
  orgId: string
  /** `entry.id` do webhook (WABA onde o par foi visto). */
  wabaId?: string | null
}

export interface StatusCaptureDeps {
  /** `findLead` por telefone de index.ts (mesma função do fluxo normal). */
  findLeadByPhone: (phone: string) => Promise<{ id: string } | null>
}

export interface StatusCaptureResult {
  /** Pares distintos considerados (até o teto). */
  checked: number
  /** Pares novos gravados. */
  linked: number
}

interface Pair {
  phone: string
  parentBsuid: string | null
}

export async function captureStatusPairs(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  ctx: StatusCaptureContext,
  statuses: MetaStatus[] | undefined,
  deps: StatusCaptureDeps,
): Promise<StatusCaptureResult> {
  const none: StatusCaptureResult = { checked: 0, linked: 0 }
  if (!bsuidCaptureStatusesEnabled() || !Array.isArray(statuses)) return none

  try {
    // Pares distintos por BSUID. Só delivered/read (o destinatário é um usuário
    // real) com telefone E BSUID; um "telefone" em formato de BSUID é ignorado.
    const pairs = new Map<string, Pair>()
    for (const st of statuses) {
      if (pairs.size >= MAX_STATUS_PAIRS_PER_REQUEST) break
      if (st?.status !== 'delivered' && st?.status !== 'read') continue
      const phone = st.recipient_id
      const bsuid = st.recipient_user_id
      if (typeof phone !== 'string' || phone === '' || looksLikeBsuid(phone)) continue
      if (typeof bsuid !== 'string' || bsuid === '' || pairs.has(bsuid)) continue
      pairs.set(bsuid, { phone, parentBsuid: st.recipient_parent_user_id ?? null })
    }
    if (pairs.size === 0) return none

    // 1 leitura em lote: quais desses BSUIDs a org já conhece.
    const { data: known, error } = await supabase
      .from('lead_whatsapp_identities')
      .select('bsuid')
      .eq('org_id', ctx.orgId)
      .in('bsuid', Array.from(pairs.keys()))
    if (error) {
      console.warn(`[capture-status-pairs] leitura em lote falhou code=${error.code ?? 'n/a'}`)
      return { checked: pairs.size, linked: 0 }
    }
    const alreadyKnown = new Set<string>((known ?? []).map((r: { bsuid: string }) => r.bsuid))

    const startedAt = Date.now()
    let linked = 0
    for (const [bsuid, pair] of pairs) {
      if (alreadyKnown.has(bsuid)) continue
      if (Date.now() - startedAt > STATUS_CAPTURE_BUDGET_MS) {
        console.warn('[capture-status-pairs] teto de tempo da captura atingido -- pares restantes ficam para a próxima entrega')
        break
      }
      try {
        const lead = await deps.findLeadByPhone(pair.phone)
        if (!lead) continue
        const ok = await linkIdentity(supabase, {
          orgId: ctx.orgId, leadId: lead.id, wabaId: ctx.wabaId ?? null,
          bsuid, parentBsuid: pair.parentBsuid, via: 'status',
        })
        if (ok) linked++
      } catch (e) {
        console.warn(`[capture-status-pairs] par ignorado -- ${e instanceof Error ? e.name : 'erro'}`)
      }
    }
    return { checked: pairs.size, linked }
  } catch (e) {
    console.warn(`[capture-status-pairs] falhou -- ${e instanceof Error ? e.name : 'erro'}`)
    return none
  }
}
