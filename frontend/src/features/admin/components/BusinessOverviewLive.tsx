import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Users, TrendUp, Megaphone, Lightning, CaretUp, CaretDown, CircleNotch, Buildings,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { usePlatformAdmin } from '@/shared/hooks/usePlatformAdmin'

// Fase "Visão Geral ao Vivo" (plano superadmin-metrics, Task 6): consome a RPC
// admin_business_overview() (migration 431) e mantém os números frescos via
// Supabase Realtime — sem precisar de F5. Nomes de campo ficam EXATAMENTE como
// a RPC devolve (snake_case), sem tradução pra camelCase no meio do caminho.

interface OrgOverviewRow {
  org_id: string
  org_name: string
  total_leads: number
  leads_today: number
  total_campaigns: number
  campaigns_active: number
}

interface BusinessOverview {
  total_leads: number
  leads_today: number
  total_campaigns: number
  campaigns_active: number
  per_org: OrgOverviewRow[] | null
}

const EMPTY_OVERVIEW: BusinessOverview = {
  total_leads: 0,
  leads_today: 0,
  total_campaigns: 0,
  campaigns_active: 0,
  per_org: [],
}

async function fetchBusinessOverview(): Promise<BusinessOverview> {
  const { data, error } = await supabase.rpc('admin_business_overview' as never)
  if (error) throw error
  const row = (Array.isArray(data) ? data[0] : data) as BusinessOverview | undefined
  return row ?? EMPTY_OVERVIEW
}

// Anima o contador em "tick" até o novo valor em vez de trocar o número seco —
// respeita prefers-reduced-motion (salta direto pro valor final nesse caso).
function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  )
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const handler = () => setReduced(mq.matches)
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }, [])
  return reduced
}

function useTickingNumber(value: number, durationMs = 700): number {
  const reducedMotion = usePrefersReducedMotion()
  const [display, setDisplay] = useState(value)
  const fromRef = useRef(value)
  const rafRef = useRef<number | null>(null)

  useEffect(() => {
    if (reducedMotion) {
      setDisplay(value)
      fromRef.current = value
      return
    }
    const from = fromRef.current
    const to = value
    if (from === to) return

    const start = performance.now()
    function step(now: number) {
      const elapsed = now - start
      const t = Math.min(1, elapsed / durationMs)
      const eased = 1 - (1 - t) ** 3
      setDisplay(Math.round(from + (to - from) * eased))
      if (t < 1) {
        rafRef.current = requestAnimationFrame(step)
      } else {
        fromRef.current = to
      }
    }
    rafRef.current = requestAnimationFrame(step)
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
    }
  }, [value, durationMs, reducedMotion])

  return display
}

type StatColor = 'cyan' | 'lime' | 'blue' | 'purple'

const STAT_COLOR_MAP: Record<StatColor, string> = {
  cyan:   'bg-brand-cyan/10 text-brand-cyan border-brand-cyan/30',
  lime:   'bg-brand-lime/10 text-brand-lime border-brand-lime/40',
  blue:   'bg-brand-blue/10 text-brand-blue border-brand-blue/30',
  purple: 'bg-purple-500/10 text-purple-500 border-purple-500/30',
}

function StatTile({
  icon: Icon, label, value, color,
}: {
  icon: React.ElementType
  label: string
  value: number
  color: StatColor
}) {
  const display = useTickingNumber(value)
  return (
    <div className="bg-card border rounded-2xl p-5 space-y-3">
      <div className={`w-10 h-10 rounded-xl border flex items-center justify-center ${STAT_COLOR_MAP[color]}`}>
        <Icon size={18} weight="fill" />
      </div>
      <div>
        <p className="text-xs text-muted-foreground font-medium">{label}</p>
        <p className="text-2xl font-bold tracking-tight">{display.toLocaleString('pt-BR')}</p>
      </div>
    </div>
  )
}

type SortKey = 'org_name' | 'total_leads' | 'leads_today' | 'total_campaigns' | 'campaigns_active'

const COLLAPSED_ROW_COUNT = 8

const SORT_COLUMNS: { key: SortKey; label: string; align: 'left' | 'right' }[] = [
  { key: 'org_name',         label: 'Organização',        align: 'left' },
  { key: 'total_leads',      label: 'Leads totais',       align: 'right' },
  { key: 'leads_today',      label: 'Leads hoje',         align: 'right' },
  { key: 'total_campaigns',  label: 'Campanhas totais',   align: 'right' },
  { key: 'campaigns_active', label: 'Campanhas ativas',   align: 'right' },
]

