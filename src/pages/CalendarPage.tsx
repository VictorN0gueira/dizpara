import { useState, useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  CaretLeft,
  CaretRight,
  EnvelopeSimple,
  WhatsappLogo,
  CalendarBlank,
  MegaphoneSimple,
  CheckCircle,
  Clock,
  ArrowClockwise,
  XCircle,
  Plus,
} from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import { useOrg } from '@/contexts/OrgContext'
import { Button } from '@/components/ui/button'
import { CampaignCreateModal } from '@/components/features/campaigns/CampaignCreateModal'
import type { CampaignPrefill } from '@/components/features/campaigns/CampaignCreateModal'
import type { CampaignChannel, CampaignStatus } from '@/types/database'

interface CalendarCampaign {
  id: string
  name: string
  channel: CampaignChannel
  status: CampaignStatus
  scheduled_at: string | null
  created_at: string
  sent_count: number
  total_recipients: number
}

const MONTHS_PT = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
]
const DAYS_PT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']

const STATUS_META: Record<CampaignStatus, { label: string; icon: React.ReactNode; color: string; bg: string }> = {
  rascunho:     { label: 'Rascunho',  icon: <Clock size={11} />,       color: 'text-muted-foreground', bg: 'bg-muted/60' },
  agendada:     { label: 'Agendada',  icon: <CalendarBlank size={11} />, color: 'text-amber-600',        bg: 'bg-amber-50 dark:bg-amber-950/30' },
  enviando:     { label: 'Enviando',  icon: <ArrowClockwise size={11} className="animate-spin" />, color: 'text-brand-cyan', bg: 'bg-brand-cyan/10' },
  concluida:    { label: 'Concluída', icon: <CheckCircle size={11} />, color: 'text-green-600',        bg: 'bg-green-50 dark:bg-green-950/30' },
  pausada:      { label: 'Pausada',   icon: <Clock size={11} />,       color: 'text-amber-600',        bg: 'bg-amber-50/60' },
  erro:         { label: 'Erro',      icon: <XCircle size={11} />,     color: 'text-destructive',      bg: 'bg-destructive/8' },
}

