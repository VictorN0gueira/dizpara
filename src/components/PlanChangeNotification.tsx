import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import {
  MapPin,
  WhatsappLogo,
  Sparkle,
  CalendarBlank,
  EnvelopeSimple,
  UsersThree,
  Headset,
  ShieldCheck,
  ChartBar,
  ArrowRight,
  X,
  CheckCircle,
  Warning,
  Broadcast,
  Lightning,
  ChatsCircle,
  MegaphoneSimple,
} from '@phosphor-icons/react'
import { useOrg } from '@/contexts/OrgContext'
import type { Plan } from '@/types/database'

// ─── Ordem dos planos ─────────────────────────────────────────────────────────
const PLAN_ORDER: Record<Plan, number> = { basico: -1, inicial: 0, pro: 1, business: 2 }
const PLAN_LABEL: Record<Plan, string> = {
  basico: 'Básico',
  inicial: 'Starter',
  pro: 'Pro',
  business: 'Business',
}

// ─── Features ganhas ao fazer upgrade PARA o plano ───────────────────────────
const UPGRADE_FEATURES: Record<Plan, { icon: React.ElementType; text: string }[]> = {
  basico: [],
  inicial: [
    { icon: Lightning,      text: '5 Fluxos PLUS — automações visuais' },
    { icon: WhatsappLogo,   text: '1 conexão WhatsApp incluída' },
    { icon: MegaphoneSimple, text: '50 campanhas de WhatsApp/mês' },
    { icon: ChatsCircle,    text: 'Campanhas para grupos de WhatsApp' },
    { icon: MapPin,         text: '450 leads/mês via Google Maps' },
    { icon: Broadcast,      text: 'Radar de Oportunidades: 3 monitores' },
    { icon: EnvelopeSimple, text: '2 contas de e-mail SMTP' },
    { icon: Sparkle,        text: '100 qualificações automáticas por semana' },
    { icon: CalendarBlank,  text: 'Agendamento de campanhas' },
    { icon: Sparkle,        text: 'Gerar mensagens com IA' },
    { icon: ChartBar,       text: '5 formulários de captura' },
  ],
  pro: [
    { icon: Lightning,      text: '10 Fluxos PLUS — automações visuais' },
    { icon: MapPin,         text: '1.300 leads/mês via Google Maps' },
    { icon: Broadcast,      text: 'Radar de Oportunidades: 10 monitores' },
    { icon: WhatsappLogo,   text: '3 conexões WhatsApp' },
    { icon: MegaphoneSimple, text: '150 campanhas de WhatsApp/mês' },
    { icon: ChatsCircle,    text: 'Campanhas para grupos de WhatsApp' },
    { icon: Sparkle,        text: 'Qualificação automática de leads por IA' },
    { icon: EnvelopeSimple, text: '5 contas de e-mail SMTP' },
  ],
  business: [
    { icon: Lightning,    text: '25 Fluxos PLUS — automações visuais' },
    { icon: MapPin,       text: 'Volume customizado de leads' },
    { icon: Broadcast,    text: 'Radar de Oportunidades ilimitado' },
    { icon: WhatsappLogo, text: 'Múltiplas instâncias WhatsApp' },
    { icon: MegaphoneSimple, text: '250 campanhas de WhatsApp/mês' },
    { icon: ChatsCircle,  text: 'Campanhas para grupos de WhatsApp' },
    { icon: Sparkle,      text: 'Analytics exclusivos' },
    { icon: UsersThree,   text: 'Onboarding dedicado' },
    { icon: Headset,      text: 'Suporte 24/7 dedicado' },
    { icon: ShieldCheck,  text: 'SLA e contrato comercial' },
  ],
}

