import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle, Circle } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { useAuth } from '@/app/providers/AuthContext'
import { useOrg } from '@/app/providers/OrgContext'
import { BUSINESS_SEGMENTS } from '@/shared/data/businessSegments'
import { BUSINESS_SEGMENT_ICONS, DEFAULT_SEGMENT_ICON } from '@/shared/data/businessSegmentIcons'
import { Link } from 'react-router-dom'

interface ProfileData {
  onboarding_completed_at: string | null
  niche: string | null
}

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
      // onboarding_completed_at/niche existem no banco mas não estão no
      // Database gerado (src/types/database.ts) — mesmo padrão de
      // Settings.tsx/TeamSection.tsx.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data } = await (supabase as any)
        .from('profiles')
        .select('onboarding_completed_at, niche')
        .eq('id', user!.id)
        .single()
      return data as ProfileData | null
    },
    enabled: !!user,
  })

  const { data: steps } = useQuery({
    queryKey: ['onboarding-steps', org?.id],
    queryFn: async () => {
      const [whatsapp, leads, campaigns, dispatched, automations] = await Promise.all([
        supabase
          .from('whatsapp_instances')
          .select('*', { count: 'exact', head: true })
          .eq('org_id', org!.id)
          .eq('status', 'connected'),
        supabase
          .from('leads')
          .select('*', { count: 'exact', head: true })
          .eq('org_id', org!.id),
        supabase
          .from('campaigns')
          .select('*', { count: 'exact', head: true })
          .eq('org_id', org!.id),
        supabase
          .from('campaigns')
          .select('*', { count: 'exact', head: true })
          .eq('org_id', org!.id)
          .neq('status', 'rascunho'),
        supabase
          .from('triggers')
          .select('*', { count: 'exact', head: true })
          .eq('org_id', org!.id)
          .eq('enabled', true),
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
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (supabase as any)
      .from('profiles')
      .update({ onboarding_completed_at: new Date().toISOString() })
      .eq('id', user.id)
    qc.invalidateQueries({ queryKey: ['onboarding-profile', user.id] })
  }

  async function selectNiche(niche: string) {
    if (!user) return
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (supabase as any)
      .from('profiles')
      .update({ niche })
      .eq('id', user.id)
    // Best-effort: update_org_business_segment é dono-only e falha
    // silenciosamente pra membro comum — preserva a escolha cosmética
    // pessoal dele sem sobrescrever o segmento da organização (usado pela
    // IA). Não toca sub-segmento/descrição — evita apagar dado já
    // preenchido em Configurações (migration 457). Log de erro omitido de
    // propósito: pra maioria dos membros (não-dono) o "erro" de permissão é
    // o resultado esperado, não uma falha real — logar aqui geraria ruído
    // constante no console sem sinalizar nada acionável.
    await supabase.rpc('update_org_business_segment', { p_segment: niche })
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
  const niche = profileData?.niche ?? null
  const selectedNiche = BUSINESS_SEGMENTS.find(n => n.key === niche)
  const SelectedNicheIcon = selectedNiche ? (BUSINESS_SEGMENT_ICONS[selectedNiche.key] ?? DEFAULT_SEGMENT_ICON) : null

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

      {/* Seletor de nicho — aparece enquanto o usuário não escolheu */}
      {!niche && (
        <div className="mb-4 p-3 rounded-lg bg-muted/50 border border-dashed">
          <p className="text-xs font-medium text-foreground mb-2.5">
            Qual é o seu segmento de atuação?
          </p>
          <div className="flex flex-wrap gap-2">
            {BUSINESS_SEGMENTS.filter(({ key }) => key !== 'outro').map(({ key, label }) => {
              const SegmentIcon = BUSINESS_SEGMENT_ICONS[key] ?? DEFAULT_SEGMENT_ICON
              return (
                <button
                  key={key}
                  onClick={() => selectNiche(key)}
                  className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full border bg-background
                             hover:border-brand-blue hover:text-brand-blue transition-colors"
                >
                  <SegmentIcon size={13} />
                  {label}
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* Sugestão de templates após escolher nicho */}
      {niche && selectedNiche && SelectedNicheIcon && (
        <div className="mb-4 flex items-center justify-between gap-2 py-2 px-3 rounded-lg bg-blue-50 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900">
          <div className="flex items-center gap-1.5 text-xs text-blue-700 dark:text-blue-300">
            <SelectedNicheIcon size={13} />
            <span>Perfil: <strong>{selectedNiche.label}</strong></span>
          </div>
          <Link
            to="/campaigns"
            state={{ openCreate: true }}
            className="text-xs text-blue-600 dark:text-blue-400 font-medium hover:underline flex-shrink-0"
          >
            Criar campanha →
          </Link>
        </div>
      )}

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