function campaignDate(c: CalendarCampaign): string {
  const d = c.scheduled_at ? new Date(c.scheduled_at) : new Date(c.created_at)
  // Usar hora local (BRT) — toISOString() retorna UTC e pode colocar a campanha no dia errado
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function buildGrid(year: number, month: number): (Date | null)[] {
  const first = new Date(year, month, 1)
  const last = new Date(year, month + 1, 0)
  const startDow = first.getDay() // 0=Sun
  const days: (Date | null)[] = []
  for (let i = 0; i < startDow; i++) days.push(null)
  for (let d = 1; d <= last.getDate(); d++) days.push(new Date(year, month, d))
  // pad to full weeks
  while (days.length % 7 !== 0) days.push(null)
  return days
}

export default function CalendarPage() {
  const { org } = useOrg()
  const qc = useQueryClient()
  const today = new Date()
  const [year, setYear] = useState(today.getFullYear())
  const [month, setMonth] = useState(today.getMonth())
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  const [createPrefill, setCreatePrefill] = useState<CampaignPrefill | undefined>()

  const { data: campaigns = [], isLoading } = useQuery<CalendarCampaign[]>({
    queryKey: ['campaigns-calendar', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaigns')
        .select('id, name, channel, status, scheduled_at, created_at, sent_count, total_recipients')
        .eq('org_id', org!.id)
        .order('created_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as CalendarCampaign[]
    },
    enabled: !!org?.id,
  })

  const byDate = useMemo(() => {
    const map = new Map<string, CalendarCampaign[]>()
    campaigns.forEach(c => {
      const key = campaignDate(c)
      const arr = map.get(key) ?? []
      map.set(key, [...arr, c])
    })
    return map
  }, [campaigns])

  const grid = useMemo(() => buildGrid(year, month), [year, month])

  function prevMonth() {
    if (month === 0) { setMonth(11); setYear(y => y - 1) }
    else setMonth(m => m - 1)
  }
  function nextMonth() {
    if (month === 11) { setMonth(0); setYear(y => y + 1) }
    else setMonth(m => m + 1)
  }
  function goToday() { setYear(today.getFullYear()); setMonth(today.getMonth()) }

  const todayStr = today.toISOString().slice(0, 10)
  const selectedCampaigns = selectedDate ? (byDate.get(selectedDate) ?? []) : []

  // Total campaigns this month (last day via Date arithmetic, works for Feb/Apr/Jun/Sep/Nov)
  const monthStart = `${year}-${String(month + 1).padStart(2, '0')}-01`
  const lastDay = new Date(year, month + 1, 0).getDate()
  const monthEnd = `${year}-${String(month + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`
  const monthCampaigns = campaigns.filter(c => {
    const d = campaignDate(c)
    return d >= monthStart && d <= monthEnd
  })

  return (
    <div className="flex gap-5 h-[calc(100vh-88px)] min-h-0">

      {/* ── Main calendar ── */}
      <div className={`flex flex-col min-w-0 space-y-4 transition-all duration-300 ${selectedDate ? 'flex-1' : 'w-full'}`}>

        {/* Header */}
        <div className="flex items-center justify-between flex-shrink-0">
          <div>
            <h2 className="text-2xl font-bold tracking-tight">Calendário</h2>
            <p className="text-sm text-muted-foreground mt-0.5">
              {monthCampaigns.length} campanha{monthCampaigns.length !== 1 ? 's' : ''} em {MONTHS_PT[month]} {year}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={goToday}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg border hover:bg-muted transition-colors"
            >
              Hoje
            </button>
            <div className="flex items-center gap-1 bg-muted rounded-xl p-1">
              <button
                onClick={prevMonth}
                className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-background hover:shadow-sm transition-all"
              >
                <CaretLeft size={14} weight="bold" />
              </button>
              <span className="text-sm font-bold px-3 min-w-[140px] text-center">
                {MONTHS_PT[month]} {year}
              </span>
              <button
                onClick={nextMonth}
                className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-background hover:shadow-sm transition-all"
              >
                <CaretRight size={14} weight="bold" />
              </button>
            </div>
          </div>
        </div>

        {/* Calendar grid */}
        <div className="flex-1 flex flex-col min-h-0 rounded-2xl border bg-card shadow-sm overflow-hidden">

          {/* Weekday headers */}
          <div className="grid grid-cols-7 border-b flex-shrink-0">
            {DAYS_PT.map(d => (
              <div key={d} className="py-2.5 text-center text-[11px] font-black text-muted-foreground uppercase tracking-widest">
                {d}
              </div>
            ))}
          </div>

          {/* Days */}
          {isLoading ? (
            <div className="flex-1 flex items-center justify-center">
              <div className="w-8 h-8 border-2 border-brand-blue border-t-transparent rounded-full animate-spin" />
            </div>
          ) : (
            <div className="flex-1 grid grid-cols-7 min-h-0" style={{ gridAutoRows: '1fr' }}>
              {grid.map((day, i) => {
                if (!day) {
                  return <div key={`empty-${i}`} className="border-r border-b last:border-r-0 bg-muted/10" />
                }

                const dateStr = day.toISOString().slice(0, 10)
                const dayCampaigns = byDate.get(dateStr) ?? []
                const isToday = dateStr === todayStr
                const isSelected = dateStr === selectedDate
                const isCurrentMonth = day.getMonth() === month
                const MAX_CHIPS = 2

                return (
                  <div
                    key={dateStr}
                    onClick={() => setSelectedDate(isSelected ? null : dateStr)}
                    className={[
                      'border-r border-b last:border-r-0 p-1.5 flex flex-col gap-1 cursor-pointer transition-all',
                      isSelected ? 'bg-brand-blue/5 ring-1 ring-inset ring-brand-blue/30' : 'hover:bg-muted/30',
                      !isCurrentMonth ? 'opacity-40' : '',
                    ].join(' ')}
                  >
                    {/* Day number */}
                    <div className="flex items-center justify-between">
                      <span className={[
                        'w-6 h-6 flex items-center justify-center rounded-full text-xs font-bold flex-shrink-0',
                        isToday
                          ? 'text-white font-black'
                          : isSelected
                            ? 'text-brand-blue'
                            : 'text-foreground',
                      ].join(' ')}
                        style={isToday ? { background: 'linear-gradient(135deg, #008BFE, #09C0E0)' } : undefined}
                      >
                        {day.getDate()}
                      </span>

                      {dayCampaigns.length > 0 && (
                        <span className="text-[9px] font-black text-muted-foreground">
                          {dayCampaigns.length > MAX_CHIPS ? `+${dayCampaigns.length - MAX_CHIPS}` : ''}
                        </span>
                      )}
                    </div>

                    {/* Campaign chips */}
                    <div className="flex flex-col gap-0.5 overflow-hidden">
                      {dayCampaigns.slice(0, MAX_CHIPS).map(c => (
                        <div
                          key={c.id}
                          className={[
                            'flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold truncate',
                            c.channel === 'email'
                              ? 'bg-brand-blue/10 text-brand-blue'
                              : 'bg-green-100 dark:bg-green-950/40 text-green-700 dark:text-green-400',
                          ].join(' ')}
                        >
                          {c.channel === 'email'
                            ? <EnvelopeSimple size={9} weight="fill" className="flex-shrink-0" />
                            : <WhatsappLogo size={9} weight="fill" className="flex-shrink-0" />
                          }
                          <span className="truncate">{c.name}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* ── Side panel — only when date selected ── */}
      {selectedDate && (
        <div className="w-72 flex-shrink-0 flex flex-col animate-fade-in">
          <div className="flex flex-col h-full rounded-2xl border bg-card overflow-hidden">
            {/* Panel header */}
            <div className="px-5 py-4 border-b flex-shrink-0">
              <div className="flex items-center justify-between">
                <div>
                  <p className="font-semibold text-sm capitalize">
                    {new Date(selectedDate + 'T12:00:00').toLocaleDateString('pt-BR', {
                      weekday: 'long', day: 'numeric', month: 'long',
                    })}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {selectedCampaigns.length} campanha{selectedCampaigns.length !== 1 ? 's' : ''}
                  </p>
                </div>
                <button
                  onClick={() => setSelectedDate(null)}
                  className="w-7 h-7 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                >
                  <Plus size={14} className="rotate-45" />
                </button>
              </div>
            </div>

            {/* Campaigns list */}
            <div className="flex-1 overflow-y-auto p-3 space-y-2 scrollbar-thin">
              {selectedCampaigns.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full py-10 text-center">
                  <div className="w-12 h-12 rounded-2xl bg-muted flex items-center justify-center mb-3">
                    <MegaphoneSimple size={20} className="text-muted-foreground opacity-40" />
                  </div>
                  <p className="text-sm text-muted-foreground font-medium">Nenhuma campanha</p>
                  <p className="text-[11px] text-muted-foreground/60 mt-1">neste dia</p>
                </div>
              ) : (
                selectedCampaigns.map(c => {
                  const sm = STATUS_META[c.status]
                  const isEmail = c.channel === 'email'
                  const rate = c.total_recipients > 0
                    ? Math.round((c.sent_count / c.total_recipients) * 100)
                    : null

                  return (
                    <Link key={c.id} to={`/campaigns/${c.id}`}>
                      <div className="p-3 rounded-xl border hover:border-border hover:bg-muted/30 transition-all group cursor-pointer">
                        <div className="flex items-start gap-2.5">
                          <div className={[
                            'w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 mt-0.5',
                            isEmail ? 'bg-brand-blue/10' : 'bg-green-100 dark:bg-green-950/40',
                          ].join(' ')}>
                            {isEmail
                              ? <EnvelopeSimple size={14} className="text-brand-blue" weight="fill" />
                              : <WhatsappLogo size={14} className="text-green-600" weight="fill" />
                            }
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-semibold truncate group-hover:text-brand-blue transition-colors">
                              {c.name}
                            </p>
                            <span className={`flex items-center gap-1 text-[10px] font-medium mt-0.5 ${sm.color}`}>
                              {sm.icon} {sm.label}
                            </span>

                            {c.total_recipients > 0 && (
                              <div className="mt-2">
                                <div className="flex items-center justify-between mb-1">
                                  <span className="text-[10px] text-muted-foreground">
                                    {c.sent_count}/{c.total_recipients}
                                  </span>
                                  {rate !== null && (
                                    <span className="text-[10px] font-bold text-green-600">{rate}%</span>
                                  )}
                                </div>
                                <div className="h-1 bg-muted rounded-full overflow-hidden">
                                  <div
                                    className="h-full rounded-full"
                                    style={{
                                      width: `${rate ?? 0}%`,
                                      background: rate === 100 ? '#22c55e' : '#008BFE',
                                    }}
                                  />
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    </Link>
                  )
                })
              )}
            </div>

            {/* Footer */}
            <div className="p-3 border-t flex-shrink-0">
              <Button
                size="sm"
                className="w-full"
                onClick={() => {
                  setCreatePrefill(selectedDate ? { scheduled_at: `${selectedDate}T09:00` } : undefined)
                  setShowCreate(true)
                }}
              >
                <Plus size={14} weight="bold" />
                Nova campanha
              </Button>
            </div>
          </div>
        </div>
      )}

      {showCreate && (
        <CampaignCreateModal
          onClose={() => { setShowCreate(false); setCreatePrefill(undefined) }}
          onSuccess={() => {
            setShowCreate(false)
            setCreatePrefill(undefined)
            qc.invalidateQueries({ queryKey: ['campaigns-calendar'] })
          }}
          prefill={createPrefill}
        />
      )}
    </div>
  )
}
