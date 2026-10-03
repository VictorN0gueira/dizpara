// Acesso a dados e efeitos colaterais compartilhados pelas rotas de leads.
//
// REGRA DE OURO (CLAUDE.md / brief da API): `ctx.sb` é service_role e BYPASSA
// RLS, então TODA consulta aqui filtra `org_id` -- e um lead de outra org é
// indistinguível de um lead que não existe (404).

import { fireAutomationEvent } from '../effects.ts'
import { unwrap } from '../db-errors.ts'
import { isUuid } from '../http.ts'
import { LEAD_SELECT } from '../lead-fields.ts'
import { type ApiContext, errors } from '../types.ts'
import { isAllowedLeadStatus } from '../../pipeline-stages.ts'
import { fetchActiveStages } from './pipeline.ts'
import {
  applyCustomFieldChanges,
  type CustomFieldChanges,
  type CustomFieldDef,
  GENERIC_DOMAINS,
  invalidField,
  isQueryableDomain,
  normalizeDomain,
  normalizePhoneDigits,
  validateCustomFields,
} from './leads-input.ts'

export type PublicLead = Record<string, unknown> & { id: string }

/**
 * Mesmo guard de applyLeadFilters (UI): lead em triagem do Radar ('pendente')
 * ou recusado ('arquivado') ainda NÃO é um lead da carteira -- a tela de Leads
 * os esconde, então a API também. É uma constante, nunca dado do cliente.
 */
export const RADAR_VISIBLE_FILTER = 'radar_status.is.null,radar_status.eq.aceito'

export function leadIdParam(ctx: ApiContext): string {
  const id = ctx.params.id
  if (!isUuid(id)) throw errors.invalid('ID do lead inválido.')
  return id
}

/**
 * Lê colunas de UM lead visível da org (não apagado por LGPD, não em triagem do
 * Radar) ou lança 404. `columns` é sempre uma lista fixa do código, nunca do cliente.
 */
export async function loadVisibleLead<T>(ctx: ApiContext, id: string, columns: string): Promise<T> {
  const row = unwrap(
    await ctx.sb.from('leads').select(columns)
      .eq('id', id).eq('org_id', ctx.orgId)
      .is('lgpd_erased_at', null)
      .or(RADAR_VISIBLE_FILTER)
      .maybeSingle(),
  ) as T | null
  if (!row) throw errors.notFound('Lead')
  return row
}

/**
 * `leads.is_favorite` é uma coluna MORTA desde a migration 152 -- favorito é por
 * usuário (`lead_favorites`). Sobrepõe o valor real do DONO DO TOKEN, que é o
 * que o usuário veria na tela. `lead_favorites` não tem org_id; o escopo vem de
 * `user_id` = dono do token + ids de leads que JÁ foram filtrados por org.
 */
export async function withUserFavorites(ctx: ApiContext, rows: PublicLead[]): Promise<PublicLead[]> {
  if (rows.length === 0) return rows
  const favoriteIds = new Set<string>()
  // Em blocos: 200 ids numa URL só (~7,5 KB) chegariam perto do limite de
  // cabeçalho do Kong/PostgREST.
  for (let i = 0; i < rows.length; i += FAVORITE_LOOKUP_CHUNK) {
    const chunk = rows.slice(i, i + FAVORITE_LOOKUP_CHUNK).map((r) => r.id)
    const favorites = unwrap(
      await ctx.sb.from('lead_favorites').select('lead_id')
        .eq('user_id', ctx.userId)
        .in('lead_id', chunk),
    ) as Array<{ lead_id: string }> | null
    for (const f of favorites ?? []) favoriteIds.add(f.lead_id)
  }
  return rows.map((row) => ({ ...row, is_favorite: favoriteIds.has(row.id) }))
}

const FAVORITE_LOOKUP_CHUNK = 50

/** Teto de favoritos usados como filtro `id IN (...)` (mesma técnica da UI, mas com limite explícito em vez de 414 silencioso). */
export const MAX_FAVORITE_FILTER_IDS = 150

