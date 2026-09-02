// src/components/campaigns/CampaignSchedulesList.tsx
//
// Conteúdo da aba "Recorrências" em Campaigns.tsx. Lista de campaign_schedules
// da org com toggle ativa/pausada, agregados, e link pra estatísticas.

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Repeat, Trash, ChartLineUp } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { supabase } from '@/shared/lib/supabase'
import { useOrg } from '@/app/providers/OrgContext'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import { describeRecurrence, type RecurrenceRule } from '@/shared/lib/recurrence'
import type { DbCampaignSchedule } from '@/shared/types/database'

function scheduleStatusLabel(s: DbCampaignSchedule): { label: string; classes: string } {
  if (!s.enabled) return { label: 'Encerrada', classes: 'bg-muted text-muted-foreground' }
  return { label: 'Ativa', classes: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' }
}

interface CampaignSchedulesListProps {
  orgId: string
}

export function CampaignSchedulesList({ orgId }: CampaignSchedulesListProps) {
  const queryClient = useQueryClient()
  const { confirm, dialog } = useAlertDialog()
  const { campaignSchedulesLimit } = useOrg()

  const { data: schedules, isLoading } = useQuery({
    queryKey: ['campaign-schedules', orgId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaign_schedules')
        .select('*')
        .eq('org_id', orgId)
        .order('created_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as DbCampaignSchedule[]
    },
  })

  async function toggleEnabled(schedule: DbCampaignSchedule) {
    const nextEnabled = !schedule.enabled
    queryClient.setQueryData<DbCampaignSchedule[]>(['campaign-schedules', orgId], (prev) =>
      prev?.map((s) => (s.id === schedule.id ? { ...s, enabled: nextEnabled } : s))
    )
    const { error } = await supabase
      .from('campaign_schedules')
      .update({ enabled: nextEnabled, disabled_reason: nextEnabled ? null : 'user' })
      .eq('id', schedule.id)

    if (error) {
      toast.error('Não foi possível atualizar a recorrência.')
      queryClient.invalidateQueries({ queryKey: ['campaign-schedules', orgId] })
      return
    }
    toast(nextEnabled ? 'Recorrência reativada.' : 'Recorrência pausada -- nenhum disparo até você reativar.')
  }

  function handleDelete(schedule: DbCampaignSchedule) {
    confirm({
      title: 'Excluir recorrência?',
      description: 'Excluir a recorrência não apaga as campanhas já disparadas -- só interrompe os próximos disparos.',
      confirmLabel: 'Excluir',
      variant: 'destructive',
      onConfirm: async () => {
        const { error } = await supabase.from('campaign_schedules').delete().eq('id', schedule.id)
        if (error) {
          toast.error('Não foi possível excluir a recorrência.')
          return
        }
        queryClient.invalidateQueries({ queryKey: ['campaign-schedules', orgId] })
        toast.success('Recorrência excluída.')
      },
    })
  }

  if (isLoading) {
    return <div className="py-12 text-center text-sm text-muted-foreground">Carregando recorrências…</div>
  }

  if (!schedules || schedules.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center">
        <Repeat size={40} className="text-muted-foreground" />
        <p className="font-medium">Nenhuma recorrência ativa</p>
        <p className="text-sm text-muted-foreground">Transforme uma campanha em recorrente na etapa Agendamento.</p>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      {dialog}
      <p className="text-xs text-muted-foreground">
        {schedules.filter((s) => s.enabled).length}/{campaignSchedulesLimit} do plano
      </p>
      {schedules.map((s) => {
        const status = scheduleStatusLabel(s)
        const rule: RecurrenceRule = {
          freq: s.freq, intervalN: s.interval_n, byWeekday: s.by_weekday ?? undefined,
          byMonthday: s.by_monthday ?? undefined, atTime: s.at_time,
        }
        return (
          <div key={s.id} className="rounded-2xl border border-border bg-card p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Repeat size={16} className="text-violet-500" />
                  <span className="font-medium">{s.name}</span>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${status.classes}`}>{status.label}</span>
                </div>
                <p className="mt-1 text-sm text-muted-foreground">{describeRecurrence(rule)}</p>
                {s.next_run_at && (
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Próximo: {new Date(s.next_run_at).toLocaleString('pt-BR')}
                  </p>
                )}
                {s.last_outcome && s.last_outcome !== 'created' && (
                  <p className="mt-1.5 text-xs text-amber-600 bg-amber-50 dark:bg-amber-900/20 rounded-md px-2 py-1 inline-block">
                    ⚠ Última ocorrência pulada -- {s.last_message}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => toggleEnabled(s)}
                  className={`rounded-full px-3 py-1 text-xs font-medium ${
                    s.enabled ? 'bg-emerald-500/10 text-emerald-600' : 'bg-muted text-muted-foreground'
                  }`}
                >
                  {s.enabled ? 'Ativa' : 'Pausada'}
                </button>
                <Link
                  to={`/campaigns/recorrencias/${s.id}`}
                  className="rounded-full p-1.5 hover:bg-muted"
                  title="Ver estatísticas"
                >
                  <ChartLineUp size={16} />
                </Link>
                <button type="button" onClick={() => handleDelete(s)} className="rounded-full p-1.5 hover:bg-destructive/10 text-destructive" title="Excluir">
                  <Trash size={16} />
                </button>
              </div>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {s.run_count} ocorrência(s) criada(s) · {s.skip_count} pulada(s)
            </p>
          </div>
        )
      })}
    </div>
  )
}
