// Quem recebe a mensagem Meta: telefone ou BSUID (Task 22 do plano
// docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md; spec §5.5).
//
// REGRA DE OURO: telefone VÁLIDO sempre vence -- é o caminho de hoje, byte a byte.
// O BSUID só entra onde hoje o envio falharia (lead sem telefone ou com telefone
// que não normaliza), e só com BSUID_SUPPORT ligado. Nunca se manda os dois, e um
// BSUID NUNCA passa por normalizeBrazilianPhone (só o campo `phone` do lead passa).
//
// Qual identidade usar quando o lead tem várias:
//  1. ignora as SUBSTITUÍDAS (o usuário trocou de número e a Meta gerou BSUID novo:
//     o antigo só serve para casar eventos atrasados, nunca para enviar);
//  2. prefere a da MESMA WABA da instância (BSUID vale no portfólio que o gerou),
//     senão a mais recente de qualquer WABA da org (a WABA pode ser nula/desconhecida
//     ou o portfólio ser o mesmo);
//  3. se a escolhida é de OUTRA WABA e tem BSUID pai, usa o pai (feito para valer
//     entre portfólios); senão o próprio BSUID.

import { bsuidSupportEnabled } from './bsuid-flags.ts'
import { normalizeBrazilianPhone } from '../phone-normalize.ts'

export interface LeadIdentity {
  bsuid: string
  parent_bsuid: string | null
  waba_id: string | null
  last_seen_at?: string | null
  superseded_at?: string | null
}

export type MetaRecipient =
  | { kind: 'phone'; to: string }
  | {
    kind: 'bsuid'
    /** Valor que vai em `recipient` na Graph API (BSUID ou, nos casos acima, o BSUID pai). */
    recipientBsuid: string
    source: 'bsuid' | 'parent_bsuid'
    /** BSUID da identidade escolhida (é este que se grava em `contact_bsuid`). */
    identityBsuid: string
  }
  | null

function lastSeenMs(i: LeadIdentity): number {
  const t = i.last_seen_at ? Date.parse(i.last_seen_at) : NaN
  return Number.isFinite(t) ? t : 0
}

export function resolveMetaRecipient(
  lead: { phone?: string | null },
  identities: LeadIdentity[],
  instance: { wabaId?: string | null },
): MetaRecipient {
  // 1) Telefone válido vence (caminho de hoje). Só o campo `phone` é normalizado.
  const normalized = lead.phone ? normalizeBrazilianPhone(lead.phone) : null
  if (normalized) return { kind: 'phone', to: normalized }

  // 2) Sem BSUID_SUPPORT o resultado é o de hoje: sem telefone válido, nada a enviar.
  if (!bsuidSupportEnabled()) return null

  const active = identities
    .filter(i => !i.superseded_at && typeof i.bsuid === 'string' && i.bsuid !== '')
    .sort((a, b) => lastSeenMs(b) - lastSeenMs(a))
  if (active.length === 0) return null

  const sameWaba = instance.wabaId ? active.filter(i => i.waba_id === instance.wabaId) : []
  const chosen = sameWaba[0] ?? active[0]

  const crossesPortfolio = Boolean(instance.wabaId) && chosen.waba_id !== instance.wabaId
  if (crossesPortfolio && chosen.parent_bsuid) {
    return { kind: 'bsuid', recipientBsuid: chosen.parent_bsuid, source: 'parent_bsuid', identityBsuid: chosen.bsuid }
  }
  return { kind: 'bsuid', recipientBsuid: chosen.bsuid, source: 'bsuid', identityBsuid: chosen.bsuid }
}

/**
 * Identidades BSUID de UM lead da org. Só consulta com o interruptor ligado
 * (desligado: `[]` e zero consultas). Melhor-esforço: erro vira `[]` e um aviso
 * só com o código (nunca o BSUID).
 */
export async function loadLeadIdentities(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  orgId: string,
  leadId: string,
): Promise<LeadIdentity[]> {
  if (!bsuidSupportEnabled() || !orgId || !leadId) return []
  try {
    const { data, error } = await supabase
      .from('lead_whatsapp_identities')
      .select('bsuid, parent_bsuid, waba_id, last_seen_at, superseded_at')
      .eq('org_id', orgId)
      .eq('lead_id', leadId)
    if (error) {
      console.warn(`[recipient-resolve] leitura das identidades falhou code=${error.code ?? 'n/a'}`)
      return []
    }
    return (data ?? []) as LeadIdentity[]
  } catch (e) {
    console.warn(`[recipient-resolve] leitura das identidades lançou ${e instanceof Error ? e.name : 'erro'}`)
    return []
  }
}

/** Destinatário BSUID (a variante `kind: 'bsuid'` de MetaRecipient). */
export type BsuidRecipient = Extract<MetaRecipient, { kind: 'bsuid' }>

/**
 * Ponto ÚNICO que os motores de envio Meta (send-whatsapp, trigger-processor,
 * flow-processor) chamam: devolve o destinatário BSUID SÓ quando o telefone do
 * lead não serve (ausente ou inválido) E há uma identidade utilizável. Em
 * qualquer outro caso devolve `null` e o chamador segue o caminho de SEMPRE --
 * com interruptor desligado ou telefone válido nem consulta a tabela.
 */
export async function resolveBsuidFallback(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  orgId: string,
  leadId: string,
  lead: { phone?: string | null },
  wabaId: string | null | undefined,
): Promise<BsuidRecipient | null> {
  if (!bsuidSupportEnabled()) return null
  if (lead.phone && normalizeBrazilianPhone(lead.phone)) return null
  const identities = await loadLeadIdentities(supabase, orgId, leadId)
  const resolved = resolveMetaRecipient(lead, identities, { wabaId })
  return resolved?.kind === 'bsuid' ? resolved : null
}

/**
 * Lead SEM telefone nos motores de automação (trigger-processor, flow-processor).
 * Os dois abortam/pulam ANTES do ramo Meta quando `lead.phone` é vazio -- um lead só
 * com BSUID nunca chegaria ao envio. Este passo resolve a instância sozinho e só
 * deixa passar o que é Meta + identidade utilizável: Evolution nunca recebe BSUID,
 * instância de outra org nunca casa, e com BSUID_SUPPORT desligado devolve `null`
 * SEM consultar nada (a automação segue abortando exatamente como hoje).
 */
export async function resolveBsuidForPhonelessLead(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  orgId: string,
  leadId: string,
  instanceId: string | null | undefined,
): Promise<BsuidRecipient | null> {
  if (!bsuidSupportEnabled() || !orgId || !leadId || !instanceId) return null
  try {
    const { data: instance, error } = await supabase
      .from('whatsapp_instances')
      .select('provider, waba_id')
      .eq('id', instanceId)
      .eq('org_id', orgId)
      .maybeSingle()
    if (error) {
      console.warn(`[recipient-resolve] leitura da instância falhou code=${error.code ?? 'n/a'}`)
      return null
    }
    if (instance?.provider !== 'meta_official') return null
    return await resolveBsuidFallback(supabase, orgId, leadId, { phone: null }, instance.waba_id)
  } catch (e) {
    console.warn(`[recipient-resolve] resolução para lead sem telefone lançou ${e instanceof Error ? e.name : 'erro'}`)
    return null
  }
}
