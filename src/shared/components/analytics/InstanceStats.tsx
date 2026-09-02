import { SimCard } from '@phosphor-icons/react'

interface InstanceRow {
  instance_id: string
  instance_name: string
  phone_number: string
  sent_count: number
  failed_count: number
  campaign_count: number
}

interface InstanceStatsProps {
  data: InstanceRow[] | null
  loading: boolean
}

export function InstanceStats({ data, loading }: InstanceStatsProps) {
  if (loading) {
    return (
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b">
          <div className="h-4 w-40 bg-muted rounded animate-pulse mb-1" />
          <div className="h-3 w-52 bg-muted rounded animate-pulse" />
        </div>
        {[0, 1, 2].map(i => (
          <div key={i} className="flex items-center gap-4 px-5 py-3 border-b last:border-0 animate-pulse">
            <div className="w-7 h-7 rounded-lg bg-muted flex-shrink-0" />
            <div className="flex-1 h-4 bg-muted rounded" />
            <div className="w-16 h-4 bg-muted rounded" />
            <div className="w-16 h-4 bg-muted rounded" />
            <div className="w-12 h-4 bg-muted rounded" />
          </div>
        ))}
      </div>
    )
  }

  const rows = (data ?? []).filter(r => r.sent_count > 0 || r.failed_count > 0)

  if (rows.length === 0) return null

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      <div className="flex items-center gap-2 px-5 py-4 border-b">
        <SimCard size={15} className="text-brand-blue" weight="fill" />
        <div>
          <h3 className="font-semibold text-sm">Conexões WhatsApp</h3>
          <p className="text-xs text-muted-foreground mt-0.5">Desempenho por chip no período</p>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/30">
              <th className="text-left text-[11px] font-semibold text-muted-foreground uppercase tracking-wider px-5 py-2.5">Conexão</th>
              <th className="text-right text-[11px] font-semibold text-muted-foreground uppercase tracking-wider px-3 py-2.5">Enviados</th>
              <th className="text-right text-[11px] font-semibold text-muted-foreground uppercase tracking-wider px-3 py-2.5">Falhas</th>
              <th className="text-right text-[11px] font-semibold text-muted-foreground uppercase tracking-wider px-3 py-2.5">Entrega</th>
              <th className="text-right text-[11px] font-semibold text-muted-foreground uppercase tracking-wider px-5 py-2.5">Campanhas</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map(row => {
              const total = row.sent_count + row.failed_count
              const deliveryPct = total > 0 ? Math.round((row.sent_count / total) * 100) : 0

              return (
                <tr key={row.instance_id} className="hover:bg-muted/20 transition-colors">
                  <td className="px-5 py-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-7 h-7 rounded-lg bg-green-100 dark:bg-green-950/40 flex items-center justify-center flex-shrink-0">
                        <SimCard size={13} weight="fill" className="text-green-600 dark:text-green-400" />
                      </div>
                      <div className="min-w-0">
                        <p className="font-medium text-sm truncate max-w-[160px]">{row.instance_name}</p>
                        {row.phone_number && (
                          <p className="text-[11px] text-muted-foreground truncate">{row.phone_number}</p>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums font-medium">
                    {row.sent_count.toLocaleString('pt-BR')}
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums">
                    {row.failed_count > 0 ? (
                      <span className="text-destructive font-medium">{row.failed_count.toLocaleString('pt-BR')}</span>
                    ) : (
                      <span className="text-muted-foreground">0</span>
                    )}
                  </td>
                  <td className="px-3 py-3 text-right">
                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold tabular-nums
                      ${deliveryPct >= 90
                        ? 'bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-400'
                        : deliveryPct >= 70
                        ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400'
                        : 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400'}`}>
                      {deliveryPct}%
                    </span>
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums text-muted-foreground">
                    {row.campaign_count.toLocaleString('pt-BR')}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
