// Extraído de AdminDashboard.tsx (era função local duplicada em cada tela
// admin que precisasse de KPI card) — agora compartilhado com AdminFinanceiro
// (Tarefa 13 do plano superadmin-financeiro).
interface KpiCardProps {
  icon: React.ElementType
  label: string
  value: string | undefined
  hint: string
  color: 'cyan' | 'lime' | 'blue' | 'purple'
}

const COLOR_MAP: Record<KpiCardProps['color'], string> = {
  cyan:   'bg-brand-cyan/10 text-brand-cyan border-brand-cyan/30',
  lime:   'bg-brand-lime/10 text-brand-lime border-brand-lime/40',
  blue:   'bg-brand-blue/10 text-brand-blue border-brand-blue/30',
  purple: 'bg-purple-500/10 text-purple-500 border-purple-500/30',
}

export function KpiCard({ icon: Icon, label, value, hint, color }: KpiCardProps) {
  return (
    <div className="bg-card border rounded-2xl p-5 space-y-3">
      <div className={`w-10 h-10 rounded-xl border flex items-center justify-center ${COLOR_MAP[color]}`}>
        <Icon size={18} weight="fill" />
      </div>
      <div>
        <p className="text-xs text-muted-foreground font-medium">{label}</p>
        <p className="text-2xl font-bold tracking-tight tabular-nums">{value ?? '—'}</p>
        {hint && <p className="text-[11px] text-muted-foreground/70 mt-0.5">{hint}</p>}
      </div>
    </div>
  )
}
