import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ClockCounterClockwise, CaretDown, CaretUp } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { getCampaignEventMeta, EVENT_TONE_CLASSES } from '@/shared/lib/campaignEventMeta'
import type { DbCampaignEvent } from '@/shared/types/database'

const COLLAPSED_LIMIT = 10

interface CampaignTimelineProps {
  campaignId: string
}

export function CampaignTimeline({ campaignId }: CampaignTimelineProps) {
  const [expanded, setExpanded] = useState(false)

  const { data: events, isLoading } = useQuery<DbCampaignEvent[]>({
    queryKey: ['campaign-events', campaignId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaign_events')
        .select('*')
        .eq('campaign_id', campaignId)
        .order('created_at', { ascending: false })
        .limit(200)
      if (error) throw error
      return (data ?? []) as DbCampaignEvent[]
    },
  })

  if (isLoading || !events || events.length === 0) return null

  const visible = expanded ? events : events.slice(0, COLLAPSED_LIMIT)

  return (
    <div className="bg-card border rounded-xl p-4 space-y-3">
      <div className="flex items-center gap-2">
        <div className="w-7 h-7 rounded-lg bg-zinc-100 dark:bg-zinc-800/60 flex items-center justify-center flex-shrink-0">
          <ClockCounterClockwise size={14} className="text-zinc-600 dark:text-zinc-400" weight="fill" />
        </div>
        <h3 className="text-sm font-semibold">Histórico de eventos</h3>
        <span className="text-[11px] text-muted-foreground ml-auto">{events.length} evento{events.length !== 1 ? 's' : ''}</span>
      </div>

      <div id="campaign-timeline-events" className="space-y-1.5">
        {visible.map(evt => {
          const meta = getCampaignEventMeta(evt.event_type)
          const tone = EVENT_TONE_CLASSES[meta.tone]
          return (
            <div key={evt.id} className="flex items-start gap-2.5 px-2 py-1.5">
              <div className={`w-6 h-6 rounded-md ${tone.bg} ${tone.text} border ${tone.border} flex items-center justify-center flex-shrink-0`}>
                <meta.Icon size={12} weight="fill" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={`text-xs font-medium ${tone.text}`}>{meta.label}</span>
                  <span className="text-[10px] text-muted-foreground">
                    {new Date(evt.created_at).toLocaleString('pt-BR')}
                  </span>
                </div>
                {evt.message && (
                  <p className="text-[11px] text-muted-foreground mt-0.5">{evt.message}</p>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {events.length > COLLAPSED_LIMIT && (
        <button
          type="button"
          onClick={() => setExpanded(v => !v)}
          aria-expanded={expanded}
          aria-controls="campaign-timeline-events"
          className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors mx-auto"
        >
          {expanded ? <>Mostrar menos <CaretUp size={12} /></> : <>Mostrar todos ({events.length}) <CaretDown size={12} /></>}
        </button>
      )}
    </div>
  )
}
