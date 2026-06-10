import { Crown } from '@phosphor-icons/react'
import { MemberAvatar } from '@/components/ui/MemberAvatar'

interface TeamRow {
  user_id: string
  member_name: string
  leads_assigned: number
  campaigns_created: number
  avatar_url: string | null
}

interface TeamActivityProps {
  data: TeamRow[] | null
  loading: boolean
}

export function TeamActivity({ data, loading }: TeamActivityProps) {
  if (loading) {
    return (
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b">
          <div className="h-4 w-36 bg-muted rounded animate-pulse mb-1" />
          <div className="h-3 w-48 bg-muted rounded animate-pulse" />
        </div>
        {[0, 1, 2].map(i => (
          <div key={i} className="flex items-center gap-4 px-5 py-3 border-b last:border-0 animate-pulse">
            <div className="w-8 h-8 rounded-full bg-muted flex-shrink-0" />
            <div className="flex-1 h-4 bg-muted rounded" />
            <div className="w-16 h-4 bg-muted rounded" />
            <div className="w-16 h-4 bg-muted rounded" />
          </div>
        ))}
      </div>
    )
  }

  const rows = (data ?? []).map(r => ({
    ...r,
    leads_assigned: Number(r.leads_assigned),
    campaigns_created: Number(r.campaigns_created),
  }))

  if (rows.length === 0) return null

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      <div className="px-5 py-4 border-b">
        <h3 className="font-semibold text-sm">Atividade do Time</h3>
        <p className="text-xs text-muted-foreground mt-0.5">Por membro no período selecionado</p>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm min-w-[320px]">
          <thead>
            <tr className="border-b bg-muted/30">
              <th className="text-left text-[11px] font-semibold text-muted-foreground uppercase tracking-wider px-5 py-2.5">Membro</th>
              <th className="text-right text-[11px] font-semibold text-muted-foreground uppercase tracking-wider px-3 py-2.5 whitespace-nowrap">Leads atrib.</th>
              <th className="text-right text-[11px] font-semibold text-muted-foreground uppercase tracking-wider px-5 py-2.5">Campanhas</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((row, idx) => (
              <tr key={row.user_id} className="hover:bg-muted/20 transition-colors">
                <td className="px-5 py-3">
                  <div className="flex items-center gap-2.5">
                    <MemberAvatar
                      name={row.member_name}
                      avatarUrl={row.avatar_url}
                      size="md"
                    />
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-medium truncate">{row.member_name}</span>
                      {idx === 0 && <Crown size={12} weight="fill" className="text-amber-500 flex-shrink-0" />}
                    </div>
                  </div>
                </td>
                <td className="px-3 py-3 text-right tabular-nums font-semibold">
                  {row.leads_assigned.toLocaleString('pt-BR')}
                </td>
                <td className="px-5 py-3 text-right tabular-nums text-muted-foreground font-medium">
                  {row.campaigns_created.toLocaleString('pt-BR')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
