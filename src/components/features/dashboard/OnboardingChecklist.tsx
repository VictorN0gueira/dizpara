import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle, Circle } from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useOrg } from '@/contexts/OrgContext'

interface StepConfig {
  key: string
  label: string
  done: boolean
}

export function OnboardingChecklist() {
  const { user } = useAuth()
  const { org } = useOrg()
  const qc = useQueryClient()

  const { data: profileData, isLoading } = useQuery({
    queryKey: ['onboarding-profile', user?.id],
    queryFn: async () => {
      const { data } = await (supabase as any)
        .from('profiles')
        .select('onboarding_completed_at')
        .eq('id', user!.id)
        .single()
      return data as { onboarding_completed_at: string | null } | null
    },
    enabled: !!user,
  })

  const { data: steps } = useQuery({
    queryKey: ['onboarding-steps', org?.id],
    queryFn: async () => {
      const [whatsapp, leads, campaigns, dispatched, automations] = await Promise.all([
        (supabase as any)
          .from('whatsapp_instances')
          .select('*', { count: 'exact', head: true })
          .eq('org_id', org!.id)
          .eq('status', 'connected'),
        (supabase as any)
          .from('leads')
          .select('*', { count: 'exact', head: true })
          .eq('org_id', org!.id),
        (supabase as any)
          .from('campaigns')
          .select('*', { count: 'exact', head: true })
          .eq('org_id', org!.id),
        (supabase as any)
          .from('campaigns')
          .select('*', { count: 'exact', head: true })
          .eq('org_id', org!.id)
          .neq('status', 'rascunho'),
        (supabase as any)
          .from('campaigns')
          .select('*', { count: 'exact', head: true })
          .eq('org_id', org!.id)
          .eq('campaign_type', 'sequence'),
      ])
      return {
        whatsapp: (whatsapp.count ?? 0) > 0,
        leads: (leads.count ?? 0) > 0,
        campaigns: (campaigns.count ?? 0) > 0,
        dispatched: (dispatched.count ?? 0) > 0,
        automations: (automations.count ?? 0) > 0,
      }
    },
    enabled: !!org?.id && !profileData?.onboarding_completed_at,
    staleTime: 60_000,
  })

  if (isLoading || !user || !org) return null
  if (profileData?.onboarding_completed_at) return null

  async function dismiss() {
    if (!user) return
    await (supabase as any)
      .from('profiles')
      .update({ onboarding_completed_at: new Date().toISOString() })
      .eq('id', user.id)
    qc.invalidateQueries({ queryKey: ['onboarding-profile', user.id] })
  }

  const stepList: StepConfig[] = [
    { key: 'whatsapp',    label: 'Conectar WhatsApp',    done: steps?.whatsapp    ?? false },
    { key: 'leads',       label: 'Buscar leads',          done: steps?.leads       ?? false },
    { key: 'campaigns',   label: 'Criar campanha',        done: steps?.campaigns   ?? false },
    { key: 'dispatched',  label: 'Disparar mensagem',     done: steps?.dispatched  ?? false },
    { key: 'automations', label: 'Ativar automação',      done: steps?.automations ?? false },
  ]

  const completedCount = stepList.filter(s => s.done).length
  const allDone = completedCount === stepList.length
  const progressPct = (completedCount / stepList.length) * 100

  return (
    <div className="bg-card border rounded-xl p-5">
      <div className="flex items-start justify-between gap-4 mb-4">
        <div>
          <p className="text-sm font-semibold">Primeiros passos</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            {completedCount}/{stepList.length} concluídos
          </p>
        </div>
        {!allDone && (
          <button
            onClick={dismiss}
            className="text-xs text-muted-foreground hover:text-foreground transition-colors flex-shrink-0"
          >
            Dispensar
          </button>
        )}
      </div>

      {/* Progress bar */}
      <div className="h-1.5 bg-muted rounded-full overflow-hidden mb-4">
        <div
          className="h-full rounded-full bg-brand-blue transition-all duration-500"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {/* Steps */}
      {!allDone && (
        <ul className="space-y-2">
          {stepList.map(step => (
            <li key={step.key} className="flex items-center gap-2.5">
              {step.done ? (
                <CheckCircle size={18} weight="fill" className="text-green-500 flex-shrink-0" />
              ) : (
                <Circle size={18} weight="regular" className="text-muted-foreground/40 flex-shrink-0" />
              )}
              <span className={`text-sm ${step.done ? 'line-through text-muted-foreground' : 'text-foreground'}`}>
                {step.label}
              </span>
            </li>
          ))}
        </ul>
      )}

      {/* All done state */}
      {allDone && (
        <div className="flex items-center justify-between">
          <p className="text-sm text-green-600 dark:text-green-400 font-medium">
            Parabéns! Você completou todos os passos.
          </p>
          <button
            onClick={dismiss}
            className="text-xs font-semibold text-brand-blue hover:underline flex-shrink-0"
          >
            Fechar
          </button>
        </div>
      )}
    </div>
  )
}
