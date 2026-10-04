// Painel de custo consolidado do canal oficial (Meta) em /admin/sistema --
// Bloco F, Task 5. Copia quase 1:1 o padrão já maduro de AiUsagePanel.tsx
// (grid de KPIs + gráfico de barras diário + tabelas de breakdown), mas
// SEM RPC nova (decisão do cabeçalho do plano do Bloco F): agrega client-side
// em cima de uma leitura direta de whatsapp_official_usage_log, que já libera
// SELECT pro platform admin via RLS `org_id = my_org_id() OR is_platform_admin()`
// (migration 516) -- volume esperado é baixíssimo (canal pré-lançamento,
// comentário da migration 522: "zero cliente pagando de verdade ainda"), então
// não há necessidade de agregação no banco (YAGNI).
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { CircleNotch, Warning } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { formatBRL } from '@/shared/lib/currency'
import type { WhatsAppUsageCategory } from '@/shared/types/database'

const REFETCH_INTERVAL_MS = 30_000
const WINDOW_DAYS = 30
// Abaixo desse número de linhas no período, os agregados (por org/categoria/
// dia) não têm volume suficiente pra dizer nada de confiável -- mostra um
// aviso em vez de deixar o superadmin achar que são números maduros.
const LOW_VOLUME_THRESHOLD = 20
// Top N orgs na tabela de breakdown -- evita rolagem infinita se o canal
// crescer bastante sem precisar de paginação (fora de escopo aqui).
const TOP_ORGS_LIMIT = 10

const CATEGORY_ORDER: WhatsAppUsageCategory[] = ['MARKETING', 'UTILITY', 'AUTHENTICATION', 'SERVICE']
const CATEGORY_LABELS: Record<WhatsAppUsageCategory, string> = {
  MARKETING: 'Marketing',
  UTILITY: 'Utilidade',
  AUTHENTICATION: 'Autenticação',
  SERVICE: 'Atendimento (gratuita)',
}

interface UsageLogRow {
  id: string
  org_id: string | null
  category: WhatsAppUsageCategory
  cost_usd: number
  created_at: string
}

interface PerOrgRow {
  org_id: string
  org_name: string
  events: number
  cost_usd: number
}

interface PerCategoryRow {
  category: WhatsAppUsageCategory
  events: number
  cost_usd: number
}

interface DailyTrendRow {
  date: string
  cost_usd: number
}

interface WhatsAppOfficialCost {
  total_cost_usd: number
  total_events: number
  per_org: PerOrgRow[]
  per_category: PerCategoryRow[]
  daily_trend: DailyTrendRow[]
}

function formatUsdSmall(usd: number): string {
  return usd.toLocaleString('pt-BR', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6 })
}

// Constrói os N dias corridos (incluindo hoje) como esqueleto zerado, pra
// que o gráfico mostre dias sem custo em vez de "pular" datas -- mesmo
// comportamento visual da RPC admin_ai_usage() usada por AiUsagePanel.
function buildEmptyDailySkeleton(days: number): Map<string, number> {
  const skeleton = new Map<string, number>()
  const today = new Date()
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today)
    d.setDate(d.getDate() - i)
    const isoDate = d.toISOString().slice(0, 10)
    skeleton.set(isoDate, 0)
  }
  return skeleton
}

