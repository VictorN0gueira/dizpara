import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Broadcast, CircleNotch, CaretLeft, CaretRight } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { Input } from '@/shared/ui/input'
import { formatBRL } from '@/shared/lib/currency'

const PAGE_SIZE = 25
// Mesmo padrão de AdminSystem.tsx: painel de monitoramento admin não tem
// Realtime (RLS de radar_monitors restringiria a subscription à própria org
// do admin, não a todas) — polling simples resolve sem tocar em RLS.
const REFETCH_INTERVAL_MS = 30_000

interface MonitorRow {
  monitor_id: string
  org_id: string
  org_name: string
  query: string
  location: string
  active: boolean
  last_scan_at: string | null
  next_scan_at: string | null
  scan_interval_days: number
  cost_usd: number
  total_count: number
}

interface SummaryRow {
  total_monitors: number
  active_monitors: number
  total_cost_usd: number
  distinct_orgs: number
}

type SortKey = 'cost_usd' | 'last_scan_at'

function formatRelative(iso: string | null): string {
  if (!iso) return '—'
  const diffMs = Date.now() - new Date(iso).getTime()
  const diffH = Math.floor(diffMs / 3_600_000)
  if (diffH < 1) return 'há poucos min'
  if (diffH < 24) return `há ${diffH}h`
  return `há ${Math.floor(diffH / 24)}d`
}

export default function AdminRadar() {
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('last_scan_at')
  const [sortDesc, setSortDesc] = useState(true)

  const { data: summary } = useQuery<SummaryRow>({
    queryKey: ['admin-radar-summary'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_radar_summary' as never, { p_days: 30 } as never)
      if (error) throw error
      const row = Array.isArray(data) ? data[0] : data
      return row as SummaryRow
    },
    refetchInterval: REFETCH_INTERVAL_MS,
  })

  const { data: monitorsResult, isLoading } = useQuery<{ rows: MonitorRow[]; totalCount: number }>({
    queryKey: ['admin-radar-monitors', page],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_radar_monitors_overview' as never, {
        p_page: page, p_page_size: PAGE_SIZE, p_days: 30,
      } as never)
      if (error) throw error
      const rows = (data ?? []) as MonitorRow[]
      return { rows, totalCount: rows[0]?.total_count ?? 0 }
    },
    placeholderData: prev => prev,
    refetchInterval: REFETCH_INTERVAL_MS,
  })

  const allRows = monitorsResult?.rows ?? []
  const totalCount = monitorsResult?.totalCount ?? 0
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))

  const searchTerm = search.trim().toLowerCase()
  const filteredRows = searchTerm
    ? allRows.filter(r => r.org_name.toLowerCase().includes(searchTerm) || r.query.toLowerCase().includes(searchTerm))
    : allRows

  const sortedRows = [...filteredRows].sort((a, b) => {
    if (sortKey === 'cost_usd') return sortDesc ? b.cost_usd - a.cost_usd : a.cost_usd - b.cost_usd
    const aT = a.last_scan_at ? new Date(a.last_scan_at).getTime() : 0
    const bT = b.last_scan_at ? new Date(b.last_scan_at).getTime() : 0
    return sortDesc ? bT - aT : aT - bT
  })

  function toggleSort(key: SortKey) {
    if (sortKey === key) setSortDesc(d => !d)
    else { setSortKey(key); setSortDesc(true) }
  }

  return (
    <div className="max-w-6xl space-y-5">
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-2xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center">
          <Broadcast size={20} weight="fill" className="text-cyan-500" />
        </div>
        <div>
          <h1 className="text-2xl font-bold">Radar</h1>
          <p className="text-sm text-muted-foreground">Monitores de todas as orgs — status, última execução e custo de Places API</p>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Monitores</p>
          <p className="text-xl font-bold tabular-nums">{summary?.total_monitors ?? '—'}</p>
        </div>
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Ativos</p>
          <p className="text-xl font-bold tabular-nums text-green-600">{summary?.active_monitors ?? '—'}</p>
        </div>
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Custo (30d)</p>
          <p className="text-xl font-bold tabular-nums">{summary ? formatBRL(summary.total_cost_usd) : '—'}</p>
        </div>
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Orgs usando Radar</p>
          <p className="text-xl font-bold tabular-nums">{summary?.distinct_orgs ?? '—'}</p>
        </div>
      </div>

      <Input
        value={search}
        onChange={e => setSearch(e.target.value)}
        placeholder="Buscar por org ou termo do monitor..."
        className="max-w-xs"
      />

      <div className="bg-card border rounded-2xl overflow-hidden">
        {isLoading ? (
          <div className="py-10 flex justify-center">
            <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
          </div>
        ) : sortedRows.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted-foreground">Nenhum monitor encontrado</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted-foreground border-b">
                  <th className="py-1.5 px-3">Organização</th>
                  <th className="py-1.5 px-3">Monitor</th>
                  <th className="py-1.5 px-3">Status</th>
                  <th className="py-1.5 px-3 cursor-pointer select-none" onClick={() => toggleSort('last_scan_at')}>
                    Última execução {sortKey === 'last_scan_at' ? (sortDesc ? '↓' : '↑') : ''}
                  </th>
                  <th className="py-1.5 px-3">Próxima execução</th>
                  <th className="py-1.5 px-3 text-right cursor-pointer select-none" onClick={() => toggleSort('cost_usd')}>
                    Custo (30d) {sortKey === 'cost_usd' ? (sortDesc ? '↓' : '↑') : ''}
                  </th>
                </tr>
              </thead>
              <tbody>
                {sortedRows.map(r => (
                  <tr key={r.monitor_id} className="border-b border-border/50">
                    <td className="py-1.5 px-3 truncate max-w-[160px]">{r.org_name}</td>
                    <td className="py-1.5 px-3 truncate max-w-[220px]">{r.query} · {r.location}</td>
                    <td className="py-1.5 px-3">
                      <span className={`inline-block w-2 h-2 rounded-full ${r.active ? 'bg-green-500' : 'bg-muted-foreground/40'}`} title={r.active ? 'Ativo' : 'Pausado'} />
                    </td>
                    <td className="py-1.5 px-3">{r.active ? formatRelative(r.last_scan_at) : 'pausado'}</td>
                    <td className="py-1.5 px-3">{r.active ? formatRelative(r.next_scan_at) : '—'}</td>
                    <td className="py-1.5 px-3 text-right tabular-nums">{formatBRL(r.cost_usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {totalPages > 1 && (
          <div className="px-3 py-3 border-t flex items-center justify-center gap-3">
            <button
              onClick={() => setPage(p => Math.max(1, p - 1))}
              disabled={page === 1}
              className="p-1.5 rounded-md border disabled:opacity-40 hover:bg-muted"
            >
              <CaretLeft size={14} />
            </button>
            <span className="text-[11px] text-muted-foreground">Página {page} de {totalPages}</span>
            <button
              onClick={() => setPage(p => Math.min(totalPages, p + 1))}
              disabled={page === totalPages}
              className="p-1.5 rounded-md border disabled:opacity-40 hover:bg-muted"
            >
              <CaretRight size={14} />
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
