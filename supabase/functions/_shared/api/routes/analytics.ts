// Rota de ANALYTICS (métricas agregadas) da API pública.
//
//   GET /v1/analytics/summary -- os mesmos 4 widgets que o Dashboard
//     (src/features/dashboard/Dashboard.tsx:153-219) mostra: estatísticas de
//     campanhas, leads por dia (30 dias), leads por estado (30 dias) e
//     distribuição de score da base. Diferente do Dashboard, os 3 widgets de
//     leads aqui excluem leads anonimizados por LGPD e oportunidades do Radar
//     ainda pendentes/recusadas (migration 630) -- mesma contagem de
//     `GET /leads`, não do Dashboard.
//
// Só leitura: nenhuma escrita, nenhum efeito colateral.
//
// ATENÇÃO -- RPCs PRÓPRIAS, NÃO as do Dashboard: `campaign_stats()`,
// `get_leads_by_day_30()`, `get_leads_by_state_30()` e `lead_score_stats()`
// (as que o Dashboard chama) são TODAS niládicas e resolvem a organização via
// `public.my_org_id()` = `SELECT org_id FROM profiles WHERE id = auth.uid()`
// -- dependem do `auth.uid()` da SESSÃO do usuário autenticado. Este gateway
// chama todo handler com um cliente `service_role` ÚNICO e COMPARTILHADO,
// sem JWT de usuário nenhum (`api-v1/index.ts`) -- `auth.uid()` é sempre NULL
// aqui, logo `my_org_id()` também seria NULL e as RPCs do Dashboard
// devolveriam zero linhas SEMPRE, pra qualquer organização, sem erro nenhum
// (achado ao implementar esta rota, não previsto no plano original). Por
// isso esta rota chama 4 RPCs NOVAS e SEPARADAS, criadas na migration 629,
// com a MESMA lógica de agregação só que parametrizadas por `p_org_id`
// explícito -- exatamente o mesmo padrão que toda OUTRA RPC deste gateway já
// usa (`api_campaign_pause`, `api_webhook_list`, `api_create_campaign`
// etc.). Ver o cabeçalho da migration 629 para os detalhes completos.

import { ok } from '../http.ts'
import { brtDateKey } from '../../brt-time.ts'
import { defineRoute, errors, type ApiContext, type ApiResult, type RouteDef } from '../types.ts'

/** Janela de dias de `leads_by_day` -- mesma janela que `api_leads_by_day_30` agrega no banco. */
const DAYS_WINDOW = 30
const MS_PER_DAY = 24 * 60 * 60 * 1000

interface CampaignStatsRow {
  totalEnviados?: number | string
  totalFailed?: number | string
  concluidas?: number | string
}

interface LeadScoreStatsRow {
  hot?: number | string
  warm?: number | string
  cold?: number | string
  total?: number | string
  avg?: number | string
}

interface LeadsByDayRow {
  /** `DD/MM` (Brasília) -- o mesmo formato que `api_leads_by_day_30` devolve. */
  date: string
  leads: number | string
}

interface LeadsByStateRow {
  state: string
  count: number | string
}

/**
 * Os `DAYS_WINDOW` dias da janela, mais antigo primeiro, como data ISO
 * (`AAAA-MM-DD`) calculada em horário de Brasília -- convenção do projeto
 * (CLAUDE.md: toda data que a API/produto mostra é em America/Sao_Paulo,
 * nunca UTC puro). A RPC `api_leads_by_day_30` agrupa por
 * `created_at AT TIME ZONE 'America/Sao_Paulo'`, então "hoje" tem que ser
 * calculado no MESMO fuso para os dois lados baterem exatamente -- um
 * `new Date().toISOString().slice(0, 10)` (UTC puro) desalinharia a janela
 * entre 21h e 24h (horário de Brasília).
 */
function buildDateWindow(now: Date): string[] {
  const days: string[] = []
  for (let i = DAYS_WINDOW - 1; i >= 0; i--) {
    days.push(brtDateKey(new Date(now.getTime() - i * MS_PER_DAY)))
  }
  return days
}

