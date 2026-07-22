import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Clock, User, TrendUp, TrendDown, Trophy, NotePencil, Lightbulb } from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import { computeHealthGrade, type CampaignBenchmark } from '@/lib/campaignHealthGrade'
import { buildCampaignInsights } from '@/lib/campaignInsights'
import type { DbCampaign, DbCampaignEvent, DbCampaignRecipient } from '@/types/database'

interface CampaignSummaryCardProps {
  campaign: DbCampaign
  recipients: DbCampaignRecipient[]
  variantStats: Record<number, { sent: number; opened: number; clicked: number }> | null
  failedByKind: Record<string, number>
  isAdmin: boolean
}

interface BestSendHour {
  best_hour: number | null
  reply_rate: number | null
  sample_size: number | null
}

function formatDuration(startedAt: string | null, completedAt: string | null): string {
  if (!startedAt || !completedAt) return '—'
  const ms = new Date(completedAt).getTime() - new Date(startedAt).getTime()
  if (ms <= 0) return '—'
  const totalMinutes = Math.round(ms / 60000)
  const days = Math.floor(totalMinutes / 1440)
  const hours = Math.floor((totalMinutes % 1440) / 60)
  const minutes = totalMinutes % 60
  if (days > 0) return `${days} dia${days > 1 ? 's' : ''}${hours > 0 ? ` e ${hours}h` : ''}`
  if (hours > 0) return `${hours}h${minutes > 0 ? `${minutes}min` : ''}`
  return `${minutes}min`
}

const GRADE_COLORS: Record<string, string> = {
  A: 'bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-400 border-green-200 dark:border-green-900',
  B: 'bg-brand-blue/10 text-brand-blue border-brand-blue/30',
  C: 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400 border-amber-200 dark:border-amber-900',
  D: 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400 border-red-200 dark:border-red-900',
}