/** Ids dos leads favoritos do dono do token; 422 se passar do teto de filtro. */
export async function loadFavoriteLeadIds(ctx: ApiContext): Promise<string[]> {
  const rows = unwrap(
    await ctx.sb.from('lead_favorites').select('lead_id')
      .eq('user_id', ctx.userId)
      .limit(MAX_FAVORITE_FILTER_IDS + 1),
  ) as Array<{ lead_id: string }> | null
  const ids = (rows ?? []).map((r) => r.lead_id).filter(isUuid)
  if (ids.length > MAX_FAVORITE_FILTER_IDS) {
    throw errors.unprocessable(
      `O filtro is_favorite suporta até ${MAX_FAVORITE_FILTER_IDS} favoritos por usuário. Remova alguns favoritos ou filtre por outros campos.`,
    )
  }
  return ids
}

/** Marca/desmarca o favorito do dono do token (equivale ao toggle_lead_favorite da UI, que usa auth.uid() e por isso não roda aqui). */
export async function setUserFavorite(ctx: ApiContext, leadId: string, on: boolean): Promise<void> {
  if (on) {
    unwrap(await ctx.sb.from('lead_favorites').upsert(
      { user_id: ctx.userId, lead_id: leadId },
      { onConflict: 'user_id,lead_id', ignoreDuplicates: true },
    ))
    return
  }
  unwrap(await ctx.sb.from('lead_favorites').delete().eq('user_id', ctx.userId).eq('lead_id', leadId))
}

/** Lead no formato público (LEAD_SELECT) -- resposta de toda rota de escrita. */
export async function readPublicLead(ctx: ApiContext, id: string): Promise<PublicLead> {
  const row = unwrap(
    await ctx.sb.from('leads').select(LEAD_SELECT)
      .eq('id', id).eq('org_id', ctx.orgId)
      .is('lgpd_erased_at', null)
      .maybeSingle(),
  ) as PublicLead | null
  if (!row) throw errors.notFound('Lead')
  const [lead] = await withUserFavorites(ctx, [row])
  return lead
}

// ─── validações que dependem do banco ────────────────────────────────────────

/** Estágio de sistema ou estágio customizado ATIVO da org (mesmo helper dos motores de automação). */
export async function assertStatusAllowed(ctx: ApiContext, status: string): Promise<void> {
  // `vendido` é de sistema mas OPCIONAL no Kanban: o banco aceita sempre, só que sem a coluna
  // ativa nenhuma coluna mostra o status e o lead SOME do funil (só reaparece em Leads > Todos).
  // A tela só oferece as etapas ativas; a API segue a mesma regra (achado da revisão de visibilidade).
  if (status === 'vendido') {
    const active = await fetchActiveStages(ctx.sb, ctx.orgId)
    if (active.some((stage) => stage.key === 'vendido')) return
    throw invalidField('status', 'a etapa "vendido" não está ativa no funil desta organização (ative a coluna Vendido no Kanban; consulte GET /pipeline/stages).')
  }
  if (await isAllowedLeadStatus(ctx.sb, ctx.orgId, status)) return
  throw invalidField('status', 'estágio inexistente nesta organização (consulte GET /pipeline/stages).')
}

/** Definições de campo personalizado DA ORG; só consulta se o corpo trouxe custom_fields. */
async function loadCustomFieldDefs(ctx: ApiContext): Promise<CustomFieldDef[]> {
  const rows = unwrap(
    await ctx.sb.from('lead_custom_field_definitions').select('key,field_type,options')
      .eq('org_id', ctx.orgId),
  ) as CustomFieldDef[] | null
  return rows ?? []
}

/**
 * custom_fields final (existente + mudanças) ou `undefined` se o corpo não
 * trouxe o campo. PATCH faz MERGE (null/"" remove a chave); a UI substitui o
 * objeto inteiro porque tem todos os valores carregados, uma integração não.
 */
export async function resolveCustomFields(
  ctx: ApiContext,
  input: Record<string, unknown> | undefined,
  current: Record<string, unknown>,
): Promise<Record<string, unknown> | undefined> {
  if (input === undefined) return undefined
  if (Object.keys(input).length === 0) return current
  const changes = validateCustomFields(input, await loadCustomFieldDefs(ctx))
  return applyCustomFieldChanges(current, changes)
}

/**
 * Valida `custom_fields` do PATCH SEM mesclar: devolve só o que muda (`set`/`remove`) ou `undefined`
 * quando não há nada a aplicar (campo ausente ou `{}`). A mescla acontece NO BANCO
 * (applyLeadCustomFieldChanges): ler o objeto, mesclar em JS e regravar perdia chaves quando duas
 * requisições chegavam juntas (QA ao vivo 2026-10-03: 10 PATCH paralelos deixavam 1-4 chaves).
 */
