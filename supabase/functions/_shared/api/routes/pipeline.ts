// Rotas de PIPELINE (funil de vendas) da API pública.
//
//   GET /v1/pipeline/stages   -- etapas ATIVAS do funil da org (o que o Kanban mostra)
//   GET /v1/pipeline/summary  -- quantos leads há em cada etapa
//
// Só leitura: criar/renomear/reordenar etapa continua sendo coisa da UI
// (admin/owner, tem teto de 15 etapas por org via trigger). O `key` de cada
// etapa é exatamente o valor aceito/devolvido no campo `status` dos leads.
//
// PARIDADE COM A UI: `usePipelineStages` (src/features/pipeline) lê
// `pipeline_stages` da org com `deleted_at IS NULL` ordenado por `position`, e
// cai nos 4 estágios padrão se a org não tiver nenhuma linha ativa. Esta rota faz
// o mesmo. Conjunto PEQUENO por design (teto de 15 etapas ativas por org +
// os de sistema, migration 549) -- por isso devolve tudo, sem paginação.
//
// `vendido` é um status de sistema que o BANCO aceita sempre (trigger
// validate_lead_status, migration 547), mas só aparece na lista quando a org
// ativou a coluna "Vendido" no Kanban -- e a API só o aceita num lead com a coluna
// ativa (assertStatusAllowed): sem ela nenhuma coluna mostraria o lead e ele sumiria
// do funil. `meta.system_status_keys` lista os 5 slugs de sistema que existem.
//
// Colunas de `pipeline_stages` que NÃO saem: `org_id` (a org já é a do token) e
// `deleted_at` (só estágios ativos são devolvidos).

import { ok } from '../http.ts'
import { mapRpcError, unwrap } from '../db-errors.ts'
import { defineRoute, type RouteDef, type SupabaseLike } from '../types.ts'
import { SYSTEM_LEAD_STATUSES } from '../../pipeline-stages.ts'

const STAGE_COLUMNS = 'status,label,color,position,is_system,kind'

// Mesmo recorte do Kanban (KanbanColumn.tsx / Pipeline.tsx): oportunidades do
// Radar ainda pendentes ou recusadas não são leads "de verdade" -- ficam fora da
// contagem, senão o número da API divergiria do que a UI mostra na coluna.
const RADAR_GUARD = 'radar_status.is.null,radar_status.eq.aceito'

interface StageRow {
  status: string
  label: string
  color: string
  position: number
  is_system: boolean
  kind: string | null
}

export interface PublicStage {
  key: string
  label: string
  color: string
  /** 'system' = etapa nativa (novo, em_contato, ...); 'custom' = criada pela org. */
  kind: 'system' | 'custom'
  /** Papel da etapa no funil: entrada | em_andamento | ganho | perda (null se não definido). */
  category: string | null
  position: number
}

// Espelha insert_default_pipeline_stages() (migration 546) e
// DEFAULT_PIPELINE_STAGES da UI: só é usado se a org não tiver NENHUMA linha ativa
// (não deveria acontecer depois do backfill, mas a UI também é defensiva aqui).
const FALLBACK_STAGES: readonly StageRow[] = [
  { status: 'novo', label: 'Novo', color: '#09C0E0', position: 0, is_system: true, kind: 'entrada' },
  { status: 'em_contato', label: 'Em Contato', color: '#008BFE', position: 1, is_system: true, kind: 'em_andamento' },
  { status: 'qualificado', label: 'Qualificado', color: '#22c55e', position: 2, is_system: true, kind: 'ganho' },
  { status: 'descartado', label: 'Descartado', color: '#a1a1aa', position: 3, is_system: true, kind: 'perda' },
]

function toPublicStage(row: StageRow): PublicStage {
  return {
    key: row.status,
    label: row.label,
    color: row.color,
    kind: row.is_system ? 'system' : 'custom',
    category: row.kind ?? null,
    position: row.position,
  }
}

/** Etapas ativas da org, na ordem do Kanban. Exportada pra outros módulos reusarem. */
export async function fetchActiveStages(sb: SupabaseLike, orgId: string): Promise<PublicStage[]> {
  const rows = (unwrap(await sb
    .from('pipeline_stages')
    .select(STAGE_COLUMNS)
    .eq('org_id', orgId)
    .is('deleted_at', null)
    .order('position', { ascending: true })
    .order('status', { ascending: true })) ?? []) as StageRow[]
  return (rows.length > 0 ? rows : [...FALLBACK_STAGES]).map(toPublicStage)
}

// `select count` com head:true não devolve linhas: o total vem em `res.count`
// (por isso não dá pra usar `unwrap`, que só olha `data`).
async function countLeadsInStage(sb: SupabaseLike, orgId: string, stageKey: string): Promise<number> {
  const res = await sb
    .from('leads')
    .select('id', { count: 'exact', head: true })
    .eq('org_id', orgId)
    .eq('status', stageKey)
    .or(RADAR_GUARD)
    // LGPD: a contagem bate com GET /leads?status=, que esconde o anonimizado (o Kanban do app ainda o conta).
    .is('lgpd_erased_at', null)
  if (res.error) throw mapRpcError(res.error)
  return Number(res.count ?? 0)
}

export const pipelineRoutes: RouteDef[] = [
  defineRoute({
    method: 'GET',
    path: '/pipeline/stages',
    scope: 'pipeline:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Etapas do funil da organização (sistema + customizadas), na ordem do Kanban',
    handler: async (ctx) => {
      const stages = await fetchActiveStages(ctx.sb, ctx.orgId)
      return ok(stages, { system_status_keys: Array.from(SYSTEM_LEAD_STATUSES) })
    },
  }),

  defineRoute({
    method: 'GET',
    path: '/pipeline/summary',
    scope: 'pipeline:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Quantidade de leads em cada etapa do funil (mesma contagem de GET /leads?status=; não conta leads anonimizados por LGPD)',
    handler: async (ctx) => {
      const stages = await fetchActiveStages(ctx.sb, ctx.orgId)
      // No máximo ~20 consultas de contagem em paralelo (teto de 15 etapas
      // customizadas + as de sistema): cada uma só devolve um número, nunca linhas.
      const counts = await Promise.all(stages.map((stage) => countLeadsInStage(ctx.sb, ctx.orgId, stage.key)))
      const items = stages.map((stage, i) => ({
        key: stage.key,
        label: stage.label,
        position: stage.position,
        lead_count: counts[i],
      }))
      return ok(items, { total_leads: counts.reduce((sum, n) => sum + n, 0) })
    },
  }),
]
