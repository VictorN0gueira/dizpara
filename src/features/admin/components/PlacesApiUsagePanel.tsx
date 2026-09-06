import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { CircleNotch, Warning, MagnifyingGlass } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { formatBRL } from '@/shared/lib/currency'

// Contrato exato de admin_places_api_usage() (migration 433) — snake_case
// ponta a ponta, sem renomear campos aqui.
interface OrgUsageRow {
  org_id: string
  org_name: string
  searches: number
  real_calls: number
  cache_hits: number
  cost_usd: number
  saved_usd: number
}
interface DailyTrendRow {
  date: string
  real_calls: number
  cache_hits: number
}
interface PlacesApiUsage {
  total_searches: number
  real_calls: number
  cache_hits_exact: number
  cache_hits_trigram: number
  cache_hits_embedding: number
  total_cost_usd: number
  total_saved_usd: number
  per_org: OrgUsageRow[] | null
  daily_trend: DailyTrendRow[] | null
}

const REFETCH_INTERVAL_MS = 30_000

// 'YYYY-MM-DD' vindo da RPC — evita `new Date(iso)` puro, que interpreta como
// UTC meia-noite e pode exibir o dia anterior em fusos negativos (Brasil).
function formatShortDate(isoDate: string): string {
  return new Date(`${isoDate}T00:00:00`).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
}

// Skill dataviz consultada antes de estilizar o gráfico: duas séries
// categóricas empilhadas (chamadas reais x cache) precisam de par validado
// pelo validate_palette.js, não das cores amber/green "de olho" do rascunho
// original. blue-600/green-600 (claro) e blue-500/green-600 (escuro) passam
// os 5 checks (lightness band, chroma, CVD ΔE, piso de visão normal,
// contraste) nos dois modos — amber-500/green-600 falhava o lightness band
// no escuro (L=0.769, fora da faixa 0.48–0.67) e ficava no piso WARN de CVD.
// Também: legenda obrigatória p/ 2+ séries (antes não tinha nenhuma), barras
// limitadas a ~16px (spec "≤24px, nunca preencher o slot") e rótulos de data
// nas pontas pra dar contexto temporal sem poluir com um valor por barra.
function DailyTrendChart({ trend }: { trend: DailyTrendRow[] }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)
  const maxDailyCalls = Math.max(1, ...trend.map(d => d.real_calls + d.cache_hits))
  const firstDate = trend[0]?.date
  const lastDate = trend[trend.length - 1]?.date
  const hovered = hoveredIdx !== null ? trend[hoveredIdx] : null

  return (
    <div className="bg-card border rounded-2xl p-3">
      <div className="flex items-center justify-between mb-2">
        <p className="text-xs text-muted-foreground">Tendência diária (últimos 30 dias)</p>
        <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
          <span className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-sm bg-blue-600 dark:bg-blue-500 flex-shrink-0" />
            Chamadas reais
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-sm bg-green-600 flex-shrink-0" />
            Cache
          </span>
        </div>
      </div>
      <div className="relative">
        {hovered && (
          <div
            className="absolute -top-1 -translate-x-1/2 -translate-y-full z-10 pointer-events-none whitespace-nowrap rounded-lg border border-border bg-popover px-2.5 py-1.5 text-[11px] shadow-lg"
            style={{ left: `${((hoveredIdx! + 0.5) / trend.length) * 100}%` }}
          >
            <p className="font-medium text-muted-foreground">{formatShortDate(hovered.date)}</p>
            <p className="font-bold text-foreground">
              <span className="text-blue-600 dark:text-blue-500">{hovered.real_calls} reais</span>
              {' · '}
              <span className="text-green-600">{hovered.cache_hits} cache</span>
            </p>
          </div>
        )}
        <div className="flex items-end gap-1 h-24">
          {trend.map((d, i) => (
            <div
              key={d.date}
              className="flex-1 max-w-[16px] mx-auto h-full flex flex-col justify-end gap-0.5 cursor-default"
              onMouseEnter={() => setHoveredIdx(i)}
              onMouseLeave={() => setHoveredIdx(null)}
            >
              <div
                className={`bg-blue-600 dark:bg-blue-500 rounded-t-sm transition-opacity ${hoveredIdx !== null && hoveredIdx !== i ? 'opacity-40' : ''}`}
                style={{ height: `${(d.real_calls / maxDailyCalls) * 100}%` }}
              />
              <div
                className={`bg-green-600 rounded-t-sm transition-opacity ${hoveredIdx !== null && hoveredIdx !== i ? 'opacity-40' : ''}`}
                style={{ height: `${(d.cache_hits / maxDailyCalls) * 100}%` }}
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

export function PlacesApiUsagePanel() {
  const queryClient = useQueryClient()

  const { data, isLoading, isError } = useQuery<PlacesApiUsage>({
    queryKey: ['admin-places-api-usage'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_places_api_usage' as never, { p_days: 30 } as never)
      if (error) throw error
      const row = Array.isArray(data) ? data[0] : data
      return row as PlacesApiUsage
    },
    refetchInterval: REFETCH_INTERVAL_MS,
  })

  // Ao vivo: qualquer busca nova (hit ou miss) grava em places_api_usage_log —
  // invalida a query pra refletir sem esperar o próximo poll de 30s.
  useEffect(() => {
    const channel = supabase
      .channel('admin-places-api-usage')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'places_api_usage_log' }, () => {
        queryClient.invalidateQueries({ queryKey: ['admin-places-api-usage'] })
      })
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [queryClient])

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
        Não foi possível carregar o uso da Places API.
      </div>
    )
  }

  const cacheHitsTotal = data.cache_hits_exact + data.cache_hits_trigram + data.cache_hits_embedding

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Chamadas reais (30d)</p>
          <p className="text-xl font-bold tabular-nums">{data.real_calls}</p>
        </div>
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Economizadas por cache</p>
          <p className="text-xl font-bold tabular-nums text-green-600">{cacheHitsTotal}</p>
        </div>
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Custo estimado</p>
          <p className="text-xl font-bold tabular-nums">{formatBRL(data.total_cost_usd)}</p>
        </div>
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Economia estimada</p>
          <p className="text-xl font-bold tabular-nums text-green-600">{formatBRL(data.total_saved_usd)}</p>
        </div>
      </div>

      <div className="flex items-center gap-4 text-xs text-muted-foreground">
        <span className="flex items-center gap-1"><MagnifyingGlass size={12} /> Exato: {data.cache_hits_exact}</span>
        <span>Trigram: {data.cache_hits_trigram}</span>
        <span>Semântico: {data.cache_hits_embedding}</span>
      </div>

      {data.daily_trend && data.daily_trend.length > 0 && (
        <DailyTrendChart trend={data.daily_trend} />
      )}

      {data.per_org && data.per_org.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-muted-foreground border-b">
                <th className="py-1.5 pr-2">Organização</th>
                <th className="py-1.5 pr-2 text-right">Buscas</th>
                <th className="py-1.5 pr-2 text-right">Reais</th>
                <th className="py-1.5 pr-2 text-right">Cache</th>
                <th className="py-1.5 text-right">Economia</th>
              </tr>
            </thead>
            <tbody>
              {data.per_org.map(o => (
                <tr key={o.org_id} className="border-b border-border/50">
                  <td className="py-1.5 pr-2 truncate max-w-[160px]">{o.org_name}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums">{o.searches}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums">{o.real_calls}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums text-green-600">{o.cache_hits}</td>
                  <td className="py-1.5 text-right tabular-nums text-green-600">{formatBRL(o.saved_usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
