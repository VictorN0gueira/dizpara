import { useState, useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CheckCircle, XCircle, ArrowsClockwise, MinusCircle,
  CaretDown, CaretRight, Spinner, ArrowLeft, ArrowRight,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import type { FlowRun, FlowNodeLog } from './types'
import { FlowNodeIOPanel } from './FlowNodeIOPanel'

type Props = {
  flowId: string
  orgId: string
}

const PAGE_SIZE = 10

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit', month: '2-digit', year: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).format(new Date(iso))
}

function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—'
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function truncateId(id: string | null): string {
  if (!id) return 'Todos'
  return id.slice(0, 8) + '…'
}

const TRIGGERED_BY_LABELS: Record<string, string> = {
  manual: 'Manual',
  system: 'Auto',
  cron: 'Agendado',
  webhook: 'Webhook',
  api: 'API',
  trigger_lead_created: 'Novo Lead',
  trigger_lead_status_changed: 'Status Lead',
  trigger_tag_added: 'Tag Adicionada',
  trigger_message_received: 'Msg Recebida',
  trigger_form_submitted: 'Formulário',
  trigger_lead_in_group: 'Grupo',
  trigger_campaign_sent: 'Campanha',
  trigger_campaign_replied: 'Resp. Campanha',
  trigger_scheduled: 'Agendado',
  trigger_manual: 'Manual',
}

function StatusBadge({ status }: { status: FlowRun['status'] }) {
  const config: Record<string, { icon: React.ReactNode; label: string; cls: string }> = {
    running: {
      icon: <ArrowsClockwise size={12} className="animate-spin" />,
      label: 'Executando',
      cls: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-400',
    },
    success: {
      icon: <CheckCircle size={12} weight="fill" />,
      label: 'Sucesso',
      cls: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-400',
    },
    error: {
      icon: <XCircle size={12} weight="fill" />,
      label: 'Erro',
      cls: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-400',
    },
    skipped: {
      icon: <MinusCircle size={12} weight="fill" />,
      label: 'Ignorado',
      cls: 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400',
    },
    pending: {
      icon: <ArrowsClockwise size={12} className="animate-spin" />,
      label: 'Aguardando',
      cls: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-400',
    },
  }
  const { icon, label, cls } = config[status] ?? config.skipped
  return (
    <span className={`inline-flex items-center gap-1 text-[11px] font-medium px-1.5 py-0.5 rounded-full whitespace-nowrap ${cls}`}>
      {icon}
      {label}
    </span>
  )
}

function NodeStatusIcon({ status }: { status: FlowNodeLog['status'] }) {
  if (status === 'success') return <CheckCircle size={12} weight="fill" className="text-emerald-500 dark:text-emerald-400 shrink-0" />
  if (status === 'error') return <XCircle size={12} weight="fill" className="text-red-500 dark:text-red-400 shrink-0" />
  return <MinusCircle size={12} weight="fill" className="text-slate-400 dark:text-slate-500 shrink-0" />
}

function NodeLogRow({ node }: { node: FlowNodeLog }) {
  const [open, setOpen] = useState(false)
  const hasDetail = !!node.input || !!node.output || !!node.error

  return (
    <div className="border-b border-slate-100 dark:border-slate-800 last:border-0">
      <button
        type="button"
        onClick={() => hasDetail && setOpen(v => !v)}
        disabled={!hasDetail}
        className={`w-full flex items-start gap-2 py-1 text-xs text-left transition-colors ${hasDetail ? 'hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer' : 'cursor-default'}`}
      >
        <NodeStatusIcon status={node.status} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400 truncate max-w-[120px]">{node.node_id}</span>
            <span className="text-slate-400 dark:text-slate-500 text-[10px]">{node.type}</span>
            <span className="text-slate-400 dark:text-slate-500 text-[10px] ml-auto">{formatDuration(node.duration_ms)}</span>
            {hasDetail && (
              open
                ? <CaretDown size={9} weight="bold" className="text-slate-400 dark:text-slate-500 shrink-0" />
                : <CaretRight size={9} weight="bold" className="text-slate-400 dark:text-slate-500 shrink-0" />
            )}
          </div>
        </div>
      </button>
      {open && (
        <div className="pb-2 pl-5 pr-1">
          <FlowNodeIOPanel node={node} />
        </div>
      )}
    </div>
  )
}