export function CampaignSummaryCard({ campaign, recipients, variantStats, failedByKind, isAdmin }: CampaignSummaryCardProps) {
  const qc = useQueryClient()
  const [notesDraft, setNotesDraft] = useState(campaign.notes ?? '')
  const [notesDirty, setNotesDirty] = useState(false)

  const isConcluded = campaign.status === 'concluida'

  // Todos os hooks abaixo são chamados incondicionalmente (regra de hooks) —
  // `enabled` controla a rede, não a chamada do hook em si.
  const { data: benchmark } = useQuery<CampaignBenchmark>({
    queryKey: ['campaign-benchmark', campaign.id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('campaign_benchmark', { p_campaign_id: campaign.id })
      if (error) throw error
      return data as CampaignBenchmark
    },
    enabled: isConcluded,
  })

  const { data: starterProfile } = useQuery<{ id: string; name: string } | null>({
    queryKey: ['profile-name', campaign.started_by],
    queryFn: async () => {
      const { data } = await supabase.from('profiles').select('id, name').eq('id', campaign.started_by!).single()
      return data ?? null
    },
    enabled: isConcluded && !!campaign.started_by,
  })

  const { data: bestHour } = useQuery<BestSendHour>({
    queryKey: ['channel-best-send-hour', campaign.channel],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('channel_best_send_hour', { p_channel: campaign.channel })
      if (error) throw error
      return data as BestSendHour
    },
    enabled: isConcluded && campaign.channel === 'whatsapp',
  })

  const { data: campaignEvents } = useQuery<DbCampaignEvent[]>({
    queryKey: ['campaign-events', campaign.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaign_events')
        .select('*')
        .eq('campaign_id', campaign.id)
        .order('created_at', { ascending: false })
        .limit(200)
      if (error) throw error
      return (data ?? []) as DbCampaignEvent[]
    },
    enabled: isConcluded,
  })

  const saveNotesMutation = useMutation({
    mutationFn: async (notes: string) => {
      const { error } = await supabase.from('campaigns').update({ notes }).eq('id', campaign.id)
      if (error) throw error
    },
    onSuccess: (_data, notes) => {
      setNotesDirty(false)
      qc.setQueryData<DbCampaign>(['campaign', campaign.id], old => old ? { ...old, notes } : old)
    },
  })

  if (!isConcluded) return null

  const deliveryRate = campaign.total_recipients > 0 ? campaign.sent_count / campaign.total_recipients : 0
  const durationText = formatDuration(campaign.started_at, campaign.completed_at)
  const starterName = campaign.started_by ? (starterProfile?.name ?? '…') : 'Disparo automático'

  const showComparison = !!benchmark && (benchmark.sample_size ?? 0) >= 3
  const deliveryDiffPct = showComparison && benchmark!.avg_delivery_rate != null
    ? Math.round((deliveryRate - benchmark!.avg_delivery_rate) * 100)
    : null

  let engagementRate: number | null = null
  if (campaign.channel === 'email' && campaign.sent_count > 0) {
    engagementRate = campaign.open_count / campaign.sent_count
  } else if (campaign.channel === 'whatsapp' && campaign.sent_count > 0) {
    const repliedCount = recipients.filter(r => r.replied_at).length
    engagementRate = repliedCount / campaign.sent_count
  }

  const healthGrade = computeHealthGrade(campaign, campaignEvents ?? [], benchmark ?? null, engagementRate)
  const insights = buildCampaignInsights(campaign, benchmark ?? null, variantStats, failedByKind)

  return (
    <div className="bg-card border rounded-xl p-4 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Resumo da campanha</h3>
        <span className={`text-xs font-bold px-2 py-0.5 rounded-md border ${GRADE_COLORS[healthGrade]}`}>
          Nota {healthGrade}
        </span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
        <div className="flex items-center gap-2">
          <Clock size={14} className="text-muted-foreground" />
          <span>Duração: <strong>{durationText}</strong></span>
        </div>
        <div className="flex items-center gap-2">
          <User size={14} className="text-muted-foreground" />
          <span>Disparada por: <strong>{starterName}</strong></span>
        </div>
      </div>

      {showComparison && deliveryDiffPct !== null && (
        <div className="flex items-center gap-2 text-sm">
          {deliveryDiffPct >= 0 ? <TrendUp size={14} className="text-green-600" /> : <TrendDown size={14} className="text-destructive" />}
          <span>
            Taxa de entrega {Math.abs(deliveryDiffPct)}% {deliveryDiffPct >= 0 ? 'acima' : 'abaixo'} da média
            {benchmark?.rank && benchmark?.total_ranked && (
              <> — sua {benchmark.rank}ª melhor campanha de {campaign.channel === 'email' ? 'e-mail' : 'WhatsApp'} (de {benchmark.total_ranked})</>
            )}
          </span>
        </div>
      )}

      {campaign.channel === 'whatsapp' && bestHour?.best_hour != null && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Trophy size={14} />
          <span>Campanhas enviadas às {bestHour.best_hour}h têm {bestHour.reply_rate}% de taxa de resposta — considere esse horário na próxima.</span>
        </div>
      )}

      {insights.length > 0 && (
        <ul className="space-y-1">
          {insights.map((text, i) => (
            <li key={i} className="flex items-start gap-2 text-xs text-muted-foreground">
              <Lightbulb size={12} className="mt-0.5 flex-shrink-0" />
              <span>{text}</span>
            </li>
          ))}
        </ul>
      )}

      {isAdmin && (
        <div className="space-y-1.5 pt-2 border-t">
          <div className="flex items-center gap-2">
            <NotePencil size={13} className="text-muted-foreground" />
            <label htmlFor="campaign-notes" className="text-xs font-medium text-muted-foreground">Anotações</label>
          </div>
          <textarea
            id="campaign-notes"
            value={notesDraft}
            onChange={e => { setNotesDraft(e.target.value); setNotesDirty(true) }}
            placeholder="Registre aprendizados sobre essa campanha..."
            className="w-full text-sm border border-input rounded-lg px-3 py-2 bg-background resize-none"
            rows={2}
          />
          {notesDirty && (
            <button
              type="button"
              onClick={() => saveNotesMutation.mutate(notesDraft)}
              disabled={saveNotesMutation.isPending}
              className="text-xs font-medium text-brand-blue hover:underline disabled:opacity-50 print:hidden"
            >
              {saveNotesMutation.isPending ? 'Salvando...' : 'Salvar'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