// ─── Features perdidas ao fazer downgrade DO plano ───────────────────────────
const DOWNGRADE_LOST: Record<Plan, { icon: React.ElementType; text: string }[]> = {
  basico: [
    { icon: Lightning,    text: 'Fluxos PLUS reduzidos para 1 (excedentes pausados)' },
  ],
  inicial: [
    { icon: Lightning,      text: 'Fluxos PLUS reduzidos para 5 (excedentes pausados)' },
    { icon: WhatsappLogo,   text: 'Conexão WhatsApp, campanhas de WhatsApp e grupos (removidas)' },
    { icon: MapPin,         text: 'Reduz para 200 leads/mês' },
    { icon: Broadcast,      text: 'Radar reduz para 1 monitor' },
    { icon: EnvelopeSimple, text: 'Reduz para 1 conta de e-mail' },
    { icon: Sparkle,        text: 'Qualificação automática por IA (removida)' },
    { icon: CalendarBlank,  text: 'Agendamento de campanhas (removido)' },
    { icon: Sparkle,        text: 'Gerar mensagens com IA (removido)' },
    { icon: ChartBar,       text: 'Reduz para 1 formulário de captura' },
  ],
  pro: [
    { icon: MapPin,        text: 'Limite de leads reduzido' },
    { icon: Broadcast,     text: 'Radar reduz para 3 monitores' },
    { icon: MegaphoneSimple, text: 'Reduz para 50 campanhas de WhatsApp/mês' },
    { icon: ChartBar,      text: 'Analytics avançados' },
  ],
  business: [
    { icon: WhatsappLogo, text: 'Múltiplas instâncias WhatsApp' },
    { icon: MegaphoneSimple, text: 'Reduz para 150 campanhas de WhatsApp/mês' },
    { icon: UsersThree,   text: 'Onboarding dedicado' },
    { icon: Headset,      text: 'Suporte 24/7 dedicado' },
    { icon: ShieldCheck,  text: 'SLA e contrato comercial' },
  ],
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
      ? <UpgradeModal  event={planChangeEvent} onDismiss={dismissPlanChangeEvent} />
      : <DowngradeCard event={planChangeEvent} onDismiss={dismissPlanChangeEvent} />,
    document.body,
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
  const features = UPGRADE_FEATURES[event.to]

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.72)', backdropFilter: 'blur(8px)' }}
      onClick={(e) => { if (e.target === e.currentTarget) onDismiss() }}
    >
      <div
        data-testid="plan-change-upgrade-modal"
        className="relative w-full max-w-md overflow-hidden rounded-2xl"
        style={{
          background: 'hsl(240,87%,9%)',
          border: '1px solid hsla(240,87%,18%,0.8)',
          boxShadow: '0 25px 50px -12px rgba(0,0,0,0.6), 0 0 32px rgba(0,139,254,0.08)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Gradiente topo */}
        <div
          className="h-[3px] w-full"
          style={{ background: 'linear-gradient(90deg, #0A0A93, #09C0E0, #BCE34F)' }}
        />

        {/* Header */}
        <div className="flex flex-col items-center px-6 pt-6 pb-4 text-center">
          <div
            className="mb-4 inline-flex items-center gap-2 rounded-full px-3 py-[5px]"
            style={{ background: 'hsl(240,87%,14%)', border: '1px solid hsl(240,87%,20%)' }}
          >
            <PlanChip plan={event.from} />
            <ArrowRight size={12} className="text-muted-foreground" />
            <PlanChip plan={event.to} />
          </div>

          <CheckCircle
            size={36}
            weight="fill"
            className="mb-2"
            style={{ color: '#09C0E0' }}
          />
          <h2 className="text-lg font-semibold text-foreground leading-tight">
            Bem-vindo ao plano {PLAN_LABEL[event.to]}!
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Seu plano foi atualizado. Todos os recursos estão liberados agora.
          </p>
        </div>

        {/* Lista de features */}
        {features.length > 0 && (
          <div className="px-6 pb-2">
            <p
              className="mb-3 text-[10px] font-semibold uppercase tracking-widest"
              style={{ color: 'hsl(220,15%,42%)' }}
            >
              O que você ganhou
            </p>
            <div className="space-y-[10px]">
              {features.map((f, i) => {
                const Icon = f.icon
                return (
                  <div key={i} data-testid="upgrade-feature-item" className="flex items-center gap-3">
                    <span
                      className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg"
                      style={{ background: 'rgba(9,192,224,0.1)', color: '#09C0E0' }}
                    >
                      <Icon size={14} weight="fill" />
                    </span>
                    <span className="flex-1 text-sm text-foreground">{f.text}</span>
                    {i === 0 && (
                      <span
                        className="flex-shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold"
                        style={{
                          background: 'rgba(9,192,224,0.15)',
                          border: '1px solid rgba(9,192,224,0.3)',
                          color: '#09C0E0',
                        }}
                      >
                        Novo
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="flex flex-col gap-2 px-6 py-5">
          <button
            onClick={onDismiss}
            className="w-full rounded-xl py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90 active:opacity-80"
            style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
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
          className="absolute right-3 top-4 flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground"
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
  const lostFeatures = DOWNGRADE_LOST[event.from]

  return (
    <div
      data-testid="plan-change-downgrade-card"
      className="fixed bottom-5 right-5 z-[9999] w-80 overflow-hidden rounded-2xl"
      style={{
        background: 'hsl(240,87%,9%)',
        border: '1px solid hsla(240,87%,18%,0.8)',
        boxShadow: '0 20px 40px -8px rgba(0,0,0,0.6), 0 0 24px rgba(0,0,0,0.3)',
      }}
    >
      {/* Barra âmbar topo */}
      <div
        className="h-[3px] w-full"
        style={{ background: 'linear-gradient(90deg, #92400e, #d97706, #fbbf24)' }}
      />

      <div className="p-5">
        {/* Header */}
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span
              className="mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl"
              style={{ background: 'rgba(217,119,6,0.15)', color: '#d97706' }}
            >
              <Warning size={16} weight="fill" />
            </span>
            <div>
              <div className="mb-1 flex items-center gap-1.5">
                <PlanChip plan={event.from} />
                <ArrowRight size={10} className="text-muted-foreground" />
                <PlanChip plan={event.to} />
              </div>
              <p className="text-sm font-semibold text-foreground">Plano alterado</p>
              <p className="text-xs text-muted-foreground leading-relaxed">
                Alguns recursos foram desativados
              </p>
            </div>
          </div>
          <button
            onClick={onDismiss}
            className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground"
            aria-label="Fechar"
          >
            <X size={12} />
          </button>
        </div>

        {/* Features perdidas */}
        {lostFeatures.length > 0 && (
          <div className="mb-4 space-y-2">
            <p
              className="text-[10px] font-semibold uppercase tracking-widest"
              style={{ color: 'hsl(220,15%,42%)' }}
            >
              Recursos desativados
            </p>
            {lostFeatures.map((f, i) => {
              const Icon = f.icon
              return (
                <div key={i} data-testid="downgrade-lost-feature" className="flex items-center gap-2.5">
                  <X size={11} weight="bold" className="flex-shrink-0 text-red-400/70" />
                  <Icon size={13} weight="fill" className="flex-shrink-0 text-muted-foreground" />
                  <span className="text-xs text-muted-foreground">{f.text}</span>
                </div>
              )
            })}
          </div>
        )}

        {/* Ações */}
        <div className="flex gap-2">
          <a
            href="/billing"
            className="flex-1 rounded-xl py-2 text-center text-xs font-semibold text-white transition-opacity hover:opacity-90"
            style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
          >
            Reativar {PLAN_LABEL[event.from]}
          </a>
          <button
            onClick={onDismiss}
            className="flex-1 rounded-xl py-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
            style={{ border: '1px solid hsl(240,87%,20%)' }}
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
  const styles: Record<Plan, { bg: string; color: string; border: string }> = {
    basico: {
      bg: 'hsla(240,87%,18%,1)',
      color: 'hsl(220,15%,55%)',
      border: 'hsla(240,87%,22%,1)',
    },
    inicial: {
      bg: 'hsla(240,87%,18%,1)',
      color: 'hsl(220,15%,55%)',
      border: 'hsla(240,87%,22%,1)',
    },
    pro: {
      bg: 'rgba(9,192,224,0.12)',
      color: '#09C0E0',
      border: 'rgba(9,192,224,0.25)',
    },
    business: {
      bg: 'rgba(188,227,79,0.1)',
      color: '#BCE34F',
      border: 'rgba(188,227,79,0.25)',
    },
  }
  const s = styles[plan]
  return (
    <span
      className="rounded-full px-2 py-[2px] text-[10px] font-bold uppercase tracking-wider"
      style={{ background: s.bg, color: s.color, border: `1px solid ${s.border}` }}
    >
      {PLAN_LABEL[plan]}
    </span>
  )
}
