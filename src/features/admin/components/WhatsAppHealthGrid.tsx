import { useQuery } from '@tanstack/react-query'
import { CircleNotch, Warning, CheckCircle, XCircle, Circle, Buildings } from '@phosphor-icons/react'
import type { ReactNode } from 'react'
import { supabase } from '@/shared/lib/supabase'

// Contrato exato de admin_whatsapp_health() (migration 431) — snake_case
// ponta a ponta, sem renomear campos aqui.
interface WaHealthRow {
  org_id: string
  org_name: string
  instance_name: string
  status: string
  connected_at: string | null
  warmup_day: number | null
  risk_score: number | null
  messages_today: number
}

const REFETCH_INTERVAL_MS = 30_000

// Mesmo enum/paleta de status usado em Connections.tsx (statusConfig) — não
// duplicar com cores diferentes, senão o mesmo status vira duas linguagens
// visuais distintas dependendo da tela.
const STATUS_CONFIG: Record<string, { label: string; icon: ReactNode; color: string }> = {
  connected: {
    label: 'Conectado',
    icon: <CheckCircle size={13} weight="fill" className="text-green-500" />,
    color: 'text-green-600 bg-green-50 dark:bg-green-950/30 border-green-200 dark:border-green-800',
  },
  disconnected: {
    label: 'Desconectado',
    icon: <Circle size={13} className="text-muted-foreground" />,
    color: 'text-muted-foreground bg-muted/50 border-border',
  },
  qr_pending: {
    label: 'Aguardando QR',
    icon: <CircleNotch size={13} className="text-amber-500 animate-spin" />,
    color: 'text-amber-700 bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800',
  },
  error: {
    label: 'Erro',
    icon: <XCircle size={13} weight="fill" className="text-destructive" />,
    color: 'text-destructive bg-destructive/5 border-destructive/20',
  },
}

// MESMA lógica/thresholds de cor do score de saúde já usada em
// InstanceHealthBadge.tsx (getHealthConfig) — instrução explícita do plano
// pra não inventar escala nova aqui. >=80 saudável, >=50 atenção, resto risco.
function getScoreConfig(score: number) {
  if (score >= 80) return { label: 'Saudável', text: 'text-green-700 dark:text-green-400', bar: 'bg-green-500' }
  if (score >= 50) return { label: 'Atenção', text: 'text-amber-700 dark:text-amber-400', bar: 'bg-amber-500' }
  return { label: 'Em risco', text: 'text-red-700 dark:text-red-400', bar: 'bg-red-500' }
}

function timeAgo(iso: string | null): string {
  if (!iso) return '—'
  const diffSec = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (diffSec < 60) return 'agora'
  if (diffSec < 3600) return `há ${Math.floor(diffSec / 60)} min`
  if (diffSec < 86400) return `há ${Math.floor(diffSec / 3600)}h`
  return `há ${Math.floor(diffSec / 86400)}d`
}

export function WhatsAppHealthGrid() {
  const { data: rows, isLoading, isError } = useQuery<WaHealthRow[]>({
    queryKey: ['admin-whatsapp-health'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_whatsapp_health' as never)
      if (error) throw error
      return (data ?? []) as WaHealthRow[]
    },
    refetchInterval: REFETCH_INTERVAL_MS,
  })

  if (isLoading) {
    return (
      <div className="py-10 flex justify-center">
        <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
      </div>
    )
  }

  if (isError) {
    return (
      <div className="py-8 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
        <Warning size={20} className="text-amber-500" />
        Não foi possível carregar a saúde das instâncias WhatsApp.
      </div>
    )
  }

  if (!rows || rows.length === 0) {
    return <div className="py-8 text-center text-sm text-muted-foreground">Nenhuma instância WhatsApp cadastrada.</div>
  }

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
      {rows.map(row => {
        const statusCfg = STATUS_CONFIG[row.status] ?? STATUS_CONFIG.disconnected
        const score = row.risk_score ?? 0
        const scoreCfg = getScoreConfig(score)
        const barWidth = Math.min(100, Math.max(0, score))
        return (
          <div key={`${row.org_id}-${row.instance_name}`} className="bg-card border rounded-2xl p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground flex items-center gap-1 truncate">
                  <Buildings size={12} className="flex-shrink-0" /> <span className="truncate">{row.org_name}</span>
                </p>
                <p className="font-semibold text-sm truncate">{row.instance_name}</p>
              </div>
              <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-bold border flex-shrink-0 ${statusCfg.color}`}>
                {statusCfg.icon}
                {statusCfg.label}
              </span>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="text-muted-foreground">Saúde</span>
                <span className={`font-bold ${scoreCfg.text}`}>{score}% · {scoreCfg.label}</span>
              </div>
              <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                <div className={`h-full rounded-full ${scoreCfg.bar}`} style={{ width: `${barWidth}%` }} />
              </div>
            </div>

            <div className="flex items-center justify-between text-xs text-muted-foreground pt-1 border-t">
              <span>Aquecimento: dia {row.warmup_day ?? '—'}</span>
              <span>{row.messages_today} msgs/24h</span>
            </div>
            <p className="text-[11px] text-muted-foreground/70">Conectado {timeAgo(row.connected_at)}</p>
          </div>
        )
      })}
    </div>
  )
}
