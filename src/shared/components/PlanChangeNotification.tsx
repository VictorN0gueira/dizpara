import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowRight,
  X,
  CheckCircle,
  Warning,
} from '@phosphor-icons/react'
import { Link } from 'react-router-dom'
import { useOrg } from '@/app/providers/OrgContext'
import type { Plan } from '@/shared/types/database'
import { diffPlanFeatures, type PlanFeatureDiff } from '@/shared/lib/planFeatures'
import { stripSiteEnrichDate } from '@/shared/lib/siteEnrichment'
import { useSiteEnrichStatus } from '@/shared/hooks/useSiteEnrichStatus'

// ─── Ordem dos planos ─────────────────────────────────────────────────────────
const PLAN_ORDER: Record<Plan, number> = { basico: -1, inicial: 0, pro: 1, business: 2 }
const PLAN_LABEL: Record<Plan, string> = {
  basico: 'Básico',
  inicial: 'Starter',
  pro: 'Pro',
  business: 'Business',
}

// ─── Componente raiz ──────────────────────────────────────────────────────────
export function PlanChangeNotification() {
  const { planChangeEvent, dismissPlanChangeEvent } = useOrg()
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const isUpgrade = planChangeEvent
    ? PLAN_ORDER[planChangeEvent.to] > PLAN_ORDER[planChangeEvent.from]
    : false

  // Auto-dismiss upgrade após 18 s — downgrade nunca auto-dispensa
  useEffect(() => {
    if (!planChangeEvent || !isUpgrade) return
    timerRef.current = setTimeout(() => dismissPlanChangeEvent(), 18_000)
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [planChangeEvent, isUpgrade, dismissPlanChangeEvent])

  if (!planChangeEvent) return null

  return createPortal(
    isUpgrade
      ? <UpgradeModal  key={`${planChangeEvent.from}-${planChangeEvent.to}`} event={planChangeEvent} onDismiss={dismissPlanChangeEvent} />
      : <DowngradeCard key={`${planChangeEvent.from}-${planChangeEvent.to}`} event={planChangeEvent} onDismiss={dismissPlanChangeEvent} />,
    document.body,
  )
}

// ─── Lista de diferenças (compartilhada entre upgrade e downgrade) ───────────
// Achado do brainstorming (2026-08-03): Business→Básico pula 2 tiers e muda
// 18 linhas da matriz de uma vez — não cabe tudo num card compacto sem
// estourar a tela. Mostra os 5 primeiros itens (ordem natural da matriz,
// já priorizada por relevância) + "ver mais" expande o resto com scroll
// interno.
function FeatureDiffList({ diffs, tone }: { diffs: PlanFeatureDiff[]; tone: 'gain' | 'loss' }) {
  const [expanded, setExpanded] = useState(false)
  // Organização que JÁ tem o enriquecimento pelo site liberado (antes da vigência): a linha dela não leva a data "a partir de 12/11/2026".
  const { data: enrichStatus } = useSiteEnrichStatus()
  const enrichLive = enrichStatus?.enabled === true
  const visible = expanded ? diffs : diffs.slice(0, 5)
  const remaining = diffs.length - 5

  return (
    <div>
      <div className={expanded ? 'max-h-[220px] space-y-2 overflow-y-auto pr-1' : 'space-y-2'}>
        {visible.map((d) => (
          <div
            key={d.label}
            data-testid="plan-feature-diff-item"
            className="flex items-center gap-2 text-xs text-muted-foreground"
          >
            {tone === 'loss' ? (
              <X size={11} weight="bold" className="flex-shrink-0 text-red-500 dark:text-red-400/80" />
            ) : (
              <CheckCircle size={11} weight="fill" className="flex-shrink-0 text-emerald-500 dark:text-emerald-400" />
            )}
            <span className="flex-1">{enrichLive ? stripSiteEnrichDate(d.label) : d.label}</span>
            {typeof d.from === 'string' && typeof d.to === 'string' && (
              <span className="flex-shrink-0 text-[11px] text-muted-foreground">
                {d.from} &rarr; {d.to}
              </span>
            )}
          </div>
        ))}
      </div>
      {remaining > 0 && (
        <button
          type="button"
          onClick={() => setExpanded(v => !v)}
          className="mt-2 text-[11.5px] font-semibold text-indigo-600 hover:text-indigo-700 dark:text-indigo-400 dark:hover:text-indigo-300"
        >
          {expanded ? 'Mostrar menos' : `+ ${remaining} recurso${remaining > 1 ? 's' : ''} adicion${remaining > 1 ? 'ais' : 'al'}`}
        </button>
      )}
    </div>
  )
}

// ─── Modal de upgrade ─────────────────────────────────────────────────────────
function UpgradeModal({
  event,
  onDismiss,
}: {
  event: { from: Plan; to: Plan }
  onDismiss: () => void
}) {
  const gains = diffPlanFeatures(event.from, event.to)

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={(e) => { if (e.target === e.currentTarget) onDismiss() }}
    >
      <div
        data-testid="plan-change-upgrade-modal"
        className="relative w-full max-w-md overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Gradiente topo */}
        <div className="h-[3px] w-full bg-gradient-to-r from-[#0A0A93] via-[#008BFE] to-[#09C0E0]" />

        {/* Header */}
        <div className="flex flex-col items-center px-6 pt-6 pb-4 text-center">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-border bg-muted px-3 py-[5px]">
            <PlanChip plan={event.from} />
            <ArrowRight size={12} className="text-muted-foreground" />
            <PlanChip plan={event.to} />
          </div>

          <CheckCircle size={36} weight="fill" className="mb-2 text-[#09C0E0]" />
          <h2 className="text-lg font-semibold leading-tight text-foreground">
            Bem-vindo ao plano {PLAN_LABEL[event.to]}!
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Seu plano foi atualizado. Os limites e recursos abaixo já estão liberados (mensagens interativas de WhatsApp continuam sujeitas aos 10 dias de aquecimento do número, se aplicável).
          </p>
        </div>

        {/* Lista de features */}
        {gains.length > 0 && (
          <div className="px-6 pb-2">
            <p className="mb-3 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
              O que você ganhou
            </p>
            <FeatureDiffList diffs={gains} tone="gain" />
          </div>
        )}

        {/* Footer */}
        <div className="flex flex-col gap-2 px-6 py-5">
          <button
            onClick={onDismiss}
            className="w-full rounded-xl bg-gradient-to-br from-[#0A0A93] to-[#008BFE] py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90 active:opacity-80"
          >
            Explorar recursos
          </button>
          <button
            onClick={onDismiss}
            className="w-full rounded-xl py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            Fechar
          </button>
        </div>

        {/* Botão X */}
        <button
          onClick={onDismiss}
          className="absolute right-3 top-4 flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          aria-label="Fechar"
        >
          <X size={14} />
        </button>
      </div>
    </div>
  )
}