export async function resolveCustomFieldChanges(
  ctx: ApiContext,
  input: Record<string, unknown> | undefined,
): Promise<CustomFieldChanges | undefined> {
  if (input === undefined || Object.keys(input).length === 0) return undefined
  return validateCustomFields(input, await loadCustomFieldDefs(ctx))
}

/** Aplica `set`/`remove` ao custom_fields do lead de forma atômica (um UPDATE no banco). 404 se o lead sumiu/foi anonimizado. */
export async function applyLeadCustomFieldChanges(ctx: ApiContext, leadId: string, changes: CustomFieldChanges): Promise<void> {
  if (Object.keys(changes.set).length === 0 && changes.remove.length === 0) return
  const merged = unwrap(
    await ctx.sb.rpc('api_merge_lead_custom_fields', {
      p_lead_id: leadId,
      p_org_id: ctx.orgId,
      p_set: changes.set,
      p_remove: changes.remove,
    }),
  )
  // A RPC devolve o objeto final; null = nenhuma linha (lead de outra org, apagado ou anonimizado).
  if (merged === null || merged === undefined) throw errors.notFound('Lead')
}

/**
 * Atribuição de responsável. Replica prevent_member_reassignment(), cujo
 * ramo de service_role só confere a org (o gateway É service_role, então a
 * regra de "vendedor" teria sumido): o responsável precisa ser da MESMA org e
 * um vendedor ('member') só pode pegar lead sem dono para si mesmo.
 */
export async function assertCanAssign(
  ctx: ApiContext,
  next: string | null,
  current: string | null,
): Promise<void> {
  if (next === current) return

  if (next !== null) {
    const target = unwrap(
      await ctx.sb.from('profiles').select('id').eq('id', next).eq('org_id', ctx.orgId).maybeSingle(),
    )
    if (!target) throw invalidField('assigned_to', 'usuário não encontrado nesta organização.')
  }

  const owner = unwrap(
    await ctx.sb.from('profiles').select('role').eq('id', ctx.userId).eq('org_id', ctx.orgId).maybeSingle(),
  ) as { role: string } | null
  if (owner?.role !== 'member') return

  const claimsForSelf = current === null && next === ctx.userId
  if (!claimsForSelf) throw errors.forbidden('Vendedores só podem pegar leads sem atribuição para si mesmos.')
}

// ─── duplicata ───────────────────────────────────────────────────────────────

/** Lead que já existe com a mesma chave; `visible=false` = oportunidade do Radar ainda não aceita (a tela não a mostra). */
export interface DuplicateLead {
  id: string
  visible: boolean
}

const isRadarVisible = (radarStatus: string | null | undefined): boolean => radarStatus == null || radarStatus === 'aceito'

async function findByPhone(ctx: ApiContext, phone: string | null | undefined): Promise<DuplicateLead | null> {
  const digits = phone ? normalizePhoneDigits(phone) : ''
  if (digits === '') return null
  const rows = unwrap(
    await ctx.sb.from('leads').select('id,radar_status')
      .eq('org_id', ctx.orgId).eq('phone_digits', digits)
      .neq('status', 'descartado').is('lgpd_erased_at', null)
      .limit(1),
  ) as Array<{ id: string; radar_status?: string | null }> | null
  const row = rows?.[0]
  return row ? { id: row.id, visible: isRadarVisible(row.radar_status) } : null
}

async function findByDomain(ctx: ApiContext, website: string | null | undefined): Promise<DuplicateLead | null> {
  const domain = website ? normalizeDomain(website) : ''
  if (!isQueryableDomain(domain) || GENERIC_DOMAINS.has(domain)) return null
  // O ILIKE só PRÉ-FILTRA candidatos (o domínio já passou pelo alfabeto de
  // hostname, sem curinga); a igualdade exata, com a mesma normalização do SQL,
  // é conferida em código -- um padrão por variação de esquema/www/caminho seria
  // 10 consultas.
  const rows = unwrap(
    await ctx.sb.from('leads').select('id,website,radar_status')
      .eq('org_id', ctx.orgId)
      .neq('status', 'descartado').is('lgpd_erased_at', null)
      .ilike('website', `%${domain}%`)
      .limit(200),
  ) as Array<{ id: string; website: string | null; radar_status?: string | null }> | null
  const match = (rows ?? []).find((r) => r.website !== null && normalizeDomain(r.website) === domain)
  return match ? { id: match.id, visible: isRadarVisible(match.radar_status) } : null
}

