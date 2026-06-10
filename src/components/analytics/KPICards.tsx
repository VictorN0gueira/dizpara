import { Users, MegaphoneSimple, Brain, TrendUp } from '@phosphor-icons/react'

interface KPIData {
  leads_count: number
  conversion_rate: number
  best_campaign_name: string | null
  best_campaign_delivery: number | null
  ai_quals_used: number
}

interface KPICardsProps {
  data: KPIData | null
  loading: boolean
}

function SkeletonCard() {
  return (
    <div className="bg-card border rounded-xl p-5 animate-pulse">
      <div className="flex items-center justify-between mb-3">
        <div className="h-3 w-24 bg-muted rounded" />
        <div className="w-8 h-8 rounded-lg bg-muted" />
      </div>
      <div className="h-8 w-16 bg-muted rounded mb-1" />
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
      title: 'Leads capturados',
      value: (data?.leads_count ?? 0).toLocaleString('pt-BR'),
      subtitle: 'no período selecionado',
      icon: Users,
      iconBg: 'bg-brand-cyan/10',
      iconColor: 'text-brand-cyan',
    },
    {
      title: 'Taxa de conversão',
      value: `${data?.conversion_rate ?? 0}%`,
      subtitle: 'Novo → Qualificado',
      icon: TrendUp,
      iconBg: 'bg-green-100 dark:bg-green-950/40',
      iconColor: 'text-green-600 dark:text-green-400',
    },
    {
      title: 'Melhor campanha',
      value: data?.best_campaign_name
        ? `${data.best_campaign_delivery ?? 0}%`
        : '—',
      subtitle: data?.best_campaign_name
        ? data.best_campaign_name.length > 22
          ? data.best_campaign_name.slice(0, 22) + '…'
          : data.best_campaign_name
        : 'Nenhuma no período',
      icon: MegaphoneSimple,
      iconBg: 'bg-brand-blue/10',
      iconColor: 'text-brand-blue',
    },
    {
      title: 'IA usadas',
      value: (data?.ai_quals_used ?? 0).toLocaleString('pt-BR'),
      subtitle: 'qualificações no período',
      icon: Brain,
      iconBg: 'bg-violet-100 dark:bg-violet-950/40',
      iconColor: 'text-violet-600 dark:text-violet-400',
    },
  ]

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      {cards.map(({ title, value, subtitle, icon: Icon, iconBg, iconColor }) => (
        <div key={title} className="bg-card border rounded-xl p-5 hover:shadow-sm transition-shadow">
          <div className="flex items-center justify-between mb-3">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">{title}</p>
            <div className={`w-8 h-8 rounded-lg ${iconBg} flex items-center justify-center`}>
              <Icon size={16} weight="fill" className={iconColor} />
            </div>
          </div>
          <p className="text-2xl font-bold text-foreground">{value}</p>
          <p className="text-xs text-muted-foreground mt-1 truncate">{subtitle}</p>
        </div>
      ))}
    </div>
  )
}
