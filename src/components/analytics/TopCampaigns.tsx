import { EnvelopeSimple, WhatsappLogo } from '@phosphor-icons/react'

interface CampaignRow {
  id: string
  name: string
  channel: string
  sent_count: number
  delivery_pct: number
  open_pct: number
}

interface TopCampaignsProps {
  data: CampaignRow[] | null
  loading: boolean
}

export function TopCampaigns({ data, loading }: TopCampaignsProps) {
  if (loading) {
    return (
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b">
          <div className="h-4 w-32 bg-muted rounded animate-pulse mb-1" />
          <div className="h-3 w-48 bg-muted rounded animate-pulse" />
        </div>
        {[0, 1, 2].map(i => (
          <div key={i} className="flex items-center gap-4 px-5 py-3 border-b last:border-0 animate-pulse">
            <div className="w-7 h-7 rounded-lg bg-muted flex-shrink-0" />
            <div className="flex-1 h-4 bg-muted rounded" />
            <div className="w-14 h-4 bg-muted rounded" />
            <div className="w-14 h-4 bg-muted rounded" />
          </div>
        ))}
      </div>
    )
  }

  const rows = data ?? []

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      <div className="flex items-center justify-between px-5 py-4 border-b">
        <div>
          <h3 className="font-semibold text-sm">Top Campanhas</h3>
          <p className="text-xs text-muted-foreground mt-0.5">5 com maior volume de envio no período</p>
        </div>
      </div>

      {rows.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/30">
                <th className="text-left text-[11px] font-semibold text-muted-foreground uppercase tracking-wider px-5 py-2.5">Canal</th>
                <th className="text-left text-[11px] font-semibold text-muted-foreground uppercase tracking-wider px-3 py-2.5">Campanha</th>
                <th className="text-right text-[11px] font-semibold text-muted-foreground uppercase tracking-wider px-3 py-2.5">Enviado</th>
                <th className="text-right text-[11px] font-semibold text-muted-foreground uppercase tracking-wider px-3 py-2.5">Entrega</th>
                <th className="text-right text-[11px] font-semibold text-muted-foreground uppercase tracking-wider px-5 py-2.5">Abertura</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map(row => (
                <tr key={row.id} className="hover:bg-muted/20 transition-colors">
                  <td className="px-5 py-3">
                    <div className={`w-7 h-7 rounded-lg flex items-center justify-center
                      ${row.channel === 'email'
                        ? 'bg-blue-100 dark:bg-blue-950/40'
                        : 'bg-green-100 dark:bg-green-950/40'}`}>
                      {row.channel === 'email'
                        ? <EnvelopeSimple size={13} weight="fill" className="text-blue-600 dark:text-blue-400" />
                        : <WhatsappLogo  size={13} weight="fill" className="text-green-600 dark:text-green-400" />}
                    </div>
                  </td>
                  <td className="px-3 py-3">
                    <span className="font-medium truncate max-w-[180px] block" title={row.name}>
                      {row.name}
                    </span>
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums font-medium">
                    {row.sent_count.toLocaleString('pt-BR')}
                  </td>
                  <td className="px-3 py-3 text-right">
                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold tabular-nums
                      ${(row.delivery_pct ?? 0) >= 90
                        ? 'bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-400'
                        : (row.delivery_pct ?? 0) >= 70
                        ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400'
                        : 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400'}`}>
                      {row.delivery_pct ?? 0}%
                    </span>
                  </td>
                  <td className="px-5 py-3 text-right">
                    {row.channel === 'email' ? (
                      <span className="text-sm tabular-nums text-muted-foreground font-medium">
                        {row.open_pct ?? 0}%
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground/50">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="py-10 text-center">
          <p className="text-sm font-medium">Nenhuma campanha concluída no período</p>
          <p className="text-xs text-muted-foreground mt-1">Finalize campanhas para ver métricas aqui</p>
        </div>
      )}
    </div>
  )
}
