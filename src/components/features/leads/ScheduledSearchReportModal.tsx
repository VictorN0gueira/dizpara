import { useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  X, MagnifyingGlass, MapPin, CheckCircle, Copy, Lightning,
  Clock, ArrowRight, ClockCounterClockwise, Star,
} from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import { Button } from '@/components/ui/button'
import type { DbScheduledSearch, DbLead } from '@/types/database'

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString('pt-BR', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  })
}

function formatElapsed(startIso: string | null, endIso: string | null): string {
  if (!startIso || !endIso) return '—'
  const ms = new Date(endIso).getTime() - new Date(startIso).getTime()
  if (ms < 1000) return '<1s'
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}min`
  return `${(ms / 3_600_000).toFixed(1)}h`
}

export function ScheduledSearchReportModal({ item, onClose, onMarkViewed }: {
  item: DbScheduledSearch
  onClose: () => void
  onMarkViewed: () => void
}) {
  const navigate = useNavigate()
  const [imgFailedIds, setImgFailedIds] = useState<Set<string>>(new Set())

  // Busca os leads capturados nesta agenda para o preview
  const { data: leads = [] } = useQuery<DbLead[]>({
    queryKey: ['scheduled-search-leads', item.id],
    queryFn: async () => {
      if (item.inserted_lead_ids.length === 0) return []
      const { data } = await supabase
        .from('leads')
        .select('*')
        .in('id', item.inserted_lead_ids)
        .order('created_at', { ascending: false })
        .limit(12)
      return (data ?? []) as DbLead[]
    },
  })

  const total = item.inserted_count + item.skipped_count
  const successRate = total > 0 ? Math.round((item.inserted_count / total) * 100) : 0
  const elapsed = formatElapsed(item.started_at, item.completed_at)

  function goToLeads() {
    onMarkViewed()
    navigate('/leads')
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-[calc(100%-2rem)] max-w-2xl max-h-[90dvh] bg-card rounded-3xl shadow-2xl flex flex-col overflow-hidden animate-scale-in">

        {/* Hero */}
        <div className="flex-shrink-0 relative">
          <div className="h-28" style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE, #09C0E0)' }} />
          <button
            onClick={onClose}
            className="absolute top-4 right-4 p-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white transition-colors"
          >
            <X size={16} />
          </button>
          <div className="absolute top-4 left-6 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/15 backdrop-blur-sm">
            <CheckCircle size={11} weight="fill" className="text-white" />
            <span className="text-[10px] font-black text-white uppercase tracking-widest">Relatório · Busca agendada</span>
          </div>
          <div className="px-6 pb-5 -mt-7">
            <div className="bg-card rounded-2xl shadow-lg border p-5 space-y-3">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5 mb-1">
                    <MagnifyingGlass size={11} weight="bold" /> Termo buscado
                  </p>
                  <h3 className="text-xl font-bold truncate">{item.query}</h3>
                  <p className="text-sm text-muted-foreground flex items-center gap-1 mt-1">
                    <MapPin size={12} /> {item.location}
                  </p>
                </div>
                <div className="flex flex-col gap-1.5 items-end text-[10px] text-muted-foreground flex-shrink-0">
                  <span className="inline-flex items-center gap-1">
                    <ClockCounterClockwise size={11} /> agendado para {formatDate(item.scheduled_at)}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <CheckCircle size={11} weight="fill" className="text-green-500" />
                    concluído em {item.completed_at ? formatDate(item.completed_at) : '—'}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Conteúdo */}
        <div className="flex-1 overflow-y-auto px-6 pb-5 space-y-5 scrollbar-thin">

          {/* Stats grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <StatCard
              icon={<CheckCircle size={16} weight="fill" />}
              label="Novos leads"
              value={item.inserted_count}
              color="text-green-700 dark:text-green-400"
              bg="bg-green-50 dark:bg-green-950/30 border-green-200 dark:border-green-800"
            />
            <StatCard
              icon={<Copy size={16} weight="fill" />}
              label="Já existiam"
              value={item.skipped_count}
              color="text-amber-700 dark:text-amber-400"
              bg="bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800"
            />
            <StatCard
              icon={<Lightning size={16} weight="fill" />}
              label="Taxa de novos"
              value={`${successRate}%`}
              color="text-brand-cyan"
              bg="bg-brand-cyan/10 border-brand-cyan/30"
            />
            <StatCard
              icon={<Clock size={16} weight="fill" />}
              label="Duração"
              value={elapsed}
              color="text-brand-blue"
              bg="bg-brand-blue/10 border-brand-blue/30"
            />
          </div>

          {/* Resumo */}
          <div className="rounded-xl border bg-muted/20 p-4">
            <p className="text-sm leading-relaxed">
              {item.inserted_count > 0 ? (
                <>
                  Sua busca agendada capturou <strong className="text-foreground">{item.inserted_count} novo{item.inserted_count !== 1 ? 's' : ''} lead{item.inserted_count !== 1 ? 's' : ''}</strong>
                  {' '}para <strong>{item.location}</strong>.{' '}
                  {item.skipped_count > 0 && (
                    <span className="text-muted-foreground">
                      Outros <strong>{item.skipped_count}</strong> já estavam na sua base e foram ignorados automaticamente.
                    </span>
                  )}
                </>
              ) : (
                <span className="text-muted-foreground">
                  Nenhum lead novo foi encontrado nesta execução.
                  {item.skipped_count > 0 && ` Os ${item.skipped_count} resultados retornados já existiam na sua base.`}
                  {' '}Considere tentar outras regiões ou variações do termo.
                </span>
              )}
            </p>
          </div>

          {/* Lista de leads capturados */}
          {leads.length > 0 && (
            <div className="space-y-2">
              <p className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">
                Leads capturados <span className="text-muted-foreground/60 font-normal">({leads.length} de {item.inserted_count})</span>
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {leads.map(l => (
                  <div key={l.id} className="flex items-center gap-2.5 p-2.5 rounded-xl border bg-card hover:bg-muted/40 transition-colors">
                    <div className="w-9 h-9 rounded-xl overflow-hidden flex-shrink-0 bg-muted ring-1 ring-border/40">
                      {l.photo_url && !imgFailedIds.has(l.id) ? (
                        <img
                          src={l.photo_url}
                          alt={l.name}
                          loading="lazy"
                          className="w-full h-full object-cover"
                          onError={() => setImgFailedIds(prev => new Set(prev).add(l.id))}
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-sm font-bold bg-brand-cyan/15 text-brand-cyan">
                          {l.name.trim().charAt(0).toUpperCase()}
                        </div>
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-semibold truncate">{l.name}</p>
                      <p className="text-[10px] text-muted-foreground truncate">
                        {l.city ?? l.category ?? ''}
                        {l.rating != null && (
                          <span className="inline-flex items-center gap-0.5 ml-1 text-amber-600">
                            <Star size={8} weight="fill" />{l.rating.toFixed(1)}
                          </span>
                        )}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
              {item.inserted_count > leads.length && (
                <p className="text-[10px] text-muted-foreground/70 text-center pt-1">
                  + {item.inserted_count - leads.length} outros leads — veja todos em <button type="button" onClick={goToLeads} className="text-brand-blue hover:text-brand-navy font-semibold underline underline-offset-2">Leads</button>
                </p>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex-shrink-0 border-t px-6 py-4 flex justify-end gap-2">
          <Button variant="outline" onClick={onMarkViewed}>
            Marcar como visto
          </Button>
          <Button onClick={goToLeads} className="btn-shimmer">
            Ver todos os leads <ArrowRight size={14} className="ml-1" />
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

function StatCard({ icon, label, value, color, bg }: {
  icon: React.ReactNode
  label: string
  value: number | string
  color: string
  bg: string
}) {
  return (
    <div className={`p-3 rounded-xl border ${bg}`}>
      <div className={`flex items-center gap-1.5 mb-1 ${color}`}>
        {icon}
        <span className="text-[10px] font-bold uppercase tracking-wide">{label}</span>
      </div>
      <p className={`text-xl font-bold tabular-nums ${color}`}>{value}</p>
    </div>
  )
}