// ─── Card de downgrade ────────────────────────────────────────────────────────
function DowngradeCard({
  event,
  onDismiss,
}: {
  event: { from: Plan; to: Plan }
  onDismiss: () => void
}) {
  const losses = diffPlanFeatures(event.from, event.to)

  return (
    <div
      data-testid="plan-change-downgrade-card"
      className="fixed bottom-5 right-5 z-[9999] w-80 overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
    >
      {/* Barra âmbar topo */}
      <div className="h-[3px] w-full bg-gradient-to-r from-amber-700 via-amber-600 to-amber-400" />

      <div className="p-5">
        {/* Header */}
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400">
              <Warning size={16} weight="fill" />
            </span>
            <div>
              <div className="mb-1 flex items-center gap-1.5">
                <PlanChip plan={event.from} />
                <ArrowRight size={10} className="text-muted-foreground" />
                <PlanChip plan={event.to} />
              </div>
              <p className="text-sm font-semibold text-foreground">Plano alterado</p>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {losses.length} recurso{losses.length !== 1 ? 's' : ''} {losses.length !== 1 ? 'foram' : 'foi'} reduzido{losses.length !== 1 ? 's' : ''} ou desativado{losses.length !== 1 ? 's' : ''}
              </p>
            </div>
          </div>
          <button
            onClick={onDismiss}
            className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            aria-label="Fechar"
          >
            <X size={12} />
          </button>
        </div>

        {/* Diferenças */}
        {losses.length > 0 && (
          <div className="mb-4">
            <p className="mb-2 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
              O que mudou
            </p>
            <FeatureDiffList diffs={losses} tone="loss" />
          </div>
        )}

        {/* Ações */}
        <div className="flex gap-2">
          <Link
            to="/billing"
            className="flex-1 rounded-xl bg-gradient-to-br from-[#0A0A93] to-[#008BFE] py-2 text-center text-xs font-semibold text-white transition-opacity hover:opacity-90"
          >
            Reativar {PLAN_LABEL[event.from]}
          </Link>
          <button
            onClick={onDismiss}
            className="flex-1 rounded-xl border border-border py-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            Entendido
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Chip de plano ────────────────────────────────────────────────────────────
function PlanChip({ plan }: { plan: Plan }) {
  const styles: Record<Plan, string> = {
    basico: 'border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400',
    inicial: 'border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400',
    pro: 'border-cyan-200 bg-cyan-50 text-cyan-600 dark:border-cyan-900 dark:bg-cyan-950/30 dark:text-cyan-400',
    business: 'border-lime-200 bg-lime-50 text-lime-700 dark:border-lime-900 dark:bg-lime-950/30 dark:text-lime-400',
  }
  return (
    <span className={`rounded-full border px-2 py-[2px] text-[10px] font-bold uppercase tracking-wider ${styles[plan]}`}>
      {PLAN_LABEL[plan]}
    </span>
  )
}
