import { useQuery } from '@tanstack/react-query'
import { CircleNotch, Warning } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'

// Contrato exato de admin_cron_health() (migration 431) — não renomear campos
// aqui sem atualizar a RPC junto (self-review do plano exige consistência
// snake_case ponta a ponta, sem camelCase no meio do caminho).
interface CronHealthRow {
  jobname: string
  schedule: string | null
  last_run_at: string | null
  last_status: string | null
  recent_failures: number
  recent_runs: number
}

const REFETCH_INTERVAL_MS = 30_000

function timeAgo(iso: string | null): string {
  if (!iso) return 'nunca'
  const diffSec = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (diffSec < 60) return 'agora'
  if (diffSec < 3600) return `há ${Math.floor(diffSec / 60)} min`
  if (diffSec < 86400) return `há ${Math.floor(diffSec / 3600)}h`
  return `há ${Math.floor(diffSec / 86400)}d`
}

// Paleta de status: verde=sucesso, vermelho=falhou, cinza=nunca rodou —
// mesmas classes/tons usados em InstanceHealthBadge.tsx e no statusConfig de
// Connections.tsx, pra manter uma única linguagem visual de saúde no app
// (orientação da skill dataviz: cor de status é reservada e sempre acompanha
// um rótulo/ícone, nunca carrega o significado sozinha).
function getStatusConfig(row: CronHealthRow) {
  if (!row.last_run_at) {
    return { label: 'Nunca rodou', color: 'text-muted-foreground bg-muted/50 border-border', dot: 'bg-zinc-400' }
  }
  if (row.last_status === 'succeeded') {
    return { label: 'Sucesso', color: 'text-green-700 bg-green-50 dark:bg-green-950/30 border-green-200 dark:border-green-800', dot: 'bg-green-500' }
  }
  if (row.last_status === 'failed') {
    return { label: 'Falhou', color: 'text-red-700 bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-800', dot: 'bg-red-500' }
  }
  return { label: row.last_status ?? 'Desconhecido', color: 'text-amber-700 bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800', dot: 'bg-amber-500' }
}

export function CronHealthTable() {
  const { data: rows, isLoading, isError } = useQuery<CronHealthRow[]>({
    queryKey: ['admin-cron-health'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_cron_health' as never)
      if (error) throw error
      return (data ?? []) as CronHealthRow[]
    },
    refetchInterval: REFETCH_INTERVAL_MS,
  })

  if (isLoading) {
    return (
      <div className="py-10 flex justify-center">
        <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
      </div>
    )
  }

  if (isError) {
    return (
      <div className="py-8 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
        <Warning size={20} className="text-amber-500" />
        Não foi possível carregar a saúde dos crons.
      </div>
    )
  }

  // Falhas recentes primeiro, depois ordem alfabética — jobs saudáveis não
  // devem exigir scroll pra achar o que está quebrado.
  const sorted = [...(rows ?? [])].sort((a, b) => {
    const aFailing = a.recent_failures > 0 ? 1 : 0
    const bFailing = b.recent_failures > 0 ? 1 : 0
    if (aFailing !== bFailing) return bFailing - aFailing
    return a.jobname.localeCompare(b.jobname)
  })

  if (sorted.length === 0) {
    return <div className="py-8 text-center text-sm text-muted-foreground">Nenhum cron encontrado.</div>
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-[11px] uppercase tracking-wider text-muted-foreground border-b">
            <th className="px-3 py-2 font-semibold">Job</th>
            <th className="px-3 py-2 font-semibold">Agendamento</th>
            <th className="px-3 py-2 font-semibold">Última execução</th>
            <th className="px-3 py-2 font-semibold">Status</th>
            <th className="px-3 py-2 font-semibold">Falhas recentes</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {sorted.map(row => {
            const cfg = getStatusConfig(row)
            return (
              <tr key={row.jobname} className="hover:bg-muted/30 transition-colors">
                <td className="px-3 py-2.5 font-medium whitespace-nowrap">{row.jobname}</td>
                <td className="px-3 py-2.5 font-mono text-xs text-muted-foreground whitespace-nowrap">{row.schedule ?? '—'}</td>
                <td
                  className="px-3 py-2.5 text-muted-foreground whitespace-nowrap"
                  title={row.last_run_at ? new Date(row.last_run_at).toLocaleString('pt-BR') : undefined}
                >
                  {timeAgo(row.last_run_at)}
                </td>
                <td className="px-3 py-2.5">
                  <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-bold border whitespace-nowrap ${cfg.color}`}>
                    <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${cfg.dot}`} />
                    {cfg.label}
                  </span>
                </td>
                <td className="px-3 py-2.5">
                  {row.recent_failures > 0 ? (
                    <span className="inline-flex px-2 py-0.5 rounded-full text-[11px] font-bold border whitespace-nowrap text-red-700 bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-800">
                      {row.recent_failures}/{row.recent_runs} falharam
                    </span>
                  ) : (
                    <span className="text-xs text-muted-foreground">{row.recent_runs > 0 ? `0/${row.recent_runs}` : '—'}</span>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
