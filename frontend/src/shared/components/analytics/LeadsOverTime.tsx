import { useMemo } from 'react'
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid,
  Tooltip, ResponsiveContainer, type TooltipProps,
} from 'recharts'
import type { NameType, ValueType } from 'recharts/types/component/DefaultTooltipContent'
import { TrendUp } from '@phosphor-icons/react'

interface ChartPoint { day: string; count: number }

interface LeadsOverTimeProps {
  data: ChartPoint[] | null
  loading: boolean
  startDate: string   // "yyyy-MM-dd"
  endDate: string     // "yyyy-MM-dd"
}

// Incrementa um dia em string "yyyy-MM-dd" sem problemas de timezone
function nextDay(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  const next = new Date(y, m - 1, d + 1)
  return [
    next.getFullYear(),
    String(next.getMonth() + 1).padStart(2, '0'),
    String(next.getDate()).padStart(2, '0'),
  ].join('-')
}

function formatDay(day: string): string {
  const parts = day.split('-')
  return `${parts[2]}/${parts[1]}`
}

// Preenche dias faltantes (sem leads) com count=0
function fillDays(sparse: ChartPoint[], start: string, end: string): ChartPoint[] {
  const map = new Map(sparse.map(d => [d.day, d.count]))
  const result: ChartPoint[] = []
  let cur = start
  while (cur <= end) {
    result.push({ day: cur, count: map.get(cur) ?? 0 })
    cur = nextDay(cur)
  }
  return result
}

function CustomTooltip({ active, payload, label }: TooltipProps<ValueType, NameType>) {
  if (!active || !payload?.length || !label) return null
  const count = (payload[0]?.value as number | undefined) ?? 0
  return (
    <div className="bg-popover border border-border rounded-lg px-3 py-2 shadow-lg text-xs">
      <p className="text-muted-foreground mb-0.5 font-medium">{formatDay(label)}</p>
      <p className="font-bold text-foreground">
        {count.toLocaleString('pt-BR')} {count === 1 ? 'lead' : 'leads'}
      </p>
    </div>
  )
}

function SkeletonChart() {
  return (
    <div className="bg-card border rounded-xl p-5 animate-pulse">
      <div className="flex items-start justify-between mb-4">
        <div>
          <div className="h-3.5 w-36 bg-muted rounded mb-2" />
          <div className="h-3 w-24 bg-muted rounded" />
        </div>
        <div className="h-6 w-20 bg-muted rounded-lg" />
      </div>
      <div className="h-36 bg-muted/30 rounded-lg" />
    </div>
  )
}

export function LeadsOverTime({ data, loading, startDate, endDate }: LeadsOverTimeProps) {
  const chartData = useMemo(
    () => (data && startDate && endDate ? fillDays(data, startDate, endDate) : []),
    [data, startDate, endDate],
  )

  const total     = useMemo(() => chartData.reduce((s, d) => s + d.count, 0), [chartData])
  const maxCount  = useMemo(() => Math.max(...chartData.map(d => d.count), 1), [chartData])

  // Tendência: 2ª metade vs 1ª metade do período
  const midpoint   = Math.floor(chartData.length / 2)
  const firstHalf  = chartData.slice(0, midpoint).reduce((s, d) => s + d.count, 0)
  const secondHalf = chartData.slice(midpoint).reduce((s, d) => s + d.count, 0)
  const trend: 'up' | 'down' | 'flat' | null =
    total === 0 ? null :
    firstHalf === 0 && secondHalf > 0 ? 'up' :
    secondHalf > firstHalf  ? 'up' :
    secondHalf < firstHalf  ? 'down' : 'flat'

  const tickInterval = chartData.length <= 7 ? 0 : chartData.length <= 31 ? 4 : 14

  if (loading) return <SkeletonChart />

  return (
    <div className="bg-card border rounded-xl p-5">
      <div className="flex items-start justify-between mb-4">
        <div>
          <h3 className="text-sm font-semibold text-foreground">Evolução de Leads</h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            {total.toLocaleString('pt-BR')} leads capturados no período
          </p>
        </div>
        {trend && (
          <span className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold ${
            trend === 'up'
              ? 'bg-green-100 dark:bg-green-950/40 text-green-700 dark:text-green-400'
              : trend === 'down'
                ? 'bg-red-100 dark:bg-red-950/40 text-red-600 dark:text-red-400'
                : 'bg-muted text-muted-foreground'
          }`}>
            <TrendUp
              size={10}
              weight="bold"
              className={trend === 'down' ? 'rotate-180' : ''}
            />
            {trend === 'up' ? 'Em alta' : trend === 'down' ? 'Em queda' : 'Estável'}
          </span>
        )}
      </div>

      <ResponsiveContainer width="100%" height={152}>
        <AreaChart data={chartData} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id="leadsAreaGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%"  stopColor="#008BFE" stopOpacity={0.22} />
              <stop offset="95%" stopColor="#008BFE" stopOpacity={0}    />
            </linearGradient>
          </defs>

          <CartesianGrid
            strokeDasharray="3 3"
            vertical={false}
            stroke="currentColor"
            strokeOpacity={0.07}
          />

          <XAxis
            dataKey="day"
            axisLine={false}
            tickLine={false}
            tick={{ fontSize: 10, fill: 'currentColor', opacity: 0.45 }}
            tickFormatter={formatDay}
            interval={tickInterval}
          />

          <YAxis
            allowDecimals={false}
            axisLine={false}
            tickLine={false}
            tick={{ fontSize: 10, fill: 'currentColor', opacity: 0.45 }}
            width={maxCount >= 1000 ? 38 : 26}
            domain={[0, 'auto']}
          />

          <Tooltip
            content={CustomTooltip}
            cursor={{ stroke: '#008BFE', strokeWidth: 1, strokeOpacity: 0.25 }}
          />

          <Area
            type="monotone"
            dataKey="count"
            stroke="#008BFE"
            strokeWidth={2}
            fill="url(#leadsAreaGradient)"
            dot={false}
            activeDot={{ r: 4, fill: '#008BFE', stroke: 'white', strokeWidth: 1.5 }}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}
