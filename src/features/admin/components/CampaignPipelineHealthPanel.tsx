import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { CircleNotch, Warning, Clock, ListChecks, PaperPlaneTilt } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'

// Contrato exato de admin_campaign_pipeline_health() (migration 463).
interface CampaignPipelineHealth {
  scheduled_triggers_eligible: number
  scheduled_triggers_claimed: number
  flow_runs_pending_due: number
  flow_runs_running: number
  campaigns_due_next_batch: number
}

const REFETCH_INTERVAL_MS = 15_000

export function CampaignPipelineHealthPanel() {
  const queryClient = useQueryClient()

  const { data, isLoading, isError } = useQuery<CampaignPipelineHealth>({
    queryKey: ['admin-campaign-pipeline-health'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_campaign_pipeline_health' as never)
      if (error) throw error
      const row = Array.isArray(data) ? data[0] : data
      return row as CampaignPipelineHealth
    },
    refetchInterval: REFETCH_INTERVAL_MS,
  })

  // Ao vivo: qualquer mudança nas 3 tabelas envolvidas invalida a query pra
  // refletir sem esperar o próximo poll de 15s.
  useEffect(() => {
    const channel = supabase
      .channel('admin-campaign-pipeline-health')
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'flow_automation_runs' }, () => {
        queryClient.invalidateQueries({ queryKey: ['admin-campaign-pipeline-health'] })
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'triggers' }, () => {
        queryClient.invalidateQueries({ queryKey: ['admin-campaign-pipeline-health'] })
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'campaigns' }, () => {
        queryClient.invalidateQueries({ queryKey: ['admin-campaign-pipeline-health'] })
      })
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [queryClient])

  if (isLoading) {
    return (
      <div className="py-10 flex justify-center">
        <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
      </div>
    )
  }

  if (isError || !data) {
    return (
      <div className="py-8 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
        <Warning size={20} className="text-amber-500" />
        Não foi possível carregar a saúde do pipeline de campanhas.
      </div>
    )
  }

  return (
    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
      <div className="bg-card border rounded-2xl p-3">
        <p className="text-xs text-muted-foreground flex items-center gap-1"><Clock size={12} /> Gatilhos agendados elegíveis</p>
        <p className="text-xl font-bold tabular-nums">{data.scheduled_triggers_eligible}</p>
      </div>
      <div className="bg-card border rounded-2xl p-3">
        <p className="text-xs text-muted-foreground flex items-center gap-1"><ListChecks size={12} /> Gatilhos em processamento</p>
        <p className="text-xl font-bold tabular-nums">{data.scheduled_triggers_claimed}</p>
      </div>
      <div className="bg-card border rounded-2xl p-3">
        <p className="text-xs text-muted-foreground flex items-center gap-1"><Clock size={12} /> Fluxos pendentes vencidos</p>
        <p className="text-xl font-bold tabular-nums">{data.flow_runs_pending_due}</p>
      </div>
      <div className="bg-card border rounded-2xl p-3">
        <p className="text-xs text-muted-foreground flex items-center gap-1"><ListChecks size={12} /> Fluxos em execução</p>
        <p className="text-xl font-bold tabular-nums">{data.flow_runs_running}</p>
      </div>
      <div className="bg-card border rounded-2xl p-3">
        <p className="text-xs text-muted-foreground flex items-center gap-1"><PaperPlaneTilt size={12} /> Campanhas aguardando lote</p>
        <p className="text-xl font-bold tabular-nums">{data.campaigns_due_next_batch}</p>
      </div>
    </div>
  )
}