// Mesmo componente visual de DailyCostChart em AiUsagePanel.tsx, duplicado
// aqui (não exportado de lá) -- ambos são pequenos e autocontidos, e o plano
// do Bloco F autoriza explicitamente copiar em vez de acoplar os dois
// arquivos só por um gráfico de barras.
function DailyCostChart({ trend }: { trend: DailyTrendRow[] }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)
  const maxDailyCost = Math.max(0.0001, ...trend.map(d => d.cost_usd))
  const firstDate = trend[0]?.date
  const lastDate = trend[trend.length - 1]?.date
  const formatShortDate = (isoDate: string) =>
    new Date(`${isoDate}T00:00:00`).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
  const hovered = hoveredIdx !== null ? trend[hoveredIdx] : null

  return (
    <div className="bg-card border rounded-2xl p-3">
      <p className="text-xs text-muted-foreground mb-2">Custo diário (últimos {WINDOW_DAYS} dias)</p>
      <div className="relative">
        {hovered && (
          <div
            className="absolute -top-1 -translate-x-1/2 -translate-y-full z-10 pointer-events-none whitespace-nowrap rounded-lg border border-border bg-popover px-2.5 py-1.5 text-[11px] shadow-lg"
            style={{ left: `${((hoveredIdx! + 0.5) / trend.length) * 100}%` }}
          >
            <p className="font-medium text-muted-foreground">{formatShortDate(hovered.date)}</p>
            <p className="font-bold text-foreground">{formatUsdSmall(hovered.cost_usd)}</p>
          </div>
        )}
        <div className="flex items-end gap-1 h-24">
          {trend.map((d, i) => (
            <div
              key={d.date}
              className="flex-1 max-w-[16px] mx-auto h-full flex flex-col justify-end cursor-default"
              onMouseEnter={() => setHoveredIdx(i)}
              onMouseLeave={() => setHoveredIdx(null)}
            >
              <div
                className={`bg-teal-600 dark:bg-teal-500 rounded-t-sm transition-opacity ${hoveredIdx !== null && hoveredIdx !== i ? 'opacity-40' : ''}`}
                style={{ height: `${(d.cost_usd / maxDailyCost) * 100}%` }}
              />
            </div>
          ))}
        </div>
      </div>
      {firstDate && lastDate && (
        <div className="flex items-center justify-between text-[11px] text-muted-foreground/70 mt-1">
          <span>{formatShortDate(firstDate)}</span>
          <span>{formatShortDate(lastDate)}</span>
        </div>
      )}
    </div>
  )
}

