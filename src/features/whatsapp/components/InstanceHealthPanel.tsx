import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/shared/ui/dialog'
import { supabase } from '@/shared/lib/supabase'
import { useOrg } from '@/app/providers/OrgContext'
import { invalidateWhatsappInstances } from '@/shared/lib/invalidate'
import {
  RISK_PROFILES, DEFAULT_RISK_PROFILE, isUnrestricted, type RiskProfile,
} from '@/shared/lib/riskProfile'
import {
  UNRESTRICTED_TERM_VERSION, UNRESTRICTED_TERM_TEXT, buildUnrestrictedTermAcceptancePayload,
} from '@/shared/lib/unrestrictedTerm'
import {
  ShieldCheck, WarningCircle, ArrowsClockwise, Prohibit, Gauge, ClockCounterClockwise,
} from '@phosphor-icons/react'

interface HealthData {
  score: number
  status: string
  warmup_day: number | null
  daily_sent: number
  daily_max: number
  max_consecutive_failures: number
  has_error_campaign: boolean
  active_days_7d: number
  recently_reconnected: boolean
  reply_rate_pct: number | null
  delivery_rate_pct: number | null
  days_since_last_send: number | null
}

interface InstanceEvent {
  id: string
  event_type: string
  detail: Record<string, unknown>
  created_at: string
}

interface Props {
  instanceId: string
  instanceName: string
  riskProfile: RiskProfile
  throttleReason: string | null
  throttleUntil: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
}

function getHealthConfig(score: number) {
  if (score >= 80) return { label: 'Saudável', color: 'text-green-700 dark:text-green-400', ring: 'ring-green-500/30', bar: 'bg-green-500' }
  if (score >= 50) return { label: 'Atenção', color: 'text-amber-700 dark:text-amber-400', ring: 'ring-amber-500/30', bar: 'bg-amber-500' }
  return { label: 'Em risco', color: 'text-red-700 dark:text-red-400', ring: 'ring-red-500/30', bar: 'bg-red-500' }
}

const RISK_PROFILE_META: Record<RiskProfile, { label: string; desc: string }> = {
  conservador: { label: 'Conservador', desc: 'Freio mais cedo e mais forte — prioriza a saúde do número acima do volume.' },
  equilibrado: { label: 'Equilibrado', desc: 'O padrão recomendado — protege sem travar o crescimento.' },
  agressivo: { label: 'Agressivo', desc: 'Freio só em sinais bem críticos — mais volume, menos margem de segurança.' },
  livre: { label: 'Modo Livre', desc: 'Desliga as proteções automáticas. Você assume o risco — exige aceite de termo.' },
}

const EVENT_META: Record<string, { label: string; icon: React.ReactNode; color: string }> = {
  connection_established: { label: 'Conectado', icon: <ShieldCheck size={14} weight="fill" />, color: 'text-green-600' },
  connection_lost: { label: 'Desconectado', icon: <WarningCircle size={14} weight="fill" />, color: 'text-red-600' },
  connection_state_changed: { label: 'Estado de conexão alterado', icon: <ArrowsClockwise size={14} weight="fill" />, color: 'text-sky-600' },
  risk_profile_changed: { label: 'Perfil de risco alterado', icon: <Gauge size={14} weight="fill" />, color: 'text-brand-cyan' },
  health_throttle_applied: { label: 'Freio de saúde ativado', icon: <WarningCircle size={14} weight="fill" />, color: 'text-amber-600' },
  health_throttle_cleared: { label: 'Freio de saúde removido', icon: <ShieldCheck size={14} weight="fill" />, color: 'text-green-600' },
  wa_unrestricted: { label: 'Modo Livre ativado', icon: <Prohibit size={14} weight="fill" />, color: 'text-red-600' },
  wa_unrestricted_revoked: { label: 'Modo Livre desativado', icon: <ShieldCheck size={14} weight="fill" />, color: 'text-green-600' },
}

