/**
 * Componentes recharts exportados de forma lazy-importável.
 * Importar este arquivo via React.lazy() evita que recharts (~300KB)
 * seja incluído no bundle inicial do Dashboard.
 */
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  BarChart,
  Bar,
  Cell,
} from 'recharts'

interface LeadsAreaChartProps {
  data: { date: string; leads: number }[]
  maxLeads: number
}

export function LeadsAreaChart({ data, maxLeads }: LeadsAreaChartProps) {
  return (
    <ResponsiveContainer width="100%" height={200}>
      <AreaChart data={data} margin={{ top: 5, right: 5, bottom: 0, left: -25 }}>
        <defs>
          <linearGradient id="gradLeads" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="#09C0E0" stopOpacity={0.25} />
            <stop offset="95%" stopColor="#09C0E0" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
        <XAxis
          dataKey="date"
          tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }}
          tickLine={false}
          axisLine={false}
          interval="preserveStartEnd"
        />
        <YAxis
          tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }}
          tickLine={false}
          axisLine={false}
          allowDecimals={false}
          domain={[0, maxLeads + 1]}
        />
        <Tooltip
          contentStyle={{
            background: 'hsl(var(--card))',
            border: '1px solid hsl(var(--border))',
            borderRadius: 10,
            fontSize: 12,
            boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
          }}
          labelStyle={{ fontWeight: 600, marginBottom: 2 }}
          formatter={(v) => [`${v} leads`, 'Capturados']}
        />
        <Area
          type="monotone"
          dataKey="leads"
          stroke="#09C0E0"
          strokeWidth={2}
          fill="url(#gradLeads)"
          dot={false}
          activeDot={{ r: 5, fill: '#09C0E0', strokeWidth: 2, stroke: 'white' }}
        />
      </AreaChart>
    </ResponsiveContainer>
  )
}

interface LeadsBarChartProps {
  data: { state: string; count: number }[]
}

export function LeadsBarChart({ data }: LeadsBarChartProps) {
  return (
    <ResponsiveContainer width="100%" height={200}>
      <BarChart data={data} margin={{ top: 5, right: 5, bottom: 0, left: -25 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
        <XAxis
          dataKey="state"
          tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }}
          tickLine={false}
          axisLine={false}
        />
        <YAxis
          tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }}
          tickLine={false}
          axisLine={false}
          allowDecimals={false}
        />
        <Tooltip
          contentStyle={{
            background: 'hsl(var(--card))',
            border: '1px solid hsl(var(--border))',
            borderRadius: 10,
            fontSize: 12,
            boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
          }}
          formatter={(v) => [`${v} leads`, 'Total']}
        />
        <Bar dataKey="count" radius={[4, 4, 0, 0]}>
          {data.map((_entry, index) => (
            <Cell
              key={index}
              fill={index === 0 ? '#008BFE' : index === 1 ? '#09C0E0' : `hsl(${210 + index * 15}, 70%, ${55 + index * 3}%)`}
            />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
}

interface MrrPoint { month_start: string; mrr_cents: number }

export function MrrLineChart({ data }: { data: MrrPoint[] }) {
  const chartData = data.map((d) => ({
    // T00:00:00 (sem 'Z') força o parsing como hora LOCAL, não UTC — sem
    // isso, 'YYYY-MM-DD' sozinho vira meia-noite UTC, que no Brasil (UTC-3)
    // cai às 21h do dia anterior em hora local, fazendo o mês exibido
    // "voltar" um mês inteiro em todo ponto da série (achado real na
    // revisão de qualidade da Tarefa 12, 2026-09-16).
    label: new Date(`${d.month_start}T00:00:00`).toLocaleDateString('pt-BR', { month: 'short', year: '2-digit' }),
    mrr: d.mrr_cents / 100,
  }))
  const maxMrr = Math.max(1, ...chartData.map((d) => d.mrr))

  return (
    <ResponsiveContainer width="100%" height={260}>
      <AreaChart data={chartData} margin={{ top: 5, right: 5, bottom: 0, left: 10 }}>
        <defs>
          <linearGradient id="gradMrr" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="#BCE34F" stopOpacity={0.3} />
            <stop offset="95%" stopColor="#BCE34F" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
        <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} />
        <YAxis
          tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }}
          tickLine={false}
          axisLine={false}
          domain={[0, maxMrr * 1.15]}
          tickFormatter={(v) => `R$${Math.round(v)}`}
        />
        <Tooltip
          contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 10, fontSize: 12 }}
          labelStyle={{ fontWeight: 600, marginBottom: 2 }}
          formatter={(v: number) => [v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }), 'MRR']}
        />
        <Area type="monotone" dataKey="mrr" stroke="#a8cc44" strokeWidth={2} fill="url(#gradMrr)" />
      </AreaChart>
    </ResponsiveContainer>
  )
}