/** `AAAA-MM-DD` -> `DD/MM` -- a chave que `api_leads_by_day_30` usa pra cada dia. */
function toDdMm(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
}

/**
 * Preenche os `DAYS_WINDOW` dias da janela com o que a RPC devolveu (dias sem
 * lead nunca aparecem na RPC -- mesmo preenchimento que `Dashboard.tsx:176-184`
 * já faz no cliente, replicado aqui pra API nunca expor buraco no array).
 * DECISÃO DE FORMATO (não especificada no plano): a RPC devolve a data como
 * `DD/MM` (sem ano, exibição pt-BR) -- formato ambíguo e não-ISO pra uma
 * resposta de API. Esta função converte pra `AAAA-MM-DD` (ISO 8601) usando o
 * ano/mês real de cada um dos 30 dias (derivado de "hoje", não da string
 * `DD/MM` em si, que nunca carrega ano).
 */
function buildLeadsByDay(rows: readonly LeadsByDayRow[], now: Date): Array<{ date: string; leads: number }> {
  const leadsByDdMm = new Map<string, number>()
  for (const row of rows) leadsByDdMm.set(row.date, Number(row.leads))
  return buildDateWindow(now).map((iso) => ({ date: iso, leads: leadsByDdMm.get(toDdMm(iso)) ?? 0 }))
}

async function fetchSummary(ctx: ApiContext): Promise<ApiResult> {
  const [campaignRes, dayRes, stateRes, scoreRes] = await Promise.all([
    ctx.sb.rpc('api_campaign_stats', { p_org_id: ctx.orgId }),
    ctx.sb.rpc('api_leads_by_day_30', { p_org_id: ctx.orgId }),
    ctx.sb.rpc('api_leads_by_state_30', { p_org_id: ctx.orgId }),
    ctx.sb.rpc('api_lead_score_stats', { p_org_id: ctx.orgId }),
  ])

  // As 4 RPCs são agregações puras (SELECT, sem parâmetro de negócio vindo do
  // chamador): não existe SQLSTATE de "entrada inválida"/limite de plano
  // legítimo pra nenhuma delas -- qualquer `error` aqui é infraestrutura
  // (timeout, conexão caiu). Vira 503 sempre, abortando ANTES de tocar
  // qualquer campo do resultado (nunca uma resposta parcial formatada com o
  // que as outras 3 trouxeram) -- em vez do 500 genérico que `mapRpcError`
  // devolveria por padrão pra um SQLSTATE desconhecido.
  for (const res of [campaignRes, dayRes, stateRes, scoreRes]) {
    if (res.error) {
      console.error('[api-v1] RPC de analytics falhou:', res.error.code, res.error.message)
      throw errors.upstream()
    }
  }

  const campaignData = campaignRes.data as CampaignStatsRow | null
  const scoreData = scoreRes.data as LeadScoreStatsRow | null
  const dayRows = (dayRes.data ?? []) as LeadsByDayRow[]
  const stateRows = (stateRes.data ?? []) as LeadsByStateRow[]
  const now = new Date()

  return ok({
    campaigns: {
      sent_total: Number(campaignData?.totalEnviados ?? 0),
      failed_total: Number(campaignData?.totalFailed ?? 0),
      concluded: Number(campaignData?.concluidas ?? 0),
    },
    leads_by_day: buildLeadsByDay(dayRows, now),
    leads_by_state: stateRows.map((row) => ({ state: row.state, count: Number(row.count) })),
    lead_score: {
      hot: Number(scoreData?.hot ?? 0),
      warm: Number(scoreData?.warm ?? 0),
      cold: Number(scoreData?.cold ?? 0),
      total: Number(scoreData?.total ?? 0),
      avg: Number(scoreData?.avg ?? 0),
    },
  })
}

export const analyticsRoutes: RouteDef[] = [
  defineRoute({
    method: 'GET',
    path: '/analytics/summary',
    scope: 'analytics:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Métricas agregadas de campanhas, leads por dia/estado e distribuição de score (mesma contagem de leads de GET /leads)',
    handler: fetchSummary,
  }),
]
