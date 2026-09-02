import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'
import { InstanceHealthPanel } from './InstanceHealthPanel'
import { isRiskProfile, DEFAULT_RISK_PROFILE } from '@/shared/lib/riskProfile'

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
  instanceName: string
  riskProfile: string | null
  throttleReason: string | null
  throttleUntil: string | null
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

// Fase 8.1 do plano Anti-ban v3: o tooltip denso ao hover foi substituído por
// um painel completo (InstanceHealthPanel) aberto ao clicar — cabe mais
// informação (linha do tempo, seletor de perfil, Modo Livre) do que um
// tooltip permitiria, e "clicar para saber mais" é mais descobrível que
// "passar o mouse e esperar".
export function InstanceHealthBadge({ instanceId, instanceName, riskProfile, throttleReason, throttleUntil, className = '' }: Props) {
  const [panelOpen, setPanelOpen] = useState(false)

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
  const recentReconnect = health.recently_reconnected ?? false

  // Freio ativo (Fase 4) — deixa de ser verdade que "não bloqueia disparos"
  // (8.6): o freio de saúde reduz ritmo de verdade, então o badge precisa
  // sinalizar quando ele está agindo, não só o score.
  const reconnectRing = recentReconnect
    ? 'ring-1 ring-offset-1 ring-amber-400 dark:ring-amber-600'
    : throttleReason
      ? 'ring-1 ring-offset-1 ring-sky-400 dark:ring-sky-600'
      : ''

  const safeRiskProfile = isRiskProfile(riskProfile) ? riskProfile : DEFAULT_RISK_PROFILE

  return (
    <>
      <button
        type="button"
        onClick={() => setPanelOpen(true)}
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold border cursor-pointer hover:brightness-95 transition-[filter] select-none ${cfg.color} ${reconnectRing} ${className}`}
        title="Ver saúde completa do número"
      >
        <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${cfg.dot}`} />
        {health.score}% · {cfg.label}
        {recentReconnect && <span className="text-amber-500 text-[9px] leading-none">⚠</span>}
        {throttleReason && !recentReconnect && <span className="text-sky-500 text-[9px] leading-none">🛡</span>}
      </button>

      <InstanceHealthPanel
        instanceId={instanceId}
        instanceName={instanceName}
        riskProfile={safeRiskProfile}
        throttleReason={throttleReason}
        throttleUntil={throttleUntil}
        open={panelOpen}
        onOpenChange={setPanelOpen}
      />
    </>
  )
}
