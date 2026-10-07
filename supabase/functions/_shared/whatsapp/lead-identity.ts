// Identidade BSUID do lead (Task 9 do plano
// docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md; spec §5.2).
//
// MÓDULO NOVO, chamado AO LADO dos `findLead` por telefone (as 5 cópias NÃO
// são tocadas -- regra de ouro do spec §2b: telefone presente => caminho de
// hoje, byte a byte; o BSUID só entra onde hoje a mensagem seria descartada).
//
// Dois contratos:
//  - findLeadByIdentity: acha o lead pelo BSUID (ou BSUID pai) -- mesma forma
//    de retorno do findLead por telefone ({ id, unsubscribed_whatsapp }).
//  - linkIdentity: grava/atualiza o par BSUID <-> lead. BEST-EFFORT: nunca
//    lança, nunca bloqueia (timeout de 2 s) e nunca mexe em outro lead.
//
// Tudo atrás do interruptor BSUID_SUPPORT (bsuid-flags.ts): desligado, as duas
// funções devolvem na hora SEM fazer nenhuma consulta -- produção idêntica à
// de antes do BSUID.
//
// Privacidade: BSUID e username são dado pessoal. NUNCA entram em log. Atenção:
// a mensagem de erro do PostgREST pode trazer o valor (ex.: "Key (org_id,
// bsuid)=(...) already exists"), então só o `error.code` é logado.

import { bsuidSupportEnabled } from './bsuid-flags.ts'

export type IdentityLinkVia = 'inbound' | 'status' | 'contacts' | 'coexistence' | 'user_id_update' | 'system_message'

export interface LeadMatch {
  id: string
  unsubscribed_whatsapp: boolean
}

/** Teto de tempo do vínculo oportunista: nunca atrasar o processamento de uma mensagem por causa dele. */
export const LINK_TIMEOUT_MS = 2000
/** Só regrava `last_seen_at` se passou mais que isto (evita uma escrita por mensagem). */
export const LAST_SEEN_REFRESH_MS = 60 * 60 * 1000

// Limites iguais aos CHECKs da migration 602 (lead_whatsapp_identities_*_len).
const MIN_ID_LEN = 3
const MAX_ID_LEN = 160
const MAX_USERNAME_LEN = 100

function isPlausibleId(value: unknown): value is string {
  return typeof value === 'string' && value.length >= MIN_ID_LEN && value.length <= MAX_ID_LEN
}

/**
 * Valida um BSUID/BSUID pai ANTES de gravá-lo em qualquer coluna (inclusive
 * `whatsapp_messages.contact_bsuid`, que tem CHECK de tamanho): devolve o valor
 * plausível ou `null`. Um identificador fora do padrão NUNCA pode derrubar o
 * INSERT de uma mensagem (o dedup já foi gravado e a Meta não reenvia) -- por
 * isso o chamador grava `null` no lugar em vez de falhar. O formato do BSUID é
 * "provisório" segundo a própria Meta, então a régua é só de tamanho.
 */
export function sanitizeBsuid(value: unknown): string | null {
  return isPlausibleId(value) ? value : null
}

/**
 * BSUID tem o formato "<PAÍS>.<alfanumérico>" (pai: "US.ENT.<...>"); telefone só
 * tem dígitos. Serve para os campos em que a Meta ora manda telefone, ora BSUID
 * (ex.: `threads[].id` do histórico de coexistência).
 */
export function looksLikeBsuid(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z]{2}\.\S+$/.test(value) && isPlausibleId(value)
}

function warnCode(what: string, error: { code?: string } | null | undefined): void {
  console.warn(`[lead-identity] ${what} falhou code=${error?.code ?? 'n/a'}`)
}

/**
 * Acha o lead da org pelo BSUID e, se não houver, pelo BSUID pai. Devolve
 * `null` sem consultar nada quando o interruptor está desligado, quando não há
 * identificador plausível ou quando qualquer consulta falha (o chamador então
 * se comporta como hoje: descarta). Nunca lança.
 */