function OrgOverviewTable({ rows }: { rows: OrgOverviewRow[] }) {
  const [sortKey, setSortKey] = useState<SortKey>('total_leads')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')
  const [expanded, setExpanded] = useState(false)

  function handleSort(key: SortKey) {
    if (key === sortKey) {
      setSortDir(d => (d === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortKey(key)
      setSortDir(key === 'org_name' ? 'asc' : 'desc')
    }
  }

  const sorted = [...rows].sort((a, b) => {
    const dir = sortDir === 'asc' ? 1 : -1
    if (sortKey === 'org_name') return a.org_name.localeCompare(b.org_name) * dir
    return (a[sortKey] - b[sortKey]) * dir
  })

  const visibleRows = expanded ? sorted : sorted.slice(0, COLLAPSED_ROW_COUNT)

  if (rows.length === 0) {
    return <div className="py-8 text-center text-sm text-muted-foreground">Nenhuma organização ainda</div>
  }

  return (
    <div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b">
              {SORT_COLUMNS.map(col => (
                <th key={col.key} className={`px-6 py-3 ${col.align === 'right' ? 'text-right' : 'text-left'}`}>
                  <button
                    type="button"
                    onClick={() => handleSort(col.key)}
                    className={`inline-flex items-center gap-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground transition-colors ${col.align === 'right' ? 'flex-row-reverse' : ''}`}
                  >
                    {col.label}
                    {sortKey === col.key && (
                      sortDir === 'asc' ? <CaretUp size={11} /> : <CaretDown size={11} />
                    )}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {visibleRows.map(row => (
              <tr key={row.org_id} className="hover:bg-muted/30 transition-colors">
                <td className="px-6 py-3 font-medium truncate max-w-[220px]">{row.org_name}</td>
                <td className="px-6 py-3 text-right tabular-nums">{row.total_leads.toLocaleString('pt-BR')}</td>
                <td className="px-6 py-3 text-right tabular-nums">
                  {row.leads_today > 0 ? (
                    <span className="text-brand-lime font-semibold">+{row.leads_today.toLocaleString('pt-BR')}</span>
                  ) : (
                    <span className="text-muted-foreground">0</span>
                  )}
                </td>
                <td className="px-6 py-3 text-right tabular-nums">{row.total_campaigns.toLocaleString('pt-BR')}</td>
                <td className="px-6 py-3 text-right tabular-nums">
                  {row.campaigns_active > 0 ? (
                    <span className="text-brand-blue font-semibold">{row.campaigns_active.toLocaleString('pt-BR')}</span>
                  ) : (
                    <span className="text-muted-foreground">0</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {sorted.length > COLLAPSED_ROW_COUNT && (
        <button
          type="button"
          onClick={() => setExpanded(e => !e)}
          className="w-full px-6 py-2.5 text-xs font-medium text-muted-foreground hover:text-foreground border-t flex items-center justify-center gap-1 transition-colors"
        >
          {expanded ? (
            <>Mostrar menos <CaretUp size={12} /></>
          ) : (
            <>Ver todas ({sorted.length}) <CaretDown size={12} /></>
          )}
        </button>
      )}
    </div>
  )
}

export function BusinessOverviewLive() {
  const { data: isAdmin } = usePlatformAdmin()
  const queryClient = useQueryClient()

  const { data, isLoading, error } = useQuery<BusinessOverview>({
    queryKey: ['admin-business-overview'],
    queryFn: fetchBusinessOverview,
    enabled: !!isAdmin,
    staleTime: 30_000,
    refetchInterval: 60_000,
  })

  useEffect(() => {
    if (!isAdmin) return
    const channel = supabase
      .channel('admin-business-overview')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'leads' },
        () => queryClient.invalidateQueries({ queryKey: ['admin-business-overview'] }))
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'campaigns' },
        () => queryClient.invalidateQueries({ queryKey: ['admin-business-overview'] }))
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [isAdmin, queryClient])

  const overview = data ?? EMPTY_OVERVIEW
  const orgRows = overview.per_org ?? []

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      <div className="px-6 py-4 border-b flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Buildings size={14} className="text-muted-foreground" />
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Visão Geral ao Vivo
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-brand-lime">
          <span className="w-1.5 h-1.5 rounded-full bg-brand-lime animate-pulse" />
          Ao vivo
        </span>
      </div>

      {error ? (
        <div className="py-8 px-6 text-sm">
          <p className="text-red-500 font-semibold mb-1">Erro ao carregar visão geral</p>
          <p className="text-muted-foreground font-mono text-xs break-words">
            {error instanceof Error ? error.message : 'Sem detalhes do erro'}
          </p>
        </div>
      ) : isLoading ? (
        <div className="py-10 flex justify-center">
          <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 p-6">
            <StatTile icon={Users} label="Total de leads" value={overview.total_leads} color="cyan" />
            <StatTile icon={TrendUp} label="Leads hoje" value={overview.leads_today} color="lime" />
            <StatTile icon={Megaphone} label="Total de campanhas" value={overview.total_campaigns} color="blue" />
            <StatTile icon={Lightning} label="Campanhas ativas agora" value={overview.campaigns_active} color="purple" />
          </div>
          <OrgOverviewTable rows={orgRows} />
        </>
      )}
    </div>
  )
}
