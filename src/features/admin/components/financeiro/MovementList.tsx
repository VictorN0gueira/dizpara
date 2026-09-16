// Lista de movimentações de MRR (entrada/saída/troca de plano) no período —
// consome admin_revenue_movements (migration 497, Tarefa 2 do plano
// superadmin-financeiro).
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { supabase } from '@/shared/lib/supabase'
import { formatBRL } from '@/shared/lib/admin'
import { Button } from '@/shared/ui/button'
import { CircleNotch, ArrowUp, ArrowDown, ArrowsLeftRight } from '@phosphor-icons/react'

interface Movement {
  event_date: string
  org_id: string
  org_name: string
  event_type: 'entrada' | 'saida' | 'troca_plano'
  plan_before: string | null
  plan_after: string | null
  mrr_before_cents: number
  mrr_after_cents: number
}

const EVENT_LABEL: Record<Movement['event_type'], { label: string; icon: React.ElementType; color: string }> = {
  entrada: { label: 'Entrada', icon: ArrowUp, color: 'text-brand-lime' },
  saida: { label: 'Saída', icon: ArrowDown, color: 'text-red-500' },
  troca_plano: { label: 'Troca de plano', icon: ArrowsLeftRight, color: 'text-brand-blue' },
}

const PAGE_SIZE = 20

export function MovementList({ from, to }: { from: string; to: string }) {
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)

  // Reseta a paginação sempre que o período muda -- senão "carregar mais" de
  // um período anterior ficaria acumulado indevidamente num período novo
  // (mesmo padrão de AdminAudit/AdminBlog).
  useEffect(() => { setVisibleCount(PAGE_SIZE) }, [from, to])

  const { data, isLoading, error } = useQuery<Movement[]>({
    queryKey: ['admin-revenue-movements', from, to],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_revenue_movements' as never, { p_from: from, p_to: to } as never)
      if (error) throw error
      return (data ?? []) as Movement[]
    },
  })

  if (isLoading) return <div className="py-10 flex justify-center"><CircleNotch size={20} className="animate-spin text-muted-foreground/50" /></div>
  // Erro checado antes do estado vazio -- sem isso uma falha na RPC caía no
  // mesmo "Nenhuma movimentação...", indistinguível de vazio genuíno (achado
  // real na revisão de qualidade da Tarefa 13, 2026-09-16).
  if (error) return <p className="text-sm text-red-500 py-6 text-center">Erro ao carregar movimentações: {error instanceof Error ? error.message : 'erro desconhecido'}</p>
  if (!data || data.length === 0) return <p className="text-sm text-muted-foreground py-6 text-center">Nenhuma movimentação no período.</p>

  // admin_revenue_movements não tem p_limit -- a RPC sempre traz o período
  // inteiro. A paginação aqui é só de exibição, cortando a lista já
  // carregada (o volume esperado não justifica mexer na RPC/migration).
  const hasMore = visibleCount < data.length

  return (
    <>
      <div className="divide-y">
        {data.slice(0, visibleCount).map((m, i) => {
          const cfg = EVENT_LABEL[m.event_type]
          const Icon = cfg.icon
          return (
            <div key={`${m.org_id}-${m.event_date}-${i}`} className="px-6 py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <Icon size={16} weight="bold" className={cfg.color} />
                <div className="min-w-0">
                  <p className="font-semibold text-sm truncate">{m.org_name}</p>
                  <p className="text-xs text-muted-foreground">
                    {cfg.label}
                    {m.event_type === 'troca_plano' && ` · ${m.plan_before} → ${m.plan_after}`}
                    {/* T00:00:00 força parsing como hora local — sem isso a data "volta"
                        um dia no Brasil (mesmo bug de timezone corrigido na Tarefa 12). */}
                    {' · '}{new Date(`${m.event_date}T00:00:00`).toLocaleDateString('pt-BR')}
                  </p>
                </div>
              </div>
              <span className={`font-mono text-sm font-semibold flex-shrink-0 ${cfg.color}`}>
                {m.event_type === 'saida' ? '−' : '+'}{formatBRL(Math.abs(m.mrr_after_cents - m.mrr_before_cents))}
              </span>
            </div>
          )
        })}
      </div>
      {hasMore && (
        <div className="px-6 py-4 border-t flex items-center justify-center gap-3">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setVisibleCount(v => v + PAGE_SIZE)}
          >
            Carregar mais
          </Button>
          <span className="text-[11px] text-muted-foreground">{visibleCount} de {data.length} exibidos</span>
        </div>
      )}
    </>
  )
}