export function WhatsAppOfficialCostPanel() {
  const { data, isLoading, isError } = useQuery<WhatsAppOfficialCost>({
    queryKey: ['admin-whatsapp-official-cost'],
    queryFn: async () => {
      const sinceIso = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString()
      // Sem RPC dedicada (decisão do plano) -- lê as linhas cruas e agrega
      // tudo em JS abaixo. Limite de segurança bem acima do volume real
      // esperado (canal pré-lançamento) só pra não puxar um dataset sem fim
      // se o produto crescer muito antes deste painel ganhar uma RPC própria.
      const { data: rows, error } = await supabase
        .from('whatsapp_official_usage_log')
        .select('id, org_id, category, cost_usd, created_at')
        .gte('created_at', sinceIso)
        .order('created_at', { ascending: true })
        .limit(20_000)
      if (error) throw error
      const logRows = (rows ?? []) as UsageLogRow[]

      const totalCostUsd = logRows.reduce((sum, r) => sum + r.cost_usd, 0)

      // Por org: soma custo/eventos, resolve nome depois via tabela organizations
      // (mesmo padrão de TransactionalSendLogModal.tsx -- não há join direto
      // disponível numa leitura simples via supabase-js).
      const perOrgMap = new Map<string, { events: number; cost_usd: number }>()
      for (const r of logRows) {
        if (!r.org_id) continue
        const acc = perOrgMap.get(r.org_id) ?? { events: 0, cost_usd: 0 }
        acc.events += 1
        acc.cost_usd += r.cost_usd
        perOrgMap.set(r.org_id, acc)
      }
      const orgIds = [...perOrgMap.keys()]
      let orgNameById = new Map<string, string>()
      if (orgIds.length > 0) {
        const { data: orgs, error: orgsError } = await supabase
          .from('organizations')
          .select('id, name')
          .in('id', orgIds)
        if (orgsError) throw orgsError
        orgNameById = new Map((orgs ?? []).map(o => [o.id, o.name]))
      }
      const perOrg: PerOrgRow[] = [...perOrgMap.entries()]
        .map(([org_id, acc]) => ({ org_id, org_name: orgNameById.get(org_id) ?? org_id, ...acc }))
        .sort((a, b) => b.cost_usd - a.cost_usd)
        .slice(0, TOP_ORGS_LIMIT)

      // Por categoria: ordem fixa (MARKETING/UTILITY/AUTHENTICATION/SERVICE)
      // pra não pular de posição conforme o volume de cada uma varia.
      const perCategoryMap = new Map<WhatsAppUsageCategory, { events: number; cost_usd: number }>()
      for (const r of logRows) {
        const acc = perCategoryMap.get(r.category) ?? { events: 0, cost_usd: 0 }
        acc.events += 1
        acc.cost_usd += r.cost_usd
        perCategoryMap.set(r.category, acc)
      }
      const perCategory: PerCategoryRow[] = CATEGORY_ORDER
        .filter(cat => perCategoryMap.has(cat))
        .map(category => ({ category, ...perCategoryMap.get(category)! }))

      // Trend diário: esqueleto zerado dos últimos WINDOW_DAYS dias, preenchido
      // com o custo real de cada dia que teve evento.
      const dailySkeleton = buildEmptyDailySkeleton(WINDOW_DAYS)
      for (const r of logRows) {
        const isoDate = r.created_at.slice(0, 10)
        if (dailySkeleton.has(isoDate)) {
          dailySkeleton.set(isoDate, (dailySkeleton.get(isoDate) ?? 0) + r.cost_usd)
        }
      }
      const dailyTrend: DailyTrendRow[] = [...dailySkeleton.entries()].map(([date, cost_usd]) => ({ date, cost_usd }))

      return {
        total_cost_usd: totalCostUsd,
        total_events: logRows.length,
        per_org: perOrg,
        per_category: perCategory,
        daily_trend: dailyTrend,
      }
    },
    refetchInterval: REFETCH_INTERVAL_MS,
  })

  if (isLoading) {
    return (
      <div className="py-10 flex justify-center">
        <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
      </div>
    )
  }

  if (isError || !data) {
    return (
      <div className="py-8 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
        <Warning size={20} className="text-amber-500" />
        Não foi possível carregar o custo do WhatsApp oficial.
      </div>
    )
  }

  const isLowVolume = data.total_events < LOW_VOLUME_THRESHOLD

  return (
    <div className="space-y-4">
      {isLowVolume && (
        <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 rounded-2xl p-3">
          <p className="text-xs text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
            <Warning size={12} /> Canal pré-lançamento — poucos eventos registrados
          </p>
          <p className="text-[11px] text-amber-700/80 dark:text-amber-400/80">
            Só {data.total_events} evento(s) faturável(is) nos últimos {WINDOW_DAYS} dias, nenhum cliente pagando de
            verdade ainda. Os números abaixo não são representativos de custo em escala — não usar pra projeção.
          </p>
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Custo estimado ({WINDOW_DAYS}d)</p>
          <p className="text-xl font-bold tabular-nums">{formatBRL(data.total_cost_usd)}</p>
          <p className="text-[11px] text-muted-foreground">{formatUsdSmall(data.total_cost_usd)}</p>
        </div>
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Eventos faturáveis ({WINDOW_DAYS}d)</p>
          <p className="text-xl font-bold tabular-nums">{data.total_events}</p>
        </div>
      </div>

      <p className="text-[11px] text-muted-foreground -mt-1">
        Estimativa com câmbio aproximado (ver <code>USD_TO_BRL</code>), não cotação em tempo real.
      </p>

      {data.daily_trend.length > 0 && <DailyCostChart trend={data.daily_trend} />}

      {data.per_category.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-muted-foreground border-b">
                <th className="py-1.5 pr-2">Categoria</th>
                <th className="py-1.5 pr-2 text-right">Eventos</th>
                <th className="py-1.5 text-right">Custo</th>
              </tr>
            </thead>
            <tbody>
              {data.per_category.map(c => (
                <tr key={c.category} className="border-b border-border/50">
                  <td className="py-1.5 pr-2">{CATEGORY_LABELS[c.category]}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums">{c.events}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatBRL(c.cost_usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data.per_org.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-muted-foreground border-b">
                <th className="py-1.5 pr-2">Organização</th>
                <th className="py-1.5 pr-2 text-right">Eventos</th>
                <th className="py-1.5 text-right">Custo</th>
              </tr>
            </thead>
            <tbody>
              {data.per_org.map(o => (
                <tr key={o.org_id} className="border-b border-border/50">
                  <td className="py-1.5 pr-2 truncate max-w-[160px]">{o.org_name}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums">{o.events}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatBRL(o.cost_usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data.total_events === 0 && (
        <p className="text-xs text-muted-foreground text-center py-2">
          Nenhum evento de custo registrado nos últimos {WINDOW_DAYS} dias.
        </p>
      )}
    </div>
  )
}
