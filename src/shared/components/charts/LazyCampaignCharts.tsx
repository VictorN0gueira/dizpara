/**
 * Gráficos de observabilidade de campanha, exportados de forma lazy-importável.
 * Importar via React.lazy() evita que recharts seja incluído no bundle inicial
 * de CampaignDetail.
 */
import {
  AreaChart, Area, BarChart, Bar, ComposedChart, Line, XAxis, YAxis, CartesianGrid,
  Tooltip, Legend, ResponsiveContainer, Cell,
} from 'recharts'
import type { ReplyCurvePoint } from '@/shared/lib/replyCurve'

interface BatchSentChartProps {
  data: { time: string; sent: number; failed: number }[]
}

export function BatchSentChart({ data }: BatchSentChartProps) {
  return (
    <ResponsiveContainer width="100%" height={180}>
      <AreaChart data={data} margin={{ top: 5, right: 5, bottom: 0, left: -25 }}>
        <defs>
          <linearGradient id="gradSent" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="#22c55e" stopOpacity={0.25} />
            <stop offset="95%" stopColor="#22c55e" stopOpacity={0} />
          </linearGradient>
          <linearGradient id="gradFailed" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="#ef4444" stopOpacity={0.25} />
            <stop offset="95%" stopColor="#ef4444" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
        <XAxis dataKey="time" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} />
        <YAxis tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} allowDecimals={false} />
        <Tooltip contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 10, fontSize: 12 }} />
        <Area type="monotone" dataKey="sent" stroke="#22c55e" strokeWidth={2} fill="url(#gradSent)" name="Enviados" />
        <Area type="monotone" dataKey="failed" stroke="#ef4444" strokeWidth={2} fill="url(#gradFailed)" name="Falhas" />
      </AreaChart>
    </ResponsiveContainer>
  )
}

interface EmailFunnelChartProps {
  data: { stage: string; count: number }[]
}

export function EmailFunnelChart({ data }: EmailFunnelChartProps) {
  return (
    <ResponsiveContainer width="100%" height={160}>
      <BarChart data={data} layout="vertical" margin={{ top: 5, right: 20, bottom: 0, left: 60 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" horizontal={false} />
        <XAxis type="number" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} allowDecimals={false} />
        <YAxis type="category" dataKey="stage" tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} width={55} />
        <Tooltip contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 10, fontSize: 12 }} />
        <Bar dataKey="count" radius={[0, 4, 4, 0]}>
          {data.map((entry, index) => (
            <Cell key={entry.stage} fill={`hsl(${210 - index * 20}, 70%, ${55 + index * 5}%)`} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
}

interface ErrorBreakdownChartProps {
  data: { label: string; count: number; color: string }[]
}

export function ErrorBreakdownChart({ data }: ErrorBreakdownChartProps) {
  return (
    <ResponsiveContainer width="100%" height={Math.max(120, data.length * 32)}>
      <BarChart data={data} layout="vertical" margin={{ top: 5, right: 20, bottom: 0, left: 90 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" horizontal={false} />
        <XAxis type="number" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} allowDecimals={false} />
        <YAxis type="category" dataKey="label" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} width={85} />
        <Tooltip contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 10, fontSize: 12 }} />
        <Bar dataKey="count" radius={[0, 4, 4, 0]}>
          {data.map((entry) => <Cell key={entry.label} fill={entry.color} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
}

interface ReplyCurveChartProps {
  data: ReplyCurvePoint[]
}

export function ReplyCurveChart({ data }: ReplyCurveChartProps) {
  const chartData = data.map(p => ({ ...p, label: `${p.hour}h` }))
  return (
    <ResponsiveContainer width="100%" height={160}>
      <AreaChart data={chartData} margin={{ top: 5, right: 5, bottom: 0, left: -25 }}>
        <defs>
          <linearGradient id="gradReplies" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="#06b6d4" stopOpacity={0.25} />
            <stop offset="95%" stopColor="#06b6d4" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
        <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} />
        <YAxis tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} allowDecimals={false} />
        <Tooltip contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 10, fontSize: 12 }} />
        <Area type="monotone" dataKey="replies" stroke="#06b6d4" strokeWidth={2} fill="url(#gradReplies)" name="Respostas" />
      </AreaChart>
    </ResponsiveContainer>
  )
}

interface FormFunnelChartProps {
  data: { stage: string; count: number }[]
}

export function FormFunnelChart({ data }: FormFunnelChartProps) {
  return (
    <ResponsiveContainer width="100%" height={Math.max(160, data.length * 32)}>
      <BarChart data={data} layout="vertical" margin={{ top: 5, right: 20, bottom: 0, left: 70 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" horizontal={false} />
        <XAxis type="number" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} allowDecimals={false} />
        <YAxis type="category" dataKey="stage" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} width={65} />
        <Tooltip contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 10, fontSize: 12 }} />
        <Bar dataKey="count" radius={[0, 4, 4, 0]}>
          {data.map((entry, index) => (
            <Cell key={entry.stage} fill={`hsl(${210 - index * 15}, 70%, ${55 + index * 4}%)`} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
}

export interface ScheduleTrendPoint {
  date: string // 'DD/MM'
  enviados: number
  falhas: number
  taxaEntrega: number
}

interface ScheduleTrendChartProps {
  data: ScheduleTrendPoint[]
}

export function ScheduleTrendChart({ data }: ScheduleTrendChartProps) {
  if (data.length < 2) {
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">
        O gráfico de tendência aparece a partir da 2ª ocorrência.
      </p>
    )
  }
  return (
    <ResponsiveContainer width="100%" height={280}>
      <ComposedChart data={data}>
        <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
        <XAxis dataKey="date" fontSize={12} />
        <YAxis yAxisId="left" fontSize={12} />
        <YAxis yAxisId="right" orientation="right" fontSize={12} unit="%" />
        <Tooltip contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 10, fontSize: 12 }} />
        <Legend />
        <Bar yAxisId="left" dataKey="enviados" fill="#22c55e" stackId="a" />
        <Bar yAxisId="left" dataKey="falhas" fill="#ef4444" stackId="a" />
        <Line yAxisId="right" type="monotone" dataKey="taxaEntrega" stroke="#06b6d4" strokeWidth={2} dot />
      </ComposedChart>
    </ResponsiveContainer>
  )
}
