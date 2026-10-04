import { Users, MegaphoneSimple, Brain, TrendUp } from '@phosphor-icons/react'

interface KPIData {
  leads_count:             number
  conversion_rate:         number
  best_campaign_name:      string | null
  best_campaign_delivery:  number | null
  ai_quals_used:           number
  // Período anterior (opcional — presentes após migration 180)
  prev_leads_count?:       number
  prev_conversion_rate?:   number
  prev_ai_quals_used?:     number
}

interface KPICardsProps {
  data: KPIData | null
  loading: boolean
}

function calcDelta(current: number, prev: number | undefined): { pct: number } | null {
  if (prev == null || prev === 0) return null
  return { pct: Math.round(((current - prev) / prev) * 100) }
}

function DeltaBadge({ delta }: { delta: { pct: number } | null }) {
  if (!delta) return null
  const { pct } = delta
  const isUp   = pct > 0
  const isDown = pct < 0
  return (
    <span className={`shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
      isUp
        ? 'text-green-700 dark:text-green-400 bg-green-100 dark:bg-green-950/50'
        : isDown
          ? 'text-red-600 dark:text-red-400 bg-red-100 dark:bg-red-950/50'
          : 'text-zinc-500 dark:text-zinc-400 bg-zinc-100 dark:bg-zinc-800'
    }`}>
      {isUp ? '▲' : isDown ? '▼' : '→'}
      {isUp ? '+' : ''}{pct}%
    </span>
  )
}

function SkeletonCard() {
  return (
    <div className="bg-card border rounded-xl p-5 animate-pulse">
      <div className="flex items-center justify-between mb-3">
        <div className="h-3 w-24 bg-muted rounded" />
        <div className="w-8 h-8 rounded-lg bg-muted" />
      </div>
      <div className="h-8 w-16 bg-muted rounded mb-2" />
      <div className="h-3 w-28 bg-muted rounded" />
    </div>
  )
}

export function KPICards({ data, loading }: KPICardsProps) {
  if (loading) {
    return (
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[0, 1, 2, 3].map(i => <SkeletonCard key={i} />)}
      </div>
    )
  }

  const cards = [
    {
      title:    'Leads capturados',
      value:    (data?.leads_count ?? 0).toLocaleString('pt-BR'),
      subtitle: 'no período selecionado',
      delta:    calcDelta(data?.leads_count ?? 0, data?.prev_leads_count),
      icon:     Users,
      iconBg:   'bg-brand-cyan/10',
      iconColor:'text-brand-cyan',
    },
    {
      title:    'Taxa de conversão',
      value:    `${data?.conversion_rate ?? 0}%`,
      subtitle: 'Novo → Qualificado',
      delta:    calcDelta(data?.conversion_rate ?? 0, data?.prev_conversion_rate),
      icon:     TrendUp,
      iconBg:   'bg-green-100 dark:bg-green-950/40',
      iconColor:'text-green-600 dark:text-green-400',
    },
    {
      title:    'Melhor campanha',
      value:    data?.best_campaign_name ? `${data.best_campaign_delivery ?? 0}%` : '—',
      subtitle: data?.best_campaign_name
        ? data.best_campaign_name.length > 22
          ? data.best_campaign_name.slice(0, 22) + '…'
          : data.best_campaign_name
        : 'Nenhuma no período',
      delta:    null,  // campanha é nome, não número comparável
      icon:     MegaphoneSimple,
      iconBg:   'bg-brand-blue/10',
      iconColor:'text-brand-blue',
    },
    {
      title:    'IA usadas',
      value:    (data?.ai_quals_used ?? 0).toLocaleString('pt-BR'),
      subtitle: 'qualificações no período',
      delta:    calcDelta(data?.ai_quals_used ?? 0, data?.prev_ai_quals_used),
      icon:     Brain,
      iconBg:   'bg-violet-100 dark:bg-violet-950/40',
      iconColor:'text-violet-600 dark:text-violet-400',
    },
  ]

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      {cards.map(({ title, value, subtitle, delta, icon: Icon, iconBg, iconColor }) => (
        <div key={title} className="bg-card border rounded-xl p-5 hover:shadow-sm transition-shadow">
          <div className="flex items-center justify-between mb-3">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider truncate mr-2">
              {title}
            </p>
            <div className={`w-8 h-8 rounded-lg ${iconBg} flex items-center justify-center shrink-0`}>
              <Icon size={16} weight="fill" className={iconColor} />
            </div>
          </div>
          <p className="text-2xl font-bold text-foreground">{value}</p>
          <div className="flex items-center justify-between gap-1 mt-1">
            <p className="text-xs text-muted-foreground truncate">{subtitle}</p>
            <DeltaBadge delta={delta} />
          </div>
        </div>
      ))}
    </div>
  )
}
