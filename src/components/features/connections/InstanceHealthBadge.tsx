import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'

interface HealthData {
  score: number
  status: string
  warmup_day: number | null
  daily_sent: number
  daily_max: number
  max_consecutive_failures: number
  has_error_campaign: boolean
  utilization_pct: number
  active_days_7d: number        // dias com disparo nos últimos 7 dias
  recently_reconnected: boolean // reconectada há < 2h (possível ban/restrição)
  reply_rate_pct: number | null // taxa de resposta 7d (migration 263/271) — já pesa -25/-10 no score, nunca era exibida
  delivery_rate_pct: number | null // taxa de entrega 7d (migration 347, Fase 2 do Anti-ban v3) — melhor early-warning de shadow-ban
}

interface Props {
  instanceId: string
  className?: string
}

function getHealthConfig(score: number) {
  if (score >= 80) return {
    label: 'Saudável',
    color: 'text-green-700 bg-green-50 dark:bg-green-950/30 border-green-200 dark:border-green-800',
    dot: 'bg-green-500',
  }
  if (score >= 50) return {
    label: 'Atenção',
    color: 'text-amber-700 bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800',
    dot: 'bg-amber-500',
  }
  return {
    label: 'Em risco',
    color: 'text-red-700 bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-800',
    dot: 'bg-red-500',
  }
}

export function InstanceHealthBadge({ instanceId, className = '' }: Props) {
  const { data: health, isLoading } = useQuery<HealthData | null>({
    queryKey: ['instance-health', instanceId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc(
        'get_instance_health' as never,
        { p_instance_id: instanceId } as never,
      )
      if (error) {
        return null
      }
      return data as HealthData | null
    },
    staleTime: 60_000,
    refetchInterval: 60_000,
  })

  if (isLoading) {
    return (
      <span className={`inline-flex h-6 w-16 rounded-full bg-muted animate-pulse ${className}`} />
    )
  }

  if (!health || health.score === 0) return null

  const cfg = getHealthConfig(health.score)
  const activeDays = health.active_days_7d ?? 0
  const recentReconnect = health.recently_reconnected ?? false

  const tooltipLines = [
    health.warmup_day != null ? `Dia ${health.warmup_day} de aquecimento` : null,
    `${health.daily_sent}/${health.daily_max} enviadas hoje`,
    activeDays > 0
      ? `${activeDays} dia${activeDays !== 1 ? 's' : ''} com disparo nos últimos 7`
      : null,
    health.max_consecutive_failures > 0
      ? `${health.max_consecutive_failures} falha${health.max_consecutive_failures !== 1 ? 's' : ''} consecutiva${health.max_consecutive_failures !== 1 ? 's' : ''}`
      : 'Sem falhas consecutivas',
    health.delivery_rate_pct != null
      ? `Taxa de entrega (7d): ${health.delivery_rate_pct}%${health.delivery_rate_pct < 80 ? ' — baixa, pode ser sinal de restrição' : ''}`
      : null,
    health.reply_rate_pct != null
      ? `Taxa de resposta (7d): ${health.reply_rate_pct}%${health.reply_rate_pct < 5 ? ' — baixa, pesa no score' : ''}`
      : null,
    health.has_error_campaign ? 'Circuit-breaker ativo em uma campanha' : null,
    recentReconnect ? '⚠️ Reconectado recentemente (<2h)' : null,
    '—',
    'Score se recupera automaticamente:',
    '• Enviadas resetam à meia-noite',
    '• Falhas resetam após envio bem-sucedido',
    '• Warmup melhora a cada dia',
    activeDays >= 4 ? '• Considere pausar 1 dia de descanso' : null,
  ].filter(Boolean).join('\n')

  // Badge base: score color. Se reconectado recentemente, adiciona anel de aviso
  const reconnectRing = recentReconnect
    ? 'ring-1 ring-offset-1 ring-amber-400 dark:ring-amber-600'
    : ''

  return (
    <div className={`relative group ${className}`}>
      <span
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold border cursor-help select-none ${cfg.color} ${reconnectRing}`}
      >
        <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${cfg.dot}`} />
        {health.score}% · {cfg.label}
        {/* Indicador de reconexão recente */}
        {recentReconnect && (
          <span className="text-amber-500 text-[9px] leading-none">⚠</span>
        )}
      </span>

      {/* Tooltip — visível ao hover, puramente informativo */}
      <div
        className="
          pointer-events-none absolute z-50 bottom-full left-1/2 -translate-x-1/2 mb-2
          bg-popover border border-border rounded-lg shadow-lg px-3 py-2.5
          opacity-0 group-hover:opacity-100 transition-opacity duration-150
          w-60 text-left
        "
        role="tooltip"
      >
        <p className="text-[10px] font-bold text-foreground mb-1.5">Saúde do número</p>
        {tooltipLines.split('\n').map((line, i) => (
          <p
            key={i}
            className={`text-[10px] leading-snug ${
              line === '—'
                ? 'border-t border-border/60 mt-1.5 pt-1.5 hidden'
                : line.startsWith('•')
                  ? 'text-muted-foreground pl-1'
                  : line.startsWith('Score')
                    ? 'text-muted-foreground mt-1.5 font-medium'
                    : line.startsWith('⚠️')
                      ? 'text-amber-600 dark:text-amber-400 font-medium'
                      : 'text-foreground'
            }`}
          >
            {line === '—' ? '' : line}
          </p>
        ))}
        <p className="text-[9px] text-muted-foreground/70 mt-2 italic leading-snug">
          Apenas informativo — não bloqueia disparos
        </p>
      </div>
    </div>
  )
}
