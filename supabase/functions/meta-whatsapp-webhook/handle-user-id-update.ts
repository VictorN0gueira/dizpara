// Campo assinável `user_id_update` da Meta (Task 14 do plano
// docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md; spec §5.4).
//
// A Meta avisa aqui que o BSUID de um usuário mudou (`user_id.previous` ->
// `user_id.current`, e o mesmo para o BSUID pai). Exige que o dono assine o
// campo `user_id_update` no App Dashboard; sem a assinatura a Meta nunca manda
// e este código fica inerte (a mensagem `system` cobre o mesmo evento).
//
// Só é chamado por index.ts COM `BSUID_SUPPORT` ligado, ANTES do gate de
// `phoneNumberId` do roteamento principal (mesmo padrão de account-update.ts).
// Idempotente: reentrega do mesmo evento não duplica nada (UNIQUE (org_id, bsuid)
// + `superseded_at IS NULL`). Nunca cria lead, nunca grava mensagem.
//
// Privacidade: BSUID, telefone e nome nunca vão para log -- só contagens.

import { rotateBsuid } from '../_shared/whatsapp/bsuid-rotation.ts'
import { MAX_ITEMS_PER_CHANGE } from './cap-items-per-change.ts'

export interface UserIdUpdateItem {
  wa_id?: string
  user_id?: { previous?: string; current?: string }
  parent_user_id?: { previous?: string; current?: string }
}

export interface UserIdUpdateContext {
  orgId: string
  /** `entry.id` do webhook (WABA onde o par foi visto). */
  wabaId?: string | null
}

export interface UserIdUpdateDeps {
  /** `findLead` por telefone de index.ts (mesma função do fluxo normal). */
  findLeadByPhone: (phone: string) => Promise<{ id: string } | null>
}

export interface UserIdUpdateResult {
  updated: number
  skipped: number
}

function nonEmpty(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : null
}

export async function handleUserIdUpdate(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  ctx: UserIdUpdateContext,
  // `value` vem do webhook (não confiável): tudo é validado antes de usar. Mesmo
  // tipo dos demais handlers de campo (handle-echo/contact-sync/history-sync).
  value: Record<string, unknown> | undefined,
  deps: UserIdUpdateDeps,
): Promise<UserIdUpdateResult> {
  const items = Array.isArray(value?.user_id_update) ? (value!.user_id_update as UserIdUpdateItem[]) : []
  if (items.length === 0) return { updated: 0, skipped: 0 }

  // Mesmo teto dos demais campos do webhook (cap-items-per-change.ts).
  if (items.length > MAX_ITEMS_PER_CHANGE) {
    console.warn(`[meta-whatsapp-webhook] user_id_update excede MAX_ITEMS_PER_CHANGE=${MAX_ITEMS_PER_CHANGE} (itens=${items.length}) -- ${items.length - MAX_ITEMS_PER_CHANGE} ignorado(s)`)
  }

  let updated = 0
  let skipped = 0
  for (const raw of items.slice(0, MAX_ITEMS_PER_CHANGE)) {
    try {
      const previous = nonEmpty(raw?.user_id?.previous)
      const current = nonEmpty(raw?.user_id?.current)
      if (!previous || !current || previous === current) { skipped++; continue }

      const outcome = await rotateBsuid(supabase, {
        orgId: ctx.orgId, wabaId: ctx.wabaId ?? null,
        newBsuid: current, newParentBsuid: nonEmpty(raw?.parent_user_id?.current),
        previousBsuids: [previous],
        phones: nonEmpty(raw?.wa_id) ? [raw.wa_id as string] : [],
        via: 'user_id_update',
      }, deps.findLeadByPhone)

      if (outcome === 'identity_updated') updated++
      else skipped++
    } catch (e) {
      skipped++
      console.warn(`[meta-whatsapp-webhook] user_id_update: item falhou -- ${e instanceof Error ? e.name : 'erro'}`)
    }
  }

  if (skipped > 0) console.log(`[meta-whatsapp-webhook] user_id_update: ${updated} atualizado(s), ${skipped} sem lead correspondente ou ignorado(s)`)
  return { updated, skipped }
}
