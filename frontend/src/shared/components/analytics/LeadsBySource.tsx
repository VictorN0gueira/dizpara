import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from 'recharts'

interface SourceRow {
  source: string
  count: number
  pct: number
}

interface LeadsBySourceProps {
  data: SourceRow[] | null
  loading: boolean
}

const SOURCE_LABELS: Record<string, string> = {
  google_maps: 'Google Maps',
  csv:         'Importado CSV',
  form:        'Formulário',
  manual:      'Manual',
  rdap:        'CNPJ/RDAP',
  api:         'API',
}

const COLORS = ['#008BFE', '#09C0E0', '#f59e0b', '#10b981', '#8b5cf6', '#6b7280']

export function LeadsBySource({ data, loading }: LeadsBySourceProps) {
  if (loading) {
    return (
      <div className="bg-card border rounded-2xl p-5">
        <div className="h-4 w-36 bg-muted rounded animate-pulse mb-1" />
        <div className="h-3 w-24 bg-muted rounded animate-pulse mb-4" />
        <div className="h-[180px] bg-muted rounded-xl animate-pulse" />
      </div>
    )
  }

  const rows = (data ?? []).map(r => ({
    ...r,
    label: SOURCE_LABELS[r.source] ?? r.source,
    count: Number(r.count),
    pct: Number(r.pct),
  }))

  const hasData = rows.some(r => r.count > 0)

  return (
    <div className="bg-card border rounded-2xl p-5">
      <h3 className="font-semibold text-sm">Leads por Origem</h3>
      <p className="text-xs text-muted-foreground mt-0.5 mb-4">Distribuição por canal de captura</p>

      {hasData ? (
        <ResponsiveContainer width="100%" height={180}>
          <BarChart
            data={rows}
            layout="vertical"
            margin={{ top: 0, right: 40, bottom: 0, left: 0 }}
          >
            <CartesianGrid
              strokeDasharray="3 3"
              stroke="hsl(var(--border))"
              horizontal={false}
            />
            <XAxis
              type="number"
              tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }}
              tickLine={false}
              axisLine={false}
              allowDecimals={false}
            />
            <YAxis
              type="category"
              dataKey="label"
              width={90}
              tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }}
              tickLine={false}
              axisLine={false}
            />
            <Tooltip
              contentStyle={{
                background: 'hsl(var(--card))',
                border: '1px solid hsl(var(--border))',
                borderRadius: 10,
                fontSize: 12,
                boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
              }}
              formatter={(value, _name, props) => [
                `${value} leads (${props.payload.pct}%)`,
                props.payload.label,
              ]}
              labelFormatter={() => ''}
            />
            <Bar dataKey="count" radius={[0, 4, 4, 0]} maxBarSize={28}
              label={{ position: 'right', fontSize: 11, fill: 'hsl(var(--muted-foreground))',
                formatter: (v: number) => v > 0 ? v : '' }}>
              {rows.map((_r, idx) => (
                <Cell key={idx} fill={COLORS[idx % COLORS.length]} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      ) : (
        <div className="h-[180px] flex items-center justify-center">
          <p className="text-xs text-muted-foreground">Nenhum lead no período</p>
        </div>
      )}
    </div>
  )
}
