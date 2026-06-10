import { ArrowRight } from '@phosphor-icons/react'

interface FunnelStage {
  stage: string
  count: number
}

interface ConversionFunnelProps {
  data: FunnelStage[] | null
  loading: boolean
}

const STAGE_CONFIG: Record<string, { label: string; color: string; bg: string }> = {
  novo:        { label: 'Novo',        color: 'bg-zinc-400',  bg: 'bg-zinc-50 dark:bg-zinc-900/40' },
  em_contato:  { label: 'Em Contato',  color: 'bg-blue-400',  bg: 'bg-blue-50 dark:bg-blue-950/30' },
  qualificado: { label: 'Qualificado', color: 'bg-amber-400', bg: 'bg-amber-50 dark:bg-amber-950/30' },
  vendido:     { label: 'Vendido',     color: 'bg-green-500', bg: 'bg-green-50 dark:bg-green-950/30' },
}

const ORDER = ['novo', 'em_contato', 'qualificado', 'vendido']

export function ConversionFunnel({ data, loading }: ConversionFunnelProps) {
  if (loading) {
    return (
      <div className="bg-card border rounded-2xl p-5">
        <div className="h-4 w-36 bg-muted rounded animate-pulse mb-1" />
        <div className="h-3 w-24 bg-muted rounded animate-pulse mb-4" />
        <div className="space-y-3">
          {ORDER.map(s => (
            <div key={s} className="h-12 rounded-xl bg-muted animate-pulse" />
          ))}
        </div>
      </div>
    )
  }

  const byStage: Record<string, number> = {}
  for (const row of data ?? []) byStage[row.stage] = Number(row.count)
  const maxCount = Math.max(...ORDER.map(s => byStage[s] ?? 0), 1)

  return (
    <div className="bg-card border rounded-2xl p-5">
      <h3 className="font-semibold text-sm">Funil de Conversão</h3>
      <p className="text-xs text-muted-foreground mt-0.5 mb-4">Leads por status no período</p>

      <div className="space-y-2">
        {ORDER.map((stage, idx) => {
          const count = byStage[stage] ?? 0
          const cfg = STAGE_CONFIG[stage]
          const width = Math.max((count / maxCount) * 100, count > 0 ? 6 : 2)

          const prevCount = idx > 0 ? (byStage[ORDER[idx - 1]] ?? 0) : null
          const convPct = prevCount !== null && prevCount > 0
            ? Math.round((count / prevCount) * 100)
            : null

          return (
            <div key={stage}>
              {idx > 0 && convPct !== null && (
                <div className="flex items-center gap-1.5 py-1 pl-1">
                  <ArrowRight size={11} className="text-muted-foreground/40 flex-shrink-0" />
                  <span className="text-[11px] text-muted-foreground font-medium">
                    {convPct}% converteram
                  </span>
                </div>
              )}
              <div className={`rounded-xl px-4 py-2.5 flex items-center gap-3 ${cfg.bg}`}
                style={{ width: `${width}%`, minWidth: 120 }}>
                <div className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${cfg.color}`} />
                <span className="text-xs font-semibold text-foreground flex-1 whitespace-nowrap">{cfg.label}</span>
                <span className="text-sm font-bold text-foreground ml-auto">{count.toLocaleString('pt-BR')}</span>
              </div>
            </div>
          )
        })}
      </div>

      {(data ?? []).every(d => d.count === 0) && (
        <p className="text-xs text-muted-foreground text-center mt-4">Nenhum lead no período</p>
      )}
    </div>
  )
}
