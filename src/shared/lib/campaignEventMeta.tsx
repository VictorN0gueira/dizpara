import {
  Rocket, CheckCircle, Pause, PauseCircle, ShieldWarning,
  Moon, EyeSlash, WifiSlash, Package, ArrowRight, XCircle,
  SkipForward, Wrench, ImageBroken,
} from '@phosphor-icons/react'

export interface CampaignEventMeta {
  label: string
  Icon: React.ElementType
  tone: 'red' | 'orange' | 'amber' | 'zinc' | 'green' | 'blue'
}

const RED = 'red' as const
const ORANGE = 'orange' as const
const AMBER = 'amber' as const
const ZINC = 'zinc' as const
const GREEN = 'green' as const
const BLUE = 'blue' as const

const META: Record<string, CampaignEventMeta> = {
  campaign_started: { label: 'Campanha iniciada', Icon: Rocket, tone: BLUE },
  campaign_completed: { label: 'Campanha concluída', Icon: CheckCircle, tone: GREEN },
  campaign_paused_by_user: { label: 'Pausada pelo usuário', Icon: Pause, tone: ZINC },
  campaign_resumed: { label: 'Retomada', Icon: ArrowRight, tone: BLUE },
  paused_daily_limit: { label: 'Pausada — limite diário', Icon: PauseCircle, tone: AMBER },
  paused_rate_limit: { label: 'Pausada — limite do provedor', Icon: PauseCircle, tone: AMBER },
  paused_no_engagement: { label: 'Pausada — sem engajamento', Icon: EyeSlash, tone: ORANGE },
  paused_error: { label: 'Pausada — erro', Icon: PauseCircle, tone: RED },
  batch_sent: { label: 'Lote enviado', Icon: Package, tone: ZINC },
  rest_pause_scheduled: { label: 'Pausa de descanso agendada', Icon: Moon, tone: ZINC },
  circuit_breaker_tripped: { label: 'Circuit breaker acionado', Icon: ShieldWarning, tone: RED },
  engagement_sentinel_tripped: { label: 'Sentinela de engajamento acionada', Icon: EyeSlash, tone: ORANGE },
  instance_disconnected: { label: 'Instância desconectada', Icon: WifiSlash, tone: RED },
  warmup_limit_hit: { label: 'Limite de aquecimento atingido', Icon: PauseCircle, tone: AMBER },
  hard_bounce_detected: { label: 'Hard bounce detectado', Icon: XCircle, tone: ZINC },
  step_started: { label: 'Passo iniciado', Icon: ArrowRight, tone: BLUE },
  step_completed: { label: 'Passo concluído', Icon: CheckCircle, tone: GREEN },
  step_failed: { label: 'Passo falhou', Icon: XCircle, tone: RED },
  step_skipped: { label: 'Passo pulado', Icon: SkipForward, tone: ZINC },
  watchdog_intervened: { label: 'Reagendada automaticamente', Icon: Wrench, tone: AMBER },
  media_dropped: { label: 'Mídia não enviada', Icon: ImageBroken, tone: AMBER },
}

const FALLBACK: CampaignEventMeta = { label: 'Evento', Icon: Package, tone: ZINC }

export function getCampaignEventMeta(eventType: string): CampaignEventMeta {
  return META[eventType] ?? FALLBACK
}

export const EVENT_TONE_CLASSES: Record<CampaignEventMeta['tone'], { bg: string; text: string; border: string }> = {
  red: { bg: 'bg-red-50 dark:bg-red-950/30', text: 'text-red-700 dark:text-red-400', border: 'border-red-200 dark:border-red-900' },
  orange: { bg: 'bg-orange-50 dark:bg-orange-950/30', text: 'text-orange-700 dark:text-orange-400', border: 'border-orange-200 dark:border-orange-900' },
  amber: { bg: 'bg-amber-50 dark:bg-amber-950/30', text: 'text-amber-700 dark:text-amber-400', border: 'border-amber-200 dark:border-amber-900' },
  zinc: { bg: 'bg-zinc-100 dark:bg-zinc-800/60', text: 'text-zinc-700 dark:text-zinc-300', border: 'border-zinc-200 dark:border-zinc-800' },
  green: { bg: 'bg-green-50 dark:bg-green-950/30', text: 'text-green-700 dark:text-green-400', border: 'border-green-200 dark:border-green-900' },
  blue: { bg: 'bg-brand-blue/10', text: 'text-brand-blue', border: 'border-brand-blue/30' },
}