export function InstanceHealthPanel({ instanceId, instanceName, riskProfile, throttleReason, throttleUntil, open, onOpenChange }: Props) {
  const { isAdmin } = useOrg()
  const qc = useQueryClient()
  const [pendingProfile, setPendingProfile] = useState<RiskProfile | null>(null)
  const [confirmRevoke, setConfirmRevoke] = useState(false)
  const [savingProfile, setSavingProfile] = useState(false)
  const [profileError, setProfileError] = useState<string | null>(null)
  const [termChecked, setTermChecked] = useState(false)
  const [eventsLimit, setEventsLimit] = useState(10)

  const { data: health } = useQuery<HealthData | null>({
    queryKey: ['instance-health', instanceId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_instance_health' as never, { p_instance_id: instanceId } as never)
      if (error) return null
      return data as HealthData | null
    },
    enabled: open,
    staleTime: 30_000,
  })

  const { data: events } = useQuery<InstanceEvent[]>({
    queryKey: ['instance-events', instanceId, eventsLimit],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('whatsapp_instance_events' as never)
        .select('id, event_type, detail, created_at')
        .eq('instance_id', instanceId)
        .order('created_at', { ascending: false })
        .limit(eventsLimit)
      if (error) throw error
      return (data ?? []) as unknown as InstanceEvent[]
    },
    enabled: open,
  })

  async function saveRiskProfile(profile: RiskProfile) {
    setSavingProfile(true)
    setProfileError(null)
    try {
      const { error } = await supabase.from('whatsapp_instances').update({ risk_profile: profile }).eq('id', instanceId)
      if (error) throw error
      invalidateWhatsappInstances(qc)
      await qc.invalidateQueries({ queryKey: ['instance-events', instanceId] })
      setPendingProfile(null)
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Não foi possível salvar o perfil.')
    } finally {
      setSavingProfile(false)
    }
  }

  async function activateUnrestrictedMode() {
    setSavingProfile(true)
    setProfileError(null)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) throw new Error('Sessão expirada — faça login novamente.')

      const payload = buildUnrestrictedTermAcceptancePayload(instanceId)
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/record-terms-acceptance`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
          'Authorization': `Bearer ${session.access_token}`,
        },
        body: JSON.stringify(payload),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? 'Erro ao registrar o aceite do termo.')

      await saveRiskProfile('livre')
      setTermChecked(false)
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Não foi possível ativar o Modo Livre.')
      setSavingProfile(false)
    }
  }

  async function revokeUnrestrictedMode() {
    setSavingProfile(true)
    setProfileError(null)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) throw new Error('Sessão expirada — faça login novamente.')

      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/record-terms-acceptance`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
          'Authorization': `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ instance_id: instanceId, version: UNRESTRICTED_TERM_VERSION, context: 'wa_unrestricted_revoked' }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? 'Erro ao registrar a revogação.')

      await saveRiskProfile(DEFAULT_RISK_PROFILE)
      setConfirmRevoke(false)
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Não foi possível desativar o Modo Livre.')
      setSavingProfile(false)
    }
  }

  const cfg = health ? getHealthConfig(health.score) : null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Saúde do número — {instanceName}</DialogTitle>
          <DialogDescription>Tudo que está acontecendo com este chip, em um só lugar.</DialogDescription>
        </DialogHeader>

        {health && cfg ? (
          <div className="space-y-5">
            {/* Score visual */}
            <div className="flex items-center gap-4 p-4 rounded-xl border border-border bg-muted/20">
              <div className={`relative w-16 h-16 rounded-full flex items-center justify-center ring-4 ${cfg.ring} flex-shrink-0`}>
                <span className={`text-lg font-bold ${cfg.color}`}>{health.score}</span>
              </div>
              <div>
                <p className={`text-sm font-semibold ${cfg.color}`}>{cfg.label}</p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {health.warmup_day != null ? `Dia ${health.warmup_day} de aquecimento` : 'Aquecimento concluído'}
                  {' · '}{health.daily_sent}/{health.daily_max} enviadas hoje
                </p>
              </div>
            </div>

            {/* O que o sistema está fazendo agora */}
            <div className={`p-3.5 rounded-xl border ${throttleReason ? 'border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30' : 'border-green-200 dark:border-green-800 bg-green-50 dark:bg-green-950/30'}`}>
              {throttleReason ? (
                <>
                  <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">Protegemos seu número agora</p>
                  <p className="text-[11px] text-amber-700 dark:text-amber-400 mt-0.5 leading-snug">
                    {throttleReason}
                    {throttleUntil && ` — previsão de voltar ao normal por volta de ${new Date(throttleUntil).toLocaleDateString('pt-BR')}.`}
                  </p>
                </>
              ) : (
                <p className="text-xs font-semibold text-green-800 dark:text-green-300">Tudo certo — nenhum freio automático ativo agora</p>
              )}
            </div>

            {/* Sinais que compõem a nota */}
            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-2.5 rounded-lg border border-border">
                <p className="text-[10px] text-muted-foreground">Taxa de entrega (7d)</p>
                <p className="text-sm font-semibold">{health.delivery_rate_pct != null ? `${health.delivery_rate_pct}%` : '—'}</p>
              </div>
              <div className="p-2.5 rounded-lg border border-border">
                <p className="text-[10px] text-muted-foreground">Taxa de resposta (7d)</p>
                <p className="text-sm font-semibold">{health.reply_rate_pct != null ? `${health.reply_rate_pct}%` : '—'}</p>
              </div>
              <div className="p-2.5 rounded-lg border border-border">
                <p className="text-[10px] text-muted-foreground">Dias ativos (7d)</p>
                <p className="text-sm font-semibold">{health.active_days_7d}</p>
              </div>
              <div className="p-2.5 rounded-lg border border-border">
                <p className="text-[10px] text-muted-foreground">Falhas consecutivas</p>
                <p className="text-sm font-semibold">{health.max_consecutive_failures}</p>
              </div>
            </div>

            {/* Perfil de risco — 4 cards */}
            <div>
              <p className="text-xs font-semibold mb-2">Perfil de risco {!isAdmin && <span className="text-muted-foreground font-normal">(somente administradores podem alterar)</span>}</p>
              <div className="grid grid-cols-2 gap-2">
                {RISK_PROFILES.map(p => {
                  const meta = RISK_PROFILE_META[p]
                  const selected = riskProfile === p
                  const isLivreCard = isUnrestricted(p)
                  return (
                    <button
                      key={p}
                      disabled={!isAdmin || savingProfile}
                      onClick={() => {
                        if (!isAdmin) return
                        if (isLivreCard) setPendingProfile('livre')
                        else void saveRiskProfile(p)
                      }}
                      className={`text-left p-3 rounded-xl border transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
                        selected
                          ? isLivreCard
                            ? 'border-red-400 bg-red-50 dark:bg-red-950/30 ring-1 ring-red-400/40'
                            : 'border-brand-cyan bg-brand-cyan/5 ring-1 ring-brand-cyan/30'
                          : isLivreCard
                            ? 'border-red-200 dark:border-red-900 hover:border-red-400/60'
                            : 'border-border hover:border-brand-cyan/40'
                      }`}
                    >
                      <p className={`text-sm font-semibold ${isLivreCard ? 'text-red-700 dark:text-red-400' : ''}`}>{meta.label}</p>
                      <p className="text-[11px] text-muted-foreground mt-0.5 leading-snug">{meta.desc}</p>
                    </button>
                  )
                })}
              </div>
              {isUnrestricted(riskProfile) && (
                <div className="mt-2.5 p-3 rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30">
                  <p className="text-xs font-semibold text-red-700 dark:text-red-400">⚠ Modo Livre ativo — proteções desligadas</p>
                  <p className="text-[11px] text-red-600 dark:text-red-500 mt-0.5 leading-snug">
                    Este número está disparando sem os limites automáticos de segurança. O risco de banimento é integralmente seu.
                  </p>
                  {isAdmin && (
                    <button
                      onClick={() => setConfirmRevoke(true)}
                      disabled={savingProfile}
                      className="mt-2 text-[11px] font-semibold text-red-700 dark:text-red-400 underline underline-offset-2 disabled:opacity-60"
                    >
                      Desativar Modo Livre
                    </button>
                  )}
                </div>
              )}
              {profileError && <p className="text-[11px] text-red-600 mt-2">{profileError}</p>}
            </div>

            {/* Linha do tempo */}
            <div>
              <p className="text-xs font-semibold mb-2 flex items-center gap-1.5">
                <ClockCounterClockwise size={14} /> Histórico deste número
              </p>
              <div className="space-y-1.5 max-h-56 overflow-y-auto">
                {(events ?? []).length === 0 && (
                  <p className="text-[11px] text-muted-foreground">Nenhum evento registrado ainda.</p>
                )}
                {(events ?? []).map(ev => {
                  const meta = EVENT_META[ev.event_type] ?? { label: ev.event_type, icon: <Gauge size={14} />, color: 'text-muted-foreground' }
                  return (
                    <div key={ev.id} className="flex items-start gap-2 text-[11px] py-1">
                      <span className={`mt-0.5 ${meta.color}`}>{meta.icon}</span>
                      <div className="flex-1">
                        <span className="font-medium">{meta.label}</span>
                        <span className="text-muted-foreground ml-1.5">
                          {new Date(ev.created_at).toLocaleString('pt-BR')}
                        </span>
                      </div>
                    </div>
                  )
                })}
              </div>
              {(events ?? []).length >= eventsLimit && (
                <button
                  onClick={() => setEventsLimit(n => n + 10)}
                  className="text-[11px] font-medium text-brand-cyan mt-1.5"
                >
                  Ver mais
                </button>
              )}
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Carregando…</p>
        )}
      </DialogContent>

      {/* Sub-dialog: confirmação do termo do Modo Livre */}
      <Dialog open={pendingProfile === 'livre'} onOpenChange={(o) => { if (!o) { setPendingProfile(null); setTermChecked(false) } }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Ativar Modo Livre</DialogTitle>
            <DialogDescription>Leia com atenção antes de continuar.</DialogDescription>
          </DialogHeader>
          <div className="max-h-72 overflow-y-auto p-3 rounded-lg border border-border bg-muted/20 text-xs whitespace-pre-line leading-relaxed">
            {UNRESTRICTED_TERM_TEXT}
          </div>
          <label className="flex items-start gap-2 mt-3 text-xs cursor-pointer">
            <input type="checkbox" checked={termChecked} onChange={e => setTermChecked(e.target.checked)} className="mt-0.5" />
            Li e entendi. Assumo integralmente o risco de banimento deste número.
          </label>
          {profileError && <p className="text-[11px] text-red-600 mt-2">{profileError}</p>}
          <DialogFooter>
            <button
              onClick={() => { setPendingProfile(null); setTermChecked(false) }}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-border hover:bg-muted/40"
            >
              Cancelar
            </button>
            <button
              onClick={() => void activateUnrestrictedMode()}
              disabled={!termChecked || savingProfile}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {savingProfile ? 'Ativando…' : 'Ativar Modo Livre'}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Sub-dialog: confirmação de revogação */}
      <Dialog open={confirmRevoke} onOpenChange={setConfirmRevoke}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Desativar Modo Livre?</DialogTitle>
            <DialogDescription>O chip volta ao perfil Equilibrado, com as proteções automáticas de volta.</DialogDescription>
          </DialogHeader>
          {profileError && <p className="text-[11px] text-red-600">{profileError}</p>}
          <DialogFooter>
            <button
              onClick={() => setConfirmRevoke(false)}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-border hover:bg-muted/40"
            >
              Cancelar
            </button>
            <button
              onClick={() => void revokeUnrestrictedMode()}
              disabled={savingProfile}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-brand-cyan text-white hover:opacity-90 disabled:opacity-50"
            >
              {savingProfile ? 'Desativando…' : 'Desativar'}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Dialog>
  )
}

export type { RiskProfile }
