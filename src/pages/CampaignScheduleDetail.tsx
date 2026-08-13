// src/pages/CampaignScheduleDetail.tsx
//
// Estatísticas de uma recorrência: agregados, tendência entre ocorrências,
// insights automáticos, tabela de ocorrências (com nota de saúde por
// ocorrência concluída) e um atalho "Disparar agora" que cria uma ocorrência
// extra fora do calendário normal.

import { useMemo, lazy, Suspense } from 'react'
import { useParams, Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Play } from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import { useAlertDialog } from '@/components/ui/alert-dialog'
import { toast } from 'sonner'
import { describeRecurrence, type RecurrenceRule } from '@/lib/recurrence'
import { buildScheduleInsights } from '@/lib/scheduleInsights'
import { computeHealthGrade, GRADE_COLORS, NEGATIVE_EVENT_TYPES } from '@/lib/campaignHealthGrade'
import { AudienceContractBanner } from '@/components/features/campaigns/AudienceContractBanner'
import type { DbCampaign, DbCampaignEvent, DbCampaignSchedule, DbCampaignScheduleRun } from '@/types/database'

const ScheduleTrendChart = lazy(() =>
  import('@/components/charts/LazyCampaignCharts').then((m) => ({ default: m.ScheduleTrendChart }))
)

export default function CampaignScheduleDetail() {
  const { id } = useParams<{ id: string }>()
  const { confirm, dialog } = useAlertDialog()

  const { data: schedule } = useQuery({
    queryKey: ['campaign-schedule', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('campaign_schedules').select('*').eq('id', id!).single()
      if (error) throw error
      return data as DbCampaignSchedule
    },
    enabled: Boolean(id),
  })

  // select('*') (em vez de uma lista fixa de colunas) de propósito: as linhas
  // de campaign-schedule-occurrences SÃO campanhas de verdade (a tabela
  // `campaigns`, filtrada por schedule_id), e computeHealthGrade exige um
  // DbCampaign completo -- listar manualmente as ~30 colunas do tipo seria
  // frágil (quebra silenciosamente quando DbCampaign ganha um campo novo) e
  // ainda exigiria um cast solto pra fechar o tipo.
  const { data: occurrences } = useQuery({
    queryKey: ['campaign-schedule-occurrences', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaigns')
        .select('*')
        .eq('schedule_id', id!)
        .order('occurrence_number', { ascending: false })
        .limit(200)
      if (error) throw error
      return (data ?? []) as DbCampaign[]
    },
    enabled: Boolean(id),
  })

  const occurrenceIds = useMemo(() => occurrences?.map((o) => o.id) ?? [], [occurrences])

  // Bulk, não N+1: um único select cobre os eventos negativos de todas as
  // ocorrências carregadas de uma vez, já filtrando por event_type no servidor
  // (só os tipos que de fato pesam na nota -- ver NEGATIVE_EVENT_TYPES em
  // campaignHealthGrade.ts). Evita 200 queries de campaign_events (uma por
  // ocorrência) só pra decidir a nota da tabela.
  const { data: negativeEventsByOccurrence } = useQuery({
    queryKey: ['campaign-schedule-occurrence-events', id, occurrenceIds],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaign_events')
        .select('*')
        .in('campaign_id', occurrenceIds)
        .in('event_type', [...NEGATIVE_EVENT_TYPES])
      if (error) throw error
      const byOccurrence = new Map<string, DbCampaignEvent[]>()
      for (const event of (data ?? []) as DbCampaignEvent[]) {
        const list = byOccurrence.get(event.campaign_id) ?? []
        list.push(event)
        byOccurrence.set(event.campaign_id, list)
      }
      return byOccurrence
    },
    enabled: occurrenceIds.length > 0,
  })

  const { data: runs } = useQuery({
    queryKey: ['campaign-schedule-runs', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaign_schedule_runs')
        .select('*')
        .eq('schedule_id', id!)
        .order('ran_at', { ascending: false })
        .limit(200)
      if (error) throw error
      return (data ?? []) as DbCampaignScheduleRun[]
    },
    enabled: Boolean(id),
  })

  const totals = useMemo(() => {
    if (!occurrences) return null
    const sent = occurrences.reduce((s, o) => s + o.sent_count, 0)
    const failed = occurrences.reduce((s, o) => s + o.failed_count, 0)
    const total = sent + failed
    return { sent, failed, deliveryRate: total > 0 ? (sent / total) * 100 : 0, count: occurrences.length }
  }, [occurrences])

  const trendData = useMemo(() => {
    if (!occurrences) return []
    return [...occurrences]
      .sort((a, b) => (a.occurrence_number ?? 0) - (b.occurrence_number ?? 0))
      .map((o) => ({
        date: new Date(o.created_at).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }),
        enviados: o.sent_count,
        falhas: o.failed_count,
        taxaEntrega: o.sent_count + o.failed_count > 0 ? (o.sent_count / (o.sent_count + o.failed_count)) * 100 : 0,
      }))
  }, [occurrences])

  const insights = useMemo(() => {
    if (!occurrences) return []
    return buildScheduleInsights(
      occurrences.map((o) => ({
        occurrence_number: o.occurrence_number ?? 0,
        sent_count: o.sent_count,
        failed_count: o.failed_count,
        total_recipients: o.total_recipients,
        created_at: o.created_at,
      }))
    )
  }, [occurrences])

  function handleFireNow() {
    if (!schedule) return
    confirm({
      title: 'Disparar agora?',
      description: `Isso cria uma campanha extra fora do calendário normal. O próximo disparo automático continua em ${
        schedule.next_run_at ? new Date(schedule.next_run_at).toLocaleDateString('pt-BR') : '—'
      }.`,
      confirmLabel: 'Disparar agora',
      onConfirm: async () => {
        // ATENÇÃO (achado real ao implementar esta página): a RPC
        // create_campaign_schedule_occurrence (migration 451) é
        // REVOKE ALL FROM authenticated/anon -- só service_role executa.
        // Chamar supabase.rpc diretamente do browser aqui retorna
        // "permission denied for function" até existir uma Edge Function que
        // valide dono/permissão do schedule e chame a RPC com a service key.
        // Criar essa function é fora do escopo desta tarefa (só a página) --
        // fica registrado aqui pra não ser confundido com "funcionando" numa
        // verificação ao vivo futura.
        const { data, error } = await supabase.rpc('create_campaign_schedule_occurrence', {
          p_schedule_id: schedule.id,
          p_due_at: new Date().toISOString(),
        })
        if (error || data?.outcome !== 'created') {
          toast.error(data?.message ?? error?.message ?? 'Não foi possível disparar agora.')
          return
        }
        toast.success('Ocorrência criada -- deve começar a disparar em até 1 minuto.')
      },
    })
  }

  if (!schedule) {
    return <div className="py-16 text-center text-sm text-muted-foreground">Carregando…</div>
  }

  const rule: RecurrenceRule = {
    freq: schedule.freq, intervalN: schedule.interval_n, byWeekday: schedule.by_weekday ?? undefined,
    byMonthday: schedule.by_monthday ?? undefined, atTime: schedule.at_time,
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
      {dialog}
      <div className="print:hidden">
        <Link to="/campaigns?view=recorrencias" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft size={16} /> Campanhas · Recorrências
        </Link>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{schedule.name}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{describeRecurrence(rule)}</p>
        </div>
        <button
          type="button"
          onClick={handleFireNow}
          className="print:hidden inline-flex items-center gap-1.5 rounded-lg border border-violet-500 bg-violet-500/10 px-3 py-1.5 text-sm font-medium text-violet-700 dark:text-violet-300"
        >
          <Play size={14} weight="fill" /> Disparar agora
        </button>
      </div>

      {totals && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="rounded-xl border border-border bg-card p-3">
            <p className="text-xs text-muted-foreground">Ocorrências</p>
            <p className="text-lg font-semibold">{totals.count}</p>
          </div>
          <div className="rounded-xl border border-border bg-card p-3">
            <p className="text-xs text-muted-foreground">Enviados</p>
            <p className="text-lg font-semibold">{totals.sent}</p>
          </div>
          <div className="rounded-xl border border-border bg-card p-3">
            <p className="text-xs text-muted-foreground">Falhas</p>
            <p className="text-lg font-semibold">{totals.failed}</p>
          </div>
          <div className="rounded-xl border border-border bg-card p-3">
            <p className="text-xs text-muted-foreground">Taxa de entrega média</p>
            <p className="text-lg font-semibold">{totals.deliveryRate.toFixed(0)}%</p>
          </div>
        </div>
      )}

      <div className="rounded-xl border border-border bg-card p-4">
        <Suspense fallback={<div className="h-[280px]" />}>
          <ScheduleTrendChart data={trendData} />
        </Suspense>
      </div>

      {insights.length > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3.5 space-y-1">
          {insights.map((text, i) => (
            <p key={i} className="text-sm text-amber-700 dark:text-amber-300">💡 {text}</p>
          ))}
        </div>
      )}

      <div className="rounded-xl border border-border bg-card p-4">
        <h2 className="mb-3 font-medium">Ocorrências</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th className="pb-2">#</th><th>Data</th><th>Status</th><th>Dest.</th><th>Enviados</th><th>Falhas</th><th>Entrega</th><th>Nota</th><th></th>
              </tr>
            </thead>
            <tbody>
              {occurrences?.map((o) => {
                const rate = o.sent_count + o.failed_count > 0 ? (o.sent_count / (o.sent_count + o.failed_count)) * 100 : 0
                // computeHealthGrade (src/lib/campaignHealthGrade.ts) exige o
                // DbCampaign inteiro + eventos negativos da ocorrência +
                // benchmark + taxa de engajamento -- bem mais que o
                // `{ deliveryRate }` de um placeholder mínimo. `o` já É um
                // DbCampaign completo (select('*') acima); benchmark fica
                // null (não existe um "benchmark de ocorrência de
                // recorrência" -- o parâmetro já é prefixado `_benchmark` e
                // não é lido pela função hoje); engagementRate segue a mesma
                // regra do CampaignSummaryCard: e-mail tem taxa de abertura
                // pronta em bulk (open_count/sent_count), mas WhatsApp
                // exigiria carregar recipients por ocorrência (N+1) só pra
                // calcular taxa de resposta -- fica null (neutro pra nota,
                // não penaliza, mesmo efeito de "sem dado").
                const engagementRate = o.channel === 'email' && o.sent_count > 0 ? o.open_count / o.sent_count : null
                const grade = o.status === 'concluida'
                  ? computeHealthGrade(o, negativeEventsByOccurrence?.get(o.id) ?? [], null, engagementRate)
                  : null
                return (
                  <tr key={o.id} className="border-t border-border">
                    <td className="py-2">{o.occurrence_number}</td>
                    <td>{new Date(o.created_at).toLocaleDateString('pt-BR')}</td>
                    <td>{o.status}</td>
                    <td>{o.total_recipients}</td>
                    <td>{o.sent_count}</td>
                    <td>{o.failed_count}</td>
                    <td className={rate >= 90 ? 'text-emerald-600' : rate >= 70 ? 'text-amber-600' : 'text-destructive'}>{rate.toFixed(0)}%</td>
                    <td>
                      {grade && (
                        <span className={`text-xs font-bold px-2 py-0.5 rounded-md border ${GRADE_COLORS[grade]}`}>
                          {grade}
                        </span>
                      )}
                    </td>
                    <td><Link to={`/campaigns/${o.id}`} className="text-primary hover:underline">Ver →</Link></td>
                  </tr>
                )
              })}
              {runs?.filter((r) => r.outcome !== 'created').map((r) => (
                <tr key={r.id} className="border-t border-border text-muted-foreground">
                  <td className="py-2">{r.occurrence_number ?? '—'}</td>
                  <td>{new Date(r.due_at).toLocaleDateString('pt-BR')}</td>
                  <td colSpan={6}>Pulada -- {r.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <AudienceContractBanner
        mode={schedule.audience_kind === 'lead_group' ? 'groups' : schedule.audience_kind === 'manual' ? 'leads' : schedule.audience_kind}
        count={schedule.audience_lead_ids?.length ?? 0}
      />
    </div>
  )
}
