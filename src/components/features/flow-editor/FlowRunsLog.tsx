import { useState, useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CheckCircle, XCircle, ArrowsClockwise, MinusCircle,
  CaretDown, CaretRight, Spinner,
} from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import type { FlowRun, FlowNodeLog } from './types'

type Props = {
  flowId: string
  orgId: string
}

function formatDate(iso: string): string {
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit', month: '2-digit', year: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).format(new Date(iso))
}

function formatDuration(ms: number | null): string {
  if (ms === null) return '—'
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function truncateId(id: string | null): string {
  if (!id) return 'Todos'
  return id.slice(0, 8) + '…'
}

const TRIGGERED_BY_LABELS: Record<string, string> = {
  manual: 'Manual',
  system: 'Sistema',
}

function StatusBadge({ status }: { status: FlowRun['status'] }) {
  const config = {
    running: {
      icon: <ArrowsClockwise size={14} className="animate-spin" />,
      label: 'Executando',
      cls: 'bg-blue-100 text-blue-700',
    },
    success: {
      icon: <CheckCircle size={14} weight="fill" />,
      label: 'Sucesso',
      cls: 'bg-emerald-100 text-emerald-700',
    },
    error: {
      icon: <XCircle size={14} weight="fill" />,
      label: 'Erro',
      cls: 'bg-red-100 text-red-700',
    },
    skipped: {
      icon: <MinusCircle size={14} weight="fill" />,
      label: 'Ignorado',
      cls: 'bg-slate-100 text-slate-500',
    },
  }
  const { icon, label, cls } = config[status] ?? config.skipped
  return (
    <span className={`inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full ${cls}`}>
      {icon}
      {label}
    </span>
  )
}

function NodeStatusIcon({ status }: { status: FlowNodeLog['status'] }) {
  if (status === 'success') return <CheckCircle size={13} weight="fill" className="text-emerald-500" />
  if (status === 'error') return <XCircle size={13} weight="fill" className="text-red-500" />
  return <MinusCircle size={13} weight="fill" className="text-slate-400" />
}

function NodeLogRow({ node }: { node: FlowNodeLog }) {
  return (
    <div className="flex items-start gap-2 py-1.5 text-xs border-b border-slate-100 last:border-0">
      <NodeStatusIcon status={node.status} />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-medium text-slate-700 truncate">{node.node_id}</span>
          <span className="text-slate-400">{node.type}</span>
          <span className="text-slate-400 ml-auto">{formatDuration(node.duration_ms)}</span>
        </div>
        {node.error && (
          <p className="text-red-500 mt-0.5 break-words">{node.error}</p>
        )}
      </div>
    </div>
  )
}

function RunRow({ run }: { run: FlowRun }) {
  const [expanded, setExpanded] = useState(false)
  const hasNodes = run.nodes_log && run.nodes_log.length > 0

  return (
    <div className="border-b border-slate-100 last:border-0">
      <div className="flex items-center gap-3 py-2.5 text-xs">
        {/* Status */}
        <div className="w-24 shrink-0">
          <StatusBadge status={run.status} />
        </div>

        {/* Lead */}
        <div className="w-20 shrink-0 text-slate-600 font-mono" title={run.lead_id ?? undefined}>
          {truncateId(run.lead_id)}
        </div>

        {/* Triggered by */}
        <div className="w-20 shrink-0 text-slate-500">
          {TRIGGERED_BY_LABELS[run.triggered_by] ?? run.triggered_by}
        </div>

        {/* Started at */}
        <div className="flex-1 text-slate-500 hidden sm:block">
          {formatDate(run.started_at)}
        </div>

        {/* Duration */}
        <div className="w-16 shrink-0 text-right text-slate-500">
          {formatDuration(run.duration_ms)}
        </div>

        {/* Expand toggle */}
        <button
          onClick={() => setExpanded(v => !v)}
          disabled={!hasNodes}
          className="w-6 h-6 flex items-center justify-center text-slate-400 hover:text-slate-600 disabled:opacity-30 transition-colors"
          title={hasNodes ? 'Ver detalhes' : 'Sem logs de nodes'}
        >
          {expanded
            ? <CaretDown size={13} weight="bold" />
            : <CaretRight size={13} weight="bold" />
          }
        </button>
      </div>

      {/* Error message on run level */}
      {run.error_msg && !expanded && (
        <div className="pb-2 pl-2 text-xs text-red-500">{run.error_msg}</div>
      )}

      {/* Expanded nodes log */}
      {expanded && hasNodes && (
        <div className="mb-2 ml-2 bg-white border border-slate-100 rounded-lg px-3 py-1">
          <p className="text-xs font-medium text-slate-500 mb-1 pt-1">Nodes executados</p>
          {run.nodes_log.map((node, i) => (
            <NodeLogRow key={`${node.node_id}-${i}`} node={node} />
          ))}
        </div>
      )}
    </div>
  )
}

export default function FlowRunsLog({ flowId, orgId: _orgId }: Props) {
  const queryClient = useQueryClient()

  const { data: runs = [], isLoading } = useQuery({
    queryKey: ['flow-runs', flowId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('flow_automation_runs')
        .select('*')
        .eq('flow_id', flowId)
        .order('started_at', { ascending: false })
        .limit(50)
      if (error) throw error
      return (data ?? []) as FlowRun[]
    },
    staleTime: 10_000,
  })

  useEffect(() => {
    const channel = supabase
      .channel(`flow-runs-${flowId}`)
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'flow_automation_runs',
        filter: `flow_id=eq.${flowId}`,
      }, () => queryClient.invalidateQueries({ queryKey: ['flow-runs', flowId] }))
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [flowId, queryClient])

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 py-4 text-slate-400 text-sm">
        <Spinner size={15} className="animate-spin" />
        Carregando histórico…
      </div>
    )
  }

  if (runs.length === 0) {
    return (
      <div className="py-6 text-center text-sm text-slate-400">
        Nenhuma execução ainda
      </div>
    )
  }

  return (
    <div>
      <p className="text-xs font-medium text-slate-500 mb-2">
        Últimas {runs.length} execuções
      </p>

      {/* Table header */}
      <div className="flex items-center gap-3 text-xs font-medium text-slate-400 border-b border-slate-200 pb-1.5 mb-0.5">
        <div className="w-24 shrink-0">Status</div>
        <div className="w-20 shrink-0">Lead</div>
        <div className="w-20 shrink-0">Disparado</div>
        <div className="flex-1 hidden sm:block">Iniciado em</div>
        <div className="w-16 shrink-0 text-right">Duração</div>
        <div className="w-6 shrink-0" />
      </div>

      {runs.map(run => (
        <RunRow key={run.id} run={run} />
      ))}
    </div>
  )
}