/**
 * Lead já existente com o MESMO telefone (só dígitos) ou o MESMO domínio de
 * site -- a regra de find_existing_duplicate_keys() do importador de CSV, que
 * não roda aqui (usa my_org_id(), NULL com service_role). Leads 'descartado'
 * não contam, como lá.
 */
export async function findDuplicateLead(
  ctx: ApiContext,
  keys: { phone?: string | null; website?: string | null },
): Promise<DuplicateLead | null> {
  const [byPhone, byDomain] = await Promise.all([
    findByPhone(ctx, keys.phone),
    findByDomain(ctx, keys.website),
  ])
  return byPhone ?? byDomain
}

// ─── tags (RPCs atômicas) ────────────────────────────────────────────────────

/**
 * add/remove_lead_tag_atomic (definição VIVA conferida): `UPDATE ... WHERE
 * id AND org_id` -- escopadas pela org do parâmetro -- e devolvem
 * `{tags, changed}`. `changed=false` = a tag já estava (add) / não estava (remove).
 */
export async function rpcTag(
  ctx: ApiContext,
  fn: 'add_lead_tag_atomic' | 'remove_lead_tag_atomic',
  leadId: string,
  tag: string,
): Promise<boolean> {
  const result = unwrap(
    await ctx.sb.rpc(fn, { p_lead_id: leadId, p_org_id: ctx.orgId, p_tag: tag }),
  ) as { changed?: boolean } | null
  return result?.changed === true
}

// ─── foto do lead (limpeza no Storage, como a UI) ────────────────────────────

const PHOTO_BUCKET = 'lead-photos'
const PHOTO_MARKER = `/${PHOTO_BUCKET}/`

/** Caminho do arquivo no bucket a partir da URL (assinada ou pública), ou null. Mesma lógica de Leads.tsx. */
export function photoObjectPath(photoUrl: string | null | undefined): string | null {
  if (!photoUrl) return null
  const idx = photoUrl.indexOf(PHOTO_MARKER)
  if (idx === -1) return null
  const rest = photoUrl.slice(idx + PHOTO_MARKER.length).split('?')[0]
  return rest.length > 0 ? rest : null
}

/**
 * A UI remove a foto do bucket depois de excluir o lead (senão fica órfã pra
 * sempre -- achado 14.6 da auditoria). Aqui também; falha de Storage NUNCA
 * desfaz a exclusão do lead (já commitada), só vai pro log.
 */
export async function removeLeadPhoto(ctx: ApiContext, photoUrl: string | null | undefined): Promise<void> {
  const path = photoObjectPath(photoUrl)
  if (!path) return
  // `photo_url` é gravável por qualquer membro via PostgREST, e esta remoção usa a
  // service_role (ignora a policy do bucket): sem este filtro um lead com
  // photo_url apontando pra pasta de OUTRA org apagaria o arquivo dela. Os
  // arquivos desta org ficam sempre sob `<org_id>/` (_shared/place-photo.ts).
  if (!path.startsWith(`${ctx.orgId}/`) || path.includes('..')) {
    console.error('[api-v1] foto de lead fora da pasta da organização: remoção ignorada')
    return
  }
  try {
    const { error } = await ctx.sb.storage.from(PHOTO_BUCKET).remove([path])
    if (error) console.error('[api-v1] falha ao remover foto de lead excluído:', error.message)
  } catch (e) {
    console.error('[api-v1] falha ao remover foto de lead excluído:', e instanceof Error ? e.message : e)
  }
}

// ─── eventos de automação (os triggers de banco ignoram service_role) ────────

export async function fireTagAddedEvents(ctx: ApiContext, leadId: string, tags: readonly string[]): Promise<void> {
  await Promise.all(tags.map((tag) =>
    fireAutomationEvent('tag_added', { org_id: ctx.orgId, lead_id: leadId, added_tag: tag })
  ))
}

export async function fireStatusChangedEvent(
  ctx: ApiContext,
  leadId: string,
  oldStatus: string,
  newStatus: string,
): Promise<void> {
  await fireAutomationEvent('lead_status_changed', {
    org_id: ctx.orgId,
    lead_id: leadId,
    old_status: oldStatus,
    new_status: newStatus,
  })
}
