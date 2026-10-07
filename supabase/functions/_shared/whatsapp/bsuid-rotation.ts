// Núcleo comum da troca de BSUID (Tasks 13-14 do plano
// docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md; spec §5.3-5.4).
//
// Dois eventos da Meta dizem "o BSUID deste usuário mudou": a mensagem `system`
// (`user_changed_user_id`) e o campo assinável `user_id_update`. Os dois acabam
// aqui, para a regra ser uma só:
//
//  1. Acha o lead: BSUID ANTERIOR primeiro (é a chave direta da rotação -- o
//     telefone é justamente o que mudou, então achar outro lead por ele seria
//     um duplicado), depois os telefones confiáveis que a própria Meta mandou.
//  2. Liga o BSUID novo (e o pai) ao lead -- nunca move identidade de outro lead.
//  3. Só se (2) deu certo, marca os BSUIDs anteriores como substituídos
//     (escopado por org E lead; nada é apagado).
//
// Nunca cria lead, nunca grava mensagem. Tudo atrás de BSUID_SUPPORT.
// Privacidade: nenhum identificador vai para log (quem loga é o chamador, sem PII).

import { bsuidSupportEnabled } from './bsuid-flags.ts'
import { findLeadByIdentity, linkIdentity, supersedeIdentity, type IdentityLinkVia } from './lead-identity.ts'

export type RotationOutcome =
  | 'identity_updated' // BSUID novo ligado ao lead
  | 'no_lead'          // nenhum lead da org corresponde
  | 'link_failed'      // conflito (BSUID novo é de outro lead) ou erro ao gravar
  | 'disabled'         // interruptor desligado: nada foi feito

export interface RotationInput {
  orgId: string
  wabaId?: string | null
  newBsuid: string
  newParentBsuid?: string | null
  /** BSUIDs anteriores possíveis (do corpo, do remetente, do campo `previous`). */
  previousBsuids: string[]
  /** Telefones que a PRÓPRIA Meta informou (`from`, `wa_id`) -- nunca texto livre. */
  phones: string[]
  via: Extract<IdentityLinkVia, 'system_message' | 'user_id_update'>
}

export async function rotateBsuid(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  input: RotationInput,
  /** `findLead` por telefone de index.ts (mesma função do fluxo normal). */
  findLeadByPhone: (phone: string) => Promise<{ id: string } | null>,
): Promise<RotationOutcome> {
  if (!bsuidSupportEnabled()) return 'disabled'

  const previous = Array.from(new Set(input.previousBsuids.filter(b => typeof b === 'string' && b !== '' && b !== input.newBsuid)))
  const phones = Array.from(new Set(input.phones.filter(p => typeof p === 'string' && p !== '')))

  let lead: { id: string } | null = null
  for (const bsuid of previous) {
    lead = await findLeadByIdentity(supabase, { orgId: input.orgId, bsuid })
    if (lead) break
  }
  if (!lead) {
    for (const phone of phones) {
      lead = await findLeadByPhone(phone)
      if (lead) break
    }
  }
  if (!lead) return 'no_lead'

  const linked = await linkIdentity(supabase, {
    orgId: input.orgId, leadId: lead.id, wabaId: input.wabaId ?? null,
    bsuid: input.newBsuid, parentBsuid: input.newParentBsuid ?? null, via: input.via,
  })
  if (!linked) return 'link_failed'

  for (const bsuid of previous) await supersedeIdentity(supabase, { orgId: input.orgId, leadId: lead.id, bsuid })
  return 'identity_updated'
}
