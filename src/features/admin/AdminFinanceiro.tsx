// Tela /admin/financeiro (Tarefa 13 do plano superadmin-financeiro) —
// substitui o placeholder da Tarefa 11. 5 blocos: resumo (KPIs), evolução
// de MRR, movimentações do mês, margem por cliente e resultado consolidado
// com custo fixo editável. Todo dado real vem das RPCs da migration 497
// (admin_revenue_overview/movements/org_margin/platform_result) — nada é
// calculado no frontend além de deltas visuais (mês atual vs anterior).
import { useQuery } from '@tanstack/react-query'
import { useState, lazy, Suspense } from 'react'
import { supabase } from '@/shared/lib/supabase'
import { runBillingBackfill, formatBRL } from '@/shared/lib/admin'
import { KpiCard } from '@/features/admin/components/KpiCard'
import { MovementList } from '@/features/admin/components/financeiro/MovementList'
import { MarginTable } from '@/features/admin/components/financeiro/MarginTable'
import { PlatformResultCard } from '@/features/admin/components/financeiro/PlatformResultCard'
import { PaymentMethodBreakdownCard } from '@/features/admin/components/financeiro/PaymentMethodBreakdownCard'
import { CustomSelect } from '@/shared/ui/custom-select'
import { Button } from '@/shared/ui/button'
import { CurrencyDollar, TrendUp, Users, ChartLineUp, CircleNotch, ClockCounterClockwise } from '@phosphor-icons/react'
import { toast } from 'sonner'

const MrrLineChart = lazy(() =>
  import('@/shared/components/charts/LazyCharts').then((m) => ({ default: m.MrrLineChart }))
)

interface RevenueMonth {
  month_start: string
  mrr_cents: number
  paying_orgs: number
  arpu_cents: number
  new_orgs: number
  churned_orgs: number
  churn_rate: number
}

const WINDOW_OPTIONS = [
  { value: '6', label: 'Últimos 6 meses' },
  { value: '12', label: 'Últimos 12 meses' },
  { value: '24', label: 'Últimos 24 meses' },
]

function isoDate(d: Date) {
  return d.toISOString().slice(0, 10)
}

export default function AdminFinanceiroPage() {
  const [months, setMonths] = useState('12')
  const [runningBackfill, setRunningBackfill] = useState(false)

  const today = new Date()
  const from = isoDate(new Date(today.getFullYear(), today.getMonth(), 1))
  const to = isoDate(today)

  const { data: overview, isLoading: loadingOverview, error: overviewError } = useQuery<RevenueMonth[]>({
    queryKey: ['admin-revenue-overview', months],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_revenue_overview' as never, { p_months: Number(months) } as never)
      if (error) throw error
      return (data ?? []) as RevenueMonth[]
    },
  })

  const current = overview?.[overview.length - 1]
  const previous = overview && overview.length > 1 ? overview[overview.length - 2] : undefined
  const mrrDelta = current && previous ? current.mrr_cents - previous.mrr_cents : null
  const hasHistory = (overview?.some((m) => m.mrr_cents > 0)) ?? false

  async function runBackfill() {
    setRunningBackfill(true)
    try {
      const result = await runBillingBackfill()
      toast.success(`Carga histórica concluída: ${result.invoices_ingested} faturas processadas`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao rodar carga histórica')
    } finally {
      setRunningBackfill(false)
    }
  }

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-8">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2"><ChartLineUp size={22} weight="fill" className="text-brand-lime" /> Financeiro</h1>
          <p className="text-sm text-muted-foreground">Receita, entradas/saídas e margem por cliente.</p>
        </div>
        <Button size="sm" variant="outline" onClick={runBackfill} disabled={runningBackfill}>
          {runningBackfill ? <CircleNotch size={14} className="animate-spin mr-2" /> : <ClockCounterClockwise size={14} className="mr-2" />}
          Rodar carga histórica
        </Button>
      </div>

      {/* Erro checado antes do banner de "sem histórico" -- sem isso uma falha
          na RPC principal caía no mesmo aviso de vazio genuíno, escondendo o
          erro real (achado real na revisão de qualidade da Tarefa 13,
          2026-09-16). !overviewError na condição seguinte evita mostrar as
          duas mensagens ao mesmo tempo. */}
      {overviewError && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-2xl p-4 text-sm text-red-600 dark:text-red-400">
          Erro ao carregar visão geral de receita: {overviewError instanceof Error ? overviewError.message : 'erro desconhecido'}
        </div>
      )}
      {!loadingOverview && !overviewError && !hasHistory && (
        <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-4 text-sm text-amber-700 dark:text-amber-400">
          Ainda sem histórico suficiente. Rode a carga histórica acima pra popular a partir das faturas já pagas na Stripe.
        </div>
      )}

      {/* Resumo */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          icon={CurrencyDollar} color="lime" label="MRR atual"
          value={loadingOverview ? '…' : current ? formatBRL(current.mrr_cents) : '—'}
          hint={mrrDelta !== null ? `${mrrDelta >= 0 ? '+' : ''}${formatBRL(mrrDelta)} vs mês anterior` : 'sem comparação'}
        />
        <KpiCard
          icon={Users} color="blue" label="Clientes pagantes"
          value={loadingOverview ? '…' : current ? String(current.paying_orgs) : '—'}
          hint={current ? `${current.new_orgs} entraram · ${current.churned_orgs} saíram` : ''}
        />
        <KpiCard
          icon={TrendUp} color="cyan" label="Ticket médio"
          value={loadingOverview ? '…' : current ? formatBRL(current.arpu_cents) : '—'}
          hint="receita ÷ clientes pagantes"
        />
        <KpiCard
          icon={ChartLineUp} color="purple" label="Churn do mês"
          value={loadingOverview ? '…' : current ? `${current.churn_rate}%` : '—'}
          hint={current ? `${current.churned_orgs} clientes` : ''}
        />
      </div>

      {/* Evolução */}
      <div className="bg-card border rounded-2xl p-5">
        <div className="flex items-center justify-between mb-3">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Evolução do MRR</p>
          <CustomSelect value={months} onValueChange={setMonths} options={WINDOW_OPTIONS} size="sm" className="w-44" />
        </div>
        {loadingOverview ? (
          <div className="py-16 flex justify-center"><CircleNotch size={20} className="animate-spin text-muted-foreground/50" /></div>
        ) : (
          <Suspense fallback={<div style={{ height: 260 }} />}>
            <MrrLineChart data={overview ?? []} />
          </Suspense>
        )}
      </div>

      {/* Movimentações */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Movimentações do mês</p>
        </div>
        <MovementList from={from} to={to} />
      </div>

      {/* Método de pagamento */}
      <PaymentMethodBreakdownCard from={from} to={to} />

      {/* Margem por cliente */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Margem por cliente (mês atual)</p>
        </div>
        <MarginTable from={from} to={to} />
      </div>

      {/* Resultado consolidado */}
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">Resultado da plataforma (mês atual)</p>
        <PlatformResultCard from={from} to={to} />
      </div>
    </div>
  )
}
