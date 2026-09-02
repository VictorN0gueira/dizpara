import { useState, useEffect } from 'react'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  ClockCounterClockwise, CheckCircle, XCircle, CircleNotch, X,
  ArrowRight, MapPin, Trash,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { useOrg } from '@/app/providers/OrgContext'
import { invalidateLeads } from '@/shared/lib/invalidate'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import { ScheduledSearchReportModal } from './ScheduledSearchReportModal'
import type { DbScheduledSearch } from '@/shared/types/database'

function timeUntil(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now()
  if (ms <= 0) return 'a qualquer momento'
  const min = Math.round(ms / 60_000)
  if (min < 60) return `em ${min} min`
  const hr = Math.round(min / 60)
  if (hr < 24) return `em ${hr}h`
  const days = Math.round(hr / 24)
  return `em ${days}d`
}

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime()
  if (ms < 60_000) return 'agora'
  const min = Math.round(ms / 60_000)
  if (min < 60) return `${min} min atrás`
  const hr = Math.round(min / 60)
  if (hr < 24) return `${hr}h atrás`
  return new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
}

export function ScheduledSearchesSection() {
  const { org } = useOrg()
  const qc = useQueryClient()
  const [reportItem, setReportItem] = useState<DbScheduledSearch | null>(null)
  const { confirm, dialog } = useAlertDialog()

  const { data: items = [] } = useQuery<DbScheduledSearch[]>({
    queryKey: ['scheduled-searches', org?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from('scheduled_searches')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(50)
      return (data ?? []) as DbScheduledSearch[]
    },
    enabled: !!org?.id,
    refetchInterval: 30_000,
  })

  // Realtime: atualizações de status (running, completed, failed) chegam em tempo real
  useEffect(() => {
    if (!org?.id) return
    const channel = supabase
      .channel(`scheduled-searches-${org.id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'scheduled_searches', filter: `org_id=eq.${org.id}` },
        (payload) => {
          qc.invalidateQueries({ queryKey: ['scheduled-searches', org.id] })
          // Ao concluir uma busca agendada, novos leads foram inseridos no banco
          // pelo runner → invalida queries de leads para a UI refletir sem refresh
          const newRow = payload.new as Partial<DbScheduledSearch> | null
          if (payload.eventType === 'UPDATE' && newRow?.status === 'completed') {
            invalidateLeads(qc)
          }
        },
      )
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [org?.id, qc])

  const cancelMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('scheduled_searches')
        .update({ status: 'canceled' })
        .eq('id', id)
        .eq('status', 'pending')
      if (error) throw error
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['scheduled-searches'] })
      toast.success('Agendamento cancelado')
    },
    onError: () => toast.error('Erro ao cancelar agendamento'),
  })

  const dismissMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('scheduled_searches')
        .update({ viewed_at: new Date().toISOString() })
        .eq('id', id)
      if (error) throw error
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['scheduled-searches'] }),
  })

  // Filtra: mostra ativas + concluídas/falhas ainda não vistas
  const visible = items.filter(s =>
    s.status === 'pending' || s.status === 'running'
    || ((s.status === 'completed' || s.status === 'failed') && !s.viewed_at),
  )

  if (visible.length === 0) return null

  return (
    <>
      {dialog}
      <div className="rounded-2xl border bg-card overflow-hidden">
        <div className="px-5 py-3 border-b bg-muted/30 flex items-center justify-between">
          <p className="text-sm font-semibold flex items-center gap-2">
            <ClockCounterClockwise size={14} className="text-brand-blue" weight="fill" />
            Buscas agendadas
            <span className="text-xs text-muted-foreground font-normal">({visible.length})</span>
          </p>
        </div>
        <div className="divide-y">
          {visible.map(s => <Row
            key={s.id}
            item={s}
            onCancel={() => confirm({
              title: 'Cancelar busca agendada?',
              description: `A busca de "${s.query}" não será executada.`,
              confirmLabel: 'Cancelar agendamento',
              onConfirm: () => cancelMutation.mutate(s.id),
            })}
            onViewReport={() => setReportItem(s)}
            onDismiss={() => dismissMutation.mutate(s.id)}
          />)}
        </div>
      </div>

      {reportItem && (
        <ScheduledSearchReportModal
          item={reportItem}
          onClose={() => setReportItem(null)}
          onMarkViewed={() => {
            dismissMutation.mutate(reportItem.id)
            setReportItem(null)
          }}
        />
      )}
    </>
  )
}

function Row({ item, onCancel, onViewReport, onDismiss }: {
  item: DbScheduledSearch
  onCancel: () => void
  onViewReport: () => void
  onDismiss: () => void
}) {
  const isCompleted = item.status === 'completed'
  const isFailed = item.status === 'failed'
  const isRunning = item.status === 'running'
  const isPending = item.status === 'pending'

  const icon = isCompleted ? <CheckCircle size={15} weight="fill" className="text-green-600" />
    : isFailed ? <XCircle size={15} weight="fill" className="text-destructive" />
    : isRunning ? <CircleNotch size={15} className="animate-spin text-brand-cyan" />
    : <ClockCounterClockwise size={15} className="text-brand-blue" />

  const iconBg = isCompleted ? 'bg-green-100 dark:bg-green-950/40'
    : isFailed ? 'bg-destructive/10'
    : isRunning ? 'bg-brand-cyan/10'
    : 'bg-brand-blue/10'

  const subtitle = isCompleted ? `${item.inserted_count} lead${item.inserted_count !== 1 ? 's' : ''} capturado${item.inserted_count !== 1 ? 's' : ''}${item.skipped_count > 0 ? ` · ${item.skipped_count} duplicado${item.skipped_count !== 1 ? 's' : ''}` : ''}`
    : isFailed ? (item.error_msg ?? 'Falhou')
    : isRunning ? 'Rodando agora...'
    : `${timeUntil(item.scheduled_at)} · ${new Date(item.scheduled_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`

  return (
    <div className="px-5 py-3 flex items-center gap-3 hover:bg-muted/20 transition-colors">
      <div className={`w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 ${iconBg}`}>
        {icon}
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold truncate">
          {item.query}
          <span className="text-muted-foreground font-normal"> · </span>
          <span className="text-xs text-muted-foreground font-normal inline-flex items-center gap-0.5">
            <MapPin size={10} />{item.location}
          </span>
        </p>
        <p className={`text-xs mt-0.5 truncate ${isFailed ? 'text-destructive' : 'text-muted-foreground'}`}>
          {subtitle}
          {isCompleted && item.completed_at && (
            <span className="text-muted-foreground/60"> · {timeAgo(item.completed_at)}</span>
          )}
        </p>
      </div>
      <div className="flex items-center gap-1 flex-shrink-0">
        {isCompleted && (
          <button
            onClick={onViewReport}
            className="inline-flex items-center gap-1 text-xs font-semibold text-brand-blue hover:text-brand-navy transition-colors px-3 py-1.5 rounded-lg hover:bg-brand-blue/10"
          >
            Ver relatório <ArrowRight size={11} />
          </button>
        )}
        {(isCompleted || isFailed) && (
          <button
            onClick={onDismiss}
            className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            title="Dispensar"
          >
            <X size={13} />
          </button>
        )}
        {isPending && (
          <button
            onClick={onCancel}
            className="p-2 rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
            title="Cancelar"
          >
            <Trash size={13} />
          </button>
        )}
      </div>
    </div>
  )
}