export async function findLeadByIdentity(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  params: { orgId: string; bsuid?: string | null; parentBsuid?: string | null },
): Promise<LeadMatch | null> {
  if (!bsuidSupportEnabled()) return null
  const { orgId } = params
  const bsuid = isPlausibleId(params.bsuid) ? params.bsuid : null
  const parentBsuid = isPlausibleId(params.parentBsuid) ? params.parentBsuid : null
  if (!orgId || (!bsuid && !parentBsuid)) return null

  try {
    let leadId: string | null = null

    if (bsuid) {
      const { data, error } = await supabase
        .from('lead_whatsapp_identities')
        .select('lead_id')
        .eq('org_id', orgId)
        .eq('bsuid', bsuid)
        .maybeSingle()
      if (error) { warnCode('busca por BSUID', error); return null }
      leadId = data?.lead_id ?? null
    }

    if (!leadId && parentBsuid) {
      const { data, error } = await supabase
        .from('lead_whatsapp_identities')
        .select('lead_id')
        .eq('org_id', orgId)
        .eq('parent_bsuid', parentBsuid)
        .order('last_seen_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (error) { warnCode('busca por BSUID pai', error); return null }
      leadId = data?.lead_id ?? null
    }

    if (!leadId) return null

    // Sempre org_id e lgpd_erased_at IS NULL: um BSUID preservado nunca pode
    // reaproveitar lead anonimizado nem apontar para lead de outra org.
    const { data: lead, error: leadErr } = await supabase
      .from('leads')
      .select('id, unsubscribed_whatsapp')
      .eq('id', leadId)
      .eq('org_id', orgId)
      .is('lgpd_erased_at', null)
      .maybeSingle()
    if (leadErr) { warnCode('busca do lead', leadErr); return null }
    if (!lead) return null
    return { id: lead.id, unsubscribed_whatsapp: lead.unsubscribed_whatsapp ?? false }
  } catch (e) {
    console.warn(`[lead-identity] findLeadByIdentity lançou ${e instanceof Error ? e.name : 'erro'}`)
    return null
  }
}

export interface LinkParams {
  orgId: string
  leadId: string
  wabaId?: string | null
  bsuid: string
  parentBsuid?: string | null
  username?: string | null
  via: IdentityLinkVia
}

/**
 * Liga o BSUID ao lead. Devolve true se a identidade ficou (ou já estava)
 * ligada a ESTE lead; false se desligado, inválido, em conflito com outro lead
 * (nunca move a identidade), em erro ou em timeout. Nunca lança.
 *
 * Não usa `upsert` do PostgREST de propósito: ele sobrescreveria `lead_id` e
 * moveria a identidade para outro lead -- o oposto do que o spec exige.
 */
export async function linkIdentity(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  params: LinkParams,
): Promise<boolean> {
  if (!bsuidSupportEnabled()) return false
  if (!params.orgId || !params.leadId || !isPlausibleId(params.bsuid)) return false
  return await bestEffort('linkIdentity', () => doLink(supabase, params))
}

/**
 * Executa `work` com teto de LINK_TIMEOUT_MS e sem nunca lançar: timeout ou
 * exceção viram `false` (e um aviso sem dado pessoal). Usado por tudo que é
 * "oportunista" no caminho de uma mensagem.
 */
async function bestEffort(what: string, work: () => Promise<boolean>): Promise<boolean> {
  let timer: number | undefined
  const timeout = new Promise<boolean>(resolve => {
    timer = setTimeout(() => {
      console.warn(`[lead-identity] ${what} excedeu o tempo -- seguindo sem vincular`)
      resolve(false)
    }, LINK_TIMEOUT_MS) as unknown as number
  })
  try {
    return await Promise.race([work(), timeout])
  } catch (e) {
    console.warn(`[lead-identity] ${what} lançou ${e instanceof Error ? e.name : 'erro'}`)
    return false
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Marca o BSUID ANTERIOR do lead como substituído (o usuário trocou de número
 * e a Meta gerou um BSUID novo). Nada é apagado: o antigo continua casando
 * eventos atrasados. Escopado por org E lead -- um evento inconsistente nunca
 * encosta na identidade de outro lead --, e só afeta quem ainda não foi
 * substituído (o primeiro `superseded_at` fica). Best-effort: nunca lança.
 */
export async function supersedeIdentity(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  params: { orgId: string; leadId: string; bsuid: string },
): Promise<boolean> {
  if (!bsuidSupportEnabled()) return false
  if (!params.orgId || !params.leadId || !isPlausibleId(params.bsuid)) return false
  return await bestEffort('supersedeIdentity', async () => {
    const { error } = await supabase
      .from('lead_whatsapp_identities')
      .update({ superseded_at: new Date().toISOString() })
      .eq('org_id', params.orgId)
      .eq('lead_id', params.leadId)
      .eq('bsuid', params.bsuid)
      .is('superseded_at', null)
    if (error) { warnCode('substituição da identidade', error); return false }
    return true
  })
}

// deno-lint-ignore no-explicit-any
async function doLink(supabase: any, p: LinkParams): Promise<boolean> {
  const username = typeof p.username === 'string' && p.username.trim() !== ''
    ? p.username.trim().slice(0, MAX_USERNAME_LEN)
    : null
  const parentBsuid = isPlausibleId(p.parentBsuid) ? p.parentBsuid : null
  const nowIso = new Date().toISOString()

  const { data: existing, error: selErr } = await supabase
    .from('lead_whatsapp_identities')
    .select('id, lead_id, parent_bsuid, username, last_seen_at')
    .eq('org_id', p.orgId)
    .eq('bsuid', p.bsuid)
    .maybeSingle()
  if (selErr) { warnCode('leitura da identidade', selErr); return false }

  if (existing) {
    if (existing.lead_id !== p.leadId) {
      // Telefone/lead vence: a identidade NÃO é movida (spec §5.2).
      console.warn('[lead-identity] identity_conflict: BSUID já ligado a outro lead -- mantido como está')
      return false
    }
    const patch: Record<string, unknown> = {}
    if (parentBsuid && parentBsuid !== existing.parent_bsuid) patch.parent_bsuid = parentBsuid
    if (username && username !== existing.username) patch.username = username
    const lastSeen = existing.last_seen_at ? Date.parse(existing.last_seen_at) : 0
    const stale = !Number.isFinite(lastSeen) || Date.now() - lastSeen > LAST_SEEN_REFRESH_MS
    if (Object.keys(patch).length === 0 && !stale) return true
    patch.last_seen_at = nowIso
    const { error: updErr } = await supabase.from('lead_whatsapp_identities').update(patch).eq('id', existing.id)
    if (updErr) { warnCode('atualização da identidade', updErr); return false }
    return true
  }

  const { error: insErr } = await supabase.from('lead_whatsapp_identities').insert({
    org_id: p.orgId,
    lead_id: p.leadId,
    waba_id: p.wabaId ?? null,
    bsuid: p.bsuid,
    parent_bsuid: parentBsuid,
    username,
    linked_via: p.via,
    first_seen_at: nowIso,
    last_seen_at: nowIso,
  })
  if (insErr) {
    // 23505: outra requisição inseriu o mesmo BSUID entre a leitura e a escrita. Só é
    // benigno se o vencedor ligou o BSUID a ESTE lead: se foi a outro lead é conflito
    // (nunca devolver "ligado" por engano -- o chamador marcaria o BSUID antigo como
    // substituído sem o novo estar ligado a este lead).
    if (insErr.code === '23505') return await sameLeadWon(supabase, p)
    warnCode('inserção da identidade', insErr)
    return false
  }
  return true
}

// deno-lint-ignore no-explicit-any
async function sameLeadWon(supabase: any, p: LinkParams): Promise<boolean> {
  const { data: winner, error } = await supabase
    .from('lead_whatsapp_identities')
    .select('id, lead_id')
    .eq('org_id', p.orgId)
    .eq('bsuid', p.bsuid)
    .maybeSingle()
  if (error) { warnCode('releitura após conflito', error); return false }
  if (winner?.lead_id === p.leadId) return true
  console.warn('[lead-identity] identity_conflict: BSUID ligado a outro lead por requisição concorrente -- mantido como está')
  return false
}

export interface LinkBatchResult {
  /** Vínculos que chegaram a ser tentados. */
  attempted: number
  linked: number
  /** Não tentados: interruptor desligado ou orçamento de tempo esgotado. */
  skipped: number
}

/** Teto de tempo TOTAL para descarregar uma fila de vínculos (cada um já tem 2 s, mas a soma não tinha limite). */
export const LINK_BATCH_BUDGET_MS = 4000

/**
 * Descarrega uma fila de vínculos em sequência com orçamento total de tempo: o
 * webhook da Meta tem prazo e o runtime mata a função aos 60 s, então vínculo é
 * oportunista e nunca pode consumir o prazo do processamento principal. Ao esgotar
 * o orçamento, os restantes ficam para a próxima entrega (o par volta no próximo
 * evento do mesmo contato). Nunca lança.
 */
export async function linkIdentities(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  links: LinkParams[],
  budgetMs: number = LINK_BATCH_BUDGET_MS,
  now: () => number = Date.now,
): Promise<LinkBatchResult> {
  if (!bsuidSupportEnabled()) return { attempted: 0, linked: 0, skipped: links.length }
  const started = now()
  let attempted = 0
  let linked = 0
  for (const link of links) {
    if (now() - started > budgetMs) {
      console.warn(`[lead-identity] orçamento de tempo dos vínculos esgotado -- ${links.length - attempted} adiado(s) para a próxima entrega`)
      break
    }
    attempted++
    if (await linkIdentity(supabase, link)) linked++
  }
  return { attempted, linked, skipped: links.length - attempted }
}
