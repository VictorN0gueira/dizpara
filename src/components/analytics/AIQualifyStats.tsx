import { PieChart, Pie, Cell, Tooltip, ResponsiveContainer } from 'recharts'

interface AIData {
  hot: number
  warm: number
  cold: number
  total: number
  avg: number
}

interface AIQualifyStatsProps {
  data: AIData | null
  loading: boolean
}

const SLICES = [
  { key: 'hot',  label: 'Quentes (≥71)', color: '#10b981' },
  { key: 'warm', label: 'Mornos (41–70)', color: '#f59e0b' },
  { key: 'cold', label: 'Frios (<41)',    color: '#94a3b8' },
]

export function AIQualifyStats({ data, loading }: AIQualifyStatsProps) {
  if (loading) {
    return (
      <div className="bg-card border rounded-2xl p-5">
        <div className="h-4 w-36 bg-muted rounded animate-pulse mb-1" />
        <div className="h-3 w-48 bg-muted rounded animate-pulse mb-4" />
        <div className="flex items-center gap-6">
          <div className="w-[140px] h-[140px] rounded-full bg-muted animate-pulse flex-shrink-0" />
          <div className="flex-1 space-y-3">
            {[0, 1, 2].map(i => <div key={i} className="h-4 bg-muted rounded animate-pulse" />)}
          </div>
        </div>
      </div>
    )
  }

  const hot  = Number(data?.hot  ?? 0)
  const warm = Number(data?.warm ?? 0)
  const cold = Number(data?.cold ?? 0)
  const total = Number(data?.total ?? 0)
  const avg   = Number(data?.avg  ?? 0)

  const hasData = total > 0

  const chartData = SLICES.map(s => ({
    ...s,
    value: s.key === 'hot' ? hot : s.key === 'warm' ? warm : cold,
  })).filter(s => s.value > 0)

  const pct = (n: number) => total > 0 ? Math.round((n / total) * 100) : 0

  return (
    <div className="bg-card border rounded-2xl p-5">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h3 className="font-semibold text-sm">IA Qualify — Distribuição de Score</h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            {total > 0
              ? `${total.toLocaleString('pt-BR')} leads qualificados · score médio ${avg}`
              : 'Nenhum lead qualificado no período'}
          </p>
        </div>
      </div>

      {hasData ? (
        <div className="flex items-center gap-6 flex-wrap">
          <div className="flex-shrink-0">
            <ResponsiveContainer width={140} height={140}>
              <PieChart>
                <Pie
                  data={chartData}
                  cx="50%"
                  cy="50%"
                  innerRadius={40}
                  outerRadius={65}
                  dataKey="value"
                  strokeWidth={2}
                  stroke="hsl(var(--card))"
                >
                  {chartData.map((entry, idx) => (
                    <Cell key={idx} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip
                  contentStyle={{
                    background: 'hsl(var(--card))',
                    border: '1px solid hsl(var(--border))',
                    borderRadius: 10,
                    fontSize: 12,
                    boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
                  }}
                  formatter={(v: number, _n, props) => [
                    `${v.toLocaleString('pt-BR')} leads (${pct(v)}%)`,
                    props.payload.label,
                  ]}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>

          <div className="flex-1 min-w-0 space-y-2.5">
            {SLICES.map(({ key, label, color }) => {
              const count = key === 'hot' ? hot : key === 'warm' ? warm : cold
              return (
                <div key={key} className="flex items-center gap-2.5">
                  <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: color }} />
                  <span className="text-xs text-muted-foreground flex-1">{label}</span>
                  <span className="text-sm font-bold tabular-nums">{count.toLocaleString('pt-BR')}</span>
                  <span className="text-xs text-muted-foreground tabular-nums w-9 text-right">
                    {pct(count)}%
                  </span>
                </div>
              )
            })}

            <div className="pt-2 border-t mt-1">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">Score médio</span>
                <span className="text-sm font-bold tabular-nums">{avg}/100</span>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="py-6 text-center">
          <p className="text-xs text-muted-foreground">
            Nenhum lead qualificado pela IA neste período
          </p>
        </div>
      )}
    </div>
  )
}