function RunRow({ run }: { run: FlowRun }) {
  const [expanded, setExpanded] = useState(false)
  const hasNodes = run.nodes_log && run.nodes_log.length > 0

  return (
    <div className="border-b border-slate-100 dark:border-slate-800 last:border-0">
      <div className="flex items-center gap-2 py-2 text-xs min-w-0">
        {/* Status */}
        <div className="w-[88px] shrink-0">
          <StatusBadge status={run.status} />
        </div>

        {/* Lead */}
        <div className="w-[68px] shrink-0 text-slate-600 dark:text-slate-300 font-mono text-[10px]" title={run.lead_id ?? undefined}>
          {truncateId(run.lead_id)}
        </div>

        {/* Triggered by */}
        <div className="w-[72px] shrink-0 text-slate-500 dark:text-slate-400 text-[10px] truncate">
          {TRIGGERED_BY_LABELS[run.triggered_by] ?? run.triggered_by}
        </div>

        {/* Started at — hide on very narrow */}
        <div className="flex-1 min-w-0 text-slate-500 dark:text-slate-400 text-[10px] truncate hidden xs:block">
          {formatDate(run.started_at)}
        </div>

        {/* Duration */}
        <div className="w-12 shrink-0 text-right text-slate-500 dark:text-slate-400 text-[10px]">
          {formatDuration(run.duration_ms)}
        </div>

        {/* Expand toggle */}
        <button
          onClick={() => setExpanded(v => !v)}
          disabled={!hasNodes}
          className="w-5 h-5 flex items-center justify-center text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300 disabled:opacity-30 transition-colors shrink-0"
          title={hasNodes ? 'Ver detalhes' : 'Sem logs'}
        >
          {expanded
            ? <CaretDown size={11} weight="bold" />
            : <CaretRight size={11} weight="bold" />
          }
        </button>
      </div>

      {/* Initiaded at — visible on very narrow as second line */}
      <div className="pb-1 pl-0 text-[10px] text-slate-400 dark:text-slate-500 xs:hidden">
        {formatDate(run.started_at)}
      </div>

      {/* Error message on run level */}
      {run.error_msg && !expanded && (
        <div className="pb-1.5 pl-1 text-[10px] text-red-500 dark:text-red-400 break-words">{run.error_msg}</div>
      )}

      {/* Expanded nodes log */}
      {expanded && hasNodes && (
        <div className="mb-2 ml-1 bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-700 rounded-lg px-2.5 py-1">
          <p className="text-[10px] font-medium text-slate-400 dark:text-slate-500 mb-0.5 pt-0.5">Nodes executados</p>
          {run.nodes_log.map((node, i) => (
            <NodeLogRow key={`${node.node_id}-${i}`} node={node} />
          ))}
        </div>
      )}
    </div>
  )
}

export default function FlowRunsLog({ flowId, orgId }: Props) {
  const queryClient = useQueryClient()
  const [page, setPage] = useState(0)

  const { data: runs = [], isLoading } = useQuery({
    queryKey: ['flow-runs', flowId, orgId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('flow_automation_runs')
        .select('*')
        .eq('flow_id', flowId)
        .eq('org_id', orgId)
        .order('started_at', { ascending: false })
        .limit(200)
      if (error) throw error
      return (data ?? []) as unknown as FlowRun[]
    },
    staleTime: 10_000,
  })

  // Listen to both INSERT (new runs) and UPDATE (status changes: running → success/error)
  useEffect(() => {
    const channel = supabase
      .channel(`flow-runs-${orgId}-${flowId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'flow_automation_runs',
        filter: `flow_id=eq.${flowId}`,
      }, () => queryClient.invalidateQueries({ queryKey: ['flow-runs', flowId, orgId] }))
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [flowId, orgId, queryClient])

  // Reset to first page when data changes
  useEffect(() => { setPage(0) }, [flowId])

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 py-4 text-slate-400 dark:text-slate-500 text-sm">
        <Spinner size={14} className="animate-spin" />
        Carregando histórico…
      </div>
    )
  }

  if (runs.length === 0) {
    return (
      <div className="py-5 text-center text-sm text-slate-400 dark:text-slate-500">
        Nenhuma execução ainda
      </div>
    )
  }

  const totalPages = Math.ceil(runs.length / PAGE_SIZE)
  const pageRuns = runs.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)

  return (
    <div className="flex flex-col gap-0">
      {/* Info row */}
      <div className="flex items-center justify-between mb-1.5">
        <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
          {runs.length} execuç{runs.length === 1 ? 'ão' : 'ões'} no total
        </p>
        {totalPages > 1 && (
          <p className="text-[11px] text-slate-400 dark:text-slate-500">
            Pág. {page + 1}/{totalPages}
          </p>
        )}
      </div>

      {/* Scrollable table wrapper */}
      <div className="overflow-x-auto rounded-lg border border-slate-100 dark:border-slate-700">
        {/* Table header */}
        <div className="flex items-center gap-2 text-[10px] font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wide bg-slate-50 dark:bg-slate-800/60 px-2 py-1.5 border-b border-slate-100 dark:border-slate-700 min-w-[360px]">
          <div className="w-[88px] shrink-0">Status</div>
          <div className="w-[68px] shrink-0">Lead</div>
          <div className="w-[72px] shrink-0">Disparado</div>
          <div className="flex-1">Iniciado em</div>
          <div className="w-12 shrink-0 text-right">Duração</div>
          <div className="w-5 shrink-0" />
        </div>

        <div className="px-2 min-w-[360px]">
          {pageRuns.map(run => (
            <RunRow key={run.id} run={run} />
          ))}
        </div>
      </div>

      {/* Pagination controls */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between mt-2">
          <button
            onClick={() => setPage(p => Math.max(0, p - 1))}
            disabled={page === 0}
            className="flex items-center gap-1 text-xs text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 disabled:opacity-30 disabled:cursor-not-allowed transition-colors px-2 py-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ArrowLeft size={12} />
            Anterior
          </button>

          <div className="flex items-center gap-1">
            {Array.from({ length: Math.min(totalPages, 5) }, (_, i) => {
              const pageIndex = totalPages <= 5
                ? i
                : page < 3
                  ? i
                  : page > totalPages - 4
                    ? totalPages - 5 + i
                    : page - 2 + i
              return (
                <button
                  key={pageIndex}
                  onClick={() => setPage(pageIndex)}
                  className={`w-6 h-6 text-[11px] rounded transition-colors ${
                    pageIndex === page
                      ? 'bg-slate-800 text-white font-medium dark:bg-slate-100 dark:text-slate-900'
                      : 'text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
                  }`}
                >
                  {pageIndex + 1}
                </button>
              )
            })}
          </div>

          <button
            onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
            disabled={page === totalPages - 1}
            className="flex items-center gap-1 text-xs text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 disabled:opacity-30 disabled:cursor-not-allowed transition-colors px-2 py-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Próximo
            <ArrowRight size={12} />
          </button>
        </div>
      )}
    </div>
  )
}
