import React, { createContext, useContext, useEffect, useState, ReactNode } from 'react'
import { derivePaymentGate } from './paymentGate'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'
import { useAuth } from './AuthContext'
import { Sentry } from '@/shared/lib/sentry'
import { TERMS_RELEASE, TERMS_VERSION, isTermsVersionAccepted } from '@/shared/lib/termsVersion'
import { termsGateState, type TermsGateState } from '@/shared/lib/termsGate'
import { useTermsClock } from './useTermsClock'
import type { DbOrganization, DbProfile, DbSubscription, OrgRole, Plan, PermissionKey } from '@/shared/types/database'

const PLAN_LIMITS: Record<Plan, number> = {
  basico: 200,
  inicial: 450,
  pro: 1300,
  business: 15000,
}

const MEMBER_LIMITS: Record<Plan, number> = {
  basico: 1,
  inicial: 3,
  pro: 10,
  business: 9999,
}

// Exportadas (só pra teste de paridade com plan_resource_limit — ver
// src/contexts/__tests__/planLimits.test.ts) — nenhum outro consumidor deve
// importar direto daqui; leia o limite através do OrgContext normalmente.
// Total de conexões WhatsApp por plano — qualquer combinação de provider
// (nativa/Evolution ou oficial/Meta), sem sub-limite por tipo desde a
// migration 535 (2026-09-30, pedido do usuário: "sem restrição de oficial e
// não oficial"). Espelho manual de plan_resource_limit('whatsapp_instances')
// na migration 535.
export const WHATSAPP_LIMITS: Record<Plan, number> = { basico: 0, inicial: 2, pro: 5, business: 5 }
export const EMAIL_LIMITS: Record<Plan, number> = { basico: 1, inicial: 2, pro: 5, business: 10 }
// Radar de Oportunidades — monitores ativos por plano.
// Mantido em sync com plan_resource_limit('radar_monitors') na migration 191.
export const MONITOR_LIMITS: Record<Plan, number> = { basico: 1, inicial: 3, pro: 10, business: 9999 }
// Fluxos PLUS — automações visuais. Manter em sync com migration 230 e _shared/plan-limits.ts
export const FLOW_AUTOMATIONS_LIMITS: Record<Plan, number> = { basico: 1, inicial: 5, pro: 10, business: 25 }
// Gatilhos de automação (não conta is_system). Manter em sync com migration 417.
export const TRIGGERS_LIMITS: Record<Plan, number> = { basico: 1, inicial: 5, pro: 10, business: 25 }
// Recorrências de campanha ATIVAS (enabled=true; encerradas não contam).
// Manter em sync com a migration 452 e _shared/plan-limits.ts
export const CAMPAIGN_SCHEDULES_LIMITS: Record<Plan, number> = { basico: 1, inicial: 3, pro: 10, business: 25 }
// WhatsApp API Oficial (Meta) — Fase 2, Bloco 1. Manter em sync com
// plan_resource_limit() na migration 524.
// Templates aprovados cadastrados por org (básico não tem acesso ao canal oficial).
export const TEMPLATE_LIMITS: Record<Plan, number> = { basico: 0, inicial: 10, pro: 30, business: 100 }
// Automações (triggers clássicos + Fluxos PLUS) que usam uma conexão
// oficial — cada motor conta separadamente contra este mesmo teto.
export const OFFICIAL_AUTOMATION_LIMITS: Record<Plan, number> = { basico: 0, inicial: 2, pro: 5, business: 15 }
// Campanhas de WhatsApp DISPARADAS por ciclo (não é nº de mensagens — cada
// campanha conta 1). Só WhatsApp; e-mail continua ilimitado. Automações/Fluxos
// não contam nessa cota. Manter em sync com migration 279 e _shared/plan-limits.ts
const WHATSAPP_CAMPAIGN_LIMITS: Record<Plan, number> = { basico: 0, inicial: 50, pro: 150, business: 250 }
// Capacidade da BASE de leads (quantos leads a org GUARDA ao mesmo tempo —
// nunca reseta, eixo distinto de leadsLimit/leadsUsed que é a captura por
// ciclo). Manter em sync com leads_storage_cap_for_plan() (migration 293, valores atuais na 298).
export const STORAGE_CAP_LIMITS: Record<Plan, number> = { basico: 1500, inicial: 3500, pro: 10000, business: 25000 }

const CYCLE_DAYS = 30

interface OrgContextValue {
  org: DbOrganization | null
  subscription: DbSubscription | null
  profile: DbProfile | null
  loading: boolean
  termsAccepted: boolean
  // ok | notice (aviso, não bloqueia) | blocking (modal). Ver shared/lib/termsGate.ts.
  termsState: TermsGateState
  acceptTerms: () => Promise<void>
  leadsUsed: number
  leadsLimit: number          // limite base do plano (sem extras)
  extraLeads: number          // pacotes extras comprados, validos no ciclo atual
  effectiveLeadsLimit: number // leadsLimit + extraLeads (real disponivel)
  leadsPercent: number        // % sobre effectiveLeadsLimit
  leadsRemaining: number      // effectiveLeadsLimit - leadsUsed (>= 0)
  isOverLeadsLimit: boolean   // leadsUsed >= effectiveLeadsLimit — bloqueia captura
  isNearLeadsLimit: boolean   // leadsUsed >= 80% — mostra sugestao de top-up
  // Capacidade da BASE (eixo "estoque", nunca reseta — distinto de leadsUsed/leadsLimit)
  leadsStored: number
  leadsStorageCap: number | null   // null = ilimitado (ação manual de admin)
  storagePercent: number           // % sobre leadsStorageCap (0 se ilimitado)
  isOverStorageCap: boolean        // bloqueia CRIAÇÃO de leads novos (nunca apaga)
  isNearStorageCap: boolean        // >= 80% do teto — sugestão de liberar espaço/upgrade
  plan: Plan
  canUseWhatsApp: boolean
  whatsappLimit: number
  emailLimit: number
  monitorLimit: number        // limite de monitores ativos do Radar para o plano atual
  // Cota de campanhas de WhatsApp disparadas no ciclo (não é volume de mensagens)
  whatsappCampaignsUsed: number
  whatsappCampaignLimit: number          // limite base do plano (sem extras)
  extraWhatsappCampaigns: number         // campanhas extras compradas (nunca expiram)
  effectiveWhatsappCampaignLimit: number // whatsappCampaignLimit + extraWhatsappCampaigns
  whatsappCampaignsRemaining: number     // effectiveWhatsappCampaignLimit - used (>= 0)
  whatsappCampaignPercent: number        // % sobre effectiveWhatsappCampaignLimit
  isOverWhatsappCampaignLimit: boolean
  isNearWhatsappCampaignLimit: boolean
  whatsappCampaignCycleStart: Date | null
  whatsappCampaignCycleResetDate: Date | null
  whatsappCampaignDaysUntilReset: number | null
  // Cycle info
  cycleStart: Date | null
  cycleResetDate: Date | null
  daysUntilReset: number | null
  // Subscription state
  needsPlan: boolean      // sem plano pago — redireciona para /billing?welcome=true
  isInGrace: boolean      // pagamento falhou mas ainda no grace period de 3 dias
  isOverdue: boolean      // grace period expirado — bloqueia igual a sem plano
  graceDaysLeft: number   // dias restantes no grace period (0 se não estiver em grace)
  planChangeEvent: { from: Plan; to: Plan } | null
  dismissPlanChangeEvent: () => void
  refetch: () => void
  extraAiQualifications: number // pacotes extras de qualificações IA comprados (nunca expiram)
  // Multi-usuário
  currentRole: OrgRole       // papel do usuário logado: 'owner' | 'admin' | 'member'
  isAdmin: boolean           // owner ou admin — acesso total
  memberLimit: number        // limite de membros para o plano atual
  flowAutomationsLimit: number // limite de Fluxos PLUS para o plano atual
  triggersLimit: number      // limite de gatilhos de automação para o plano atual (não conta is_system)
  campaignSchedulesLimit: number // limite de recorrências de campanha ativas para o plano atual
  templateLimit: number      // limite de templates do WhatsApp oficial para o plano atual
  officialAutomationLimit: number   // limite de automações usando conexão oficial para o plano atual
  hasPermission: (key: PermissionKey) => boolean
}

const OrgContext = createContext<OrgContextValue | null>(null)

export function OrgProvider({ children }: { children: ReactNode }) {
  const { user, handleRemovedAccount } = useAuth()
  const qc = useQueryClient()
  // Aba aberta atravessando a vigência dos termos: força o render que recalcula `termsState` (aviso → bloqueante).
  useTermsClock(TERMS_RELEASE.effectiveAt)
  const [org, setOrg] = useState<DbOrganization | null>(null)
  const [subscription, setSubscription] = useState<DbSubscription | null>(null)
  const [profile, setProfile] = useState<DbProfile | null>(null)
  const [loading, setLoading] = useState(true)
  const [tick, setTick] = useState(0)
  // Veredito do banco (check_subscription_active) para a org logada — null = ainda não consultado ou a
  // consulta falhou. A tela soma esse veredito à regra local (ver paymentGate.ts).
  const [serverPaymentStatus, setServerPaymentStatus] = useState<string | null>(null)
  const prevUserIdRef = React.useRef<string | undefined>(undefined)
  const prevPlanRef = React.useRef<Plan | undefined>(undefined)
  // true assim que o perfil carrega com sucesso pela primeira vez nesta
  // sessão — nunca volta a false. Distingue "conta nova, perfil ainda não
  // criado pelo trigger" (hadProfileRef=false, não faz nada) de "sessão já
  // tinha perfil e agora sumiu" (hadProfileRef=true → conta removida).
  const hadProfileRef = React.useRef(false)
  const [planChangeEvent, setPlanChangeEvent] = useState<{ from: Plan; to: Plan } | null>(null)

  useEffect(() => {
    if (!user) {
      prevUserIdRef.current = undefined
      prevPlanRef.current = undefined
      setOrg(null)
      setSubscription(null)
      setProfile(null)
      setPlanChangeEvent(null)
      setLoading(false)
      // Limpa todo o cache do React Query ao fazer logout — impede que dados
      // do usuário anterior vazem para o próximo usuário na mesma sessão
      qc.clear()
      return
    }

    const userChanged = prevUserIdRef.current !== user.id
    prevUserIdRef.current = user.id

    // Reseta estado imediatamente ao trocar de usuário (evita flash de dados do usuário anterior).
    // Em re-fetches manuais (tick++) mantém dados anteriores visíveis sem spinner.
    if (userChanged) {
      setOrg(null)
      setSubscription(null)
      setProfile(null)
      setLoading(true)
      // Reseta o ref de plano para evitar comparação cruzada entre usuários:
      // sem isso, o plan do usuário anterior poderia disparar um downgrade falso
      // quando qualquer UPDATE chega via Realtime para o novo usuário.
      prevPlanRef.current = undefined
    } else if (!org) {
      setLoading(true)
    }

    let ignore = false

    async function load() {
      // Garante que setLoading(false) sempre é chamado mesmo se a RPC travar na rede.
      // Sem isso, uma conexão instável deixa loading=true para sempre, bloqueando o app.
      let resolved = false

      const timeoutId = setTimeout(() => {
        if (!resolved && !ignore) {
          resolved = true
          setLoading(false)
        }
      }, 8000)

      try {
        // Uma única chamada ao banco retorna profile + org + subscription via JOIN,
        // eliminando o waterfall de 2 round trips sequenciais (300-500ms economizados).
        const { data, error } = await supabase.rpc('get_my_org_context')
        clearTimeout(timeoutId)

        if (resolved || ignore) return
        resolved = true

        if (error || !data) {
          // Achado 17.1: falha real (rede/RLS/RPC fora do ar) chegava aqui
          // e ficava indistinguível de "usuário sem org" — nenhum log, nenhum
          // Sentry, org/profile ficam null e o resto do app degrada em
          // silêncio (permissões, gates de assinatura, etc.).
          if (error) {
            console.error('[OrgContext] get_my_org_context falhou:', error.message)
            Sentry.captureException(error, { tags: { context: 'get_my_org_context' } })
          }
          setLoading(false)
          return
        }

        const ctx = data as { profile: DbProfile | null; org: DbOrganization | null; subscription: DbSubscription | null }
        const profile = ctx.profile
        const orgData = ctx.org
        const subData = ctx.subscription

        if (!profile) {
          setLoading(false)
          if (hadProfileRef.current) {
            // Sessão já tinha perfil carregado nesta sessão e agora sumiu —
            // a conta foi removida/deletada enquanto a pessoa estava logada.
            setProfile(null)
            setOrg(null)
            setSubscription(null)
            handleRemovedAccount()
          }
          return
        }

        hadProfileRef.current = true
        setProfile(profile)
        setOrg(orgData ?? null)
        setSubscription(subData ?? null)
        setLoading(false)

        if (orgData) {
          Sentry.setTag('org_id', orgData.id)
          Sentry.setTag('org_plan', orgData.plan)
        }

        // Inicializa o ref com o plano atual para que mudanças futuras via Realtime
        // possam ser comparadas. Não dispara notificação no carregamento inicial.
        if (orgData?.plan && prevPlanRef.current === undefined) {
          prevPlanRef.current = orgData.plan as Plan
        }
      } catch {
        clearTimeout(timeoutId)
        if (!resolved && !ignore) {
          resolved = true
          setLoading(false)
        }
      }
    }

    load()
    return () => { ignore = true }
  }, [user, tick])

  // Revalida o perfil sempre que a aba volta a ficar em foco — cobre o caso
  // de alguém que estava com o app aberto no momento em que foi removido.
  useEffect(() => {
    if (!user) return
    function handleVisibility() {
      if (document.visibilityState === 'visible') {
        setTick(t => t + 1)
      }
    }
    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [user])

  // Realtime — atualiza permissões do perfil em tempo real
  // Necessário para que um membro veja mudanças de permissão imediatamente,
  // sem precisar recarregar, quando o dono altera via painel de permissões.
  useEffect(() => {
    if (!user?.id) return
    const channel = supabase
      .channel(`profile-perms-${user.id}`)
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'profiles',
        filter: `id=eq.${user.id}`,
      }, (payload) => {
        setProfile(prev => prev ? { ...prev, ...(payload.new as DbProfile) } : payload.new as DbProfile)
      })
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [user?.id])

  // Realtime — mantém org e subscription sincronizados sem reload
  // Crítico para: troca de plano via Stripe, downgrade/upgrade, grace period
  useEffect(() => {
    if (!org?.id) return
    const channel = supabase
      .channel(`org-rt-${org.id}`)
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'organizations',
        filter: `id=eq.${org.id}`,
      }, (payload) => {
        const newOrg = payload.new as DbOrganization
        const prevPlan = prevPlanRef.current
        const newPlan = newOrg.plan as Plan

        if (prevPlan !== undefined && newPlan && prevPlan !== newPlan) {
          setPlanChangeEvent({ from: prevPlan, to: newPlan })
        }

        prevPlanRef.current = newPlan
        setOrg(newOrg)
      })
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'subscriptions',
        filter: `org_id=eq.${org.id}`,
      }, (payload) => {
        if (payload.eventType === 'DELETE') {
          setSubscription(null)
        } else {
          setSubscription(payload.new as DbSubscription)
        }
      })
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [org?.id])

  // Rede de segurança pro Realtime de suspensão: o Realtime self-hosted não
  // tem replay/retry — um evento postgres_changes ocasionalmente perdido
  // deixa o usuário com acesso liberado numa org já suspensa até recarregar
  // a página. Poll leve fecha essa lacuna em no máximo ~45s sem depender do
  // Realtime — inclui também as colunas de cota (leads/extras/WhatsApp) pelo
  // mesmo motivo: uma concessão manual do SuperAdmin (achado desta sessão) ou
  // um top-up processado pelo webhook da Stripe só apareciam pro usuário após
  // recarregar a página, já que essas colunas não fazem parte de nenhum
  // evento de Realtime hoje.
  useEffect(() => {
    if (!org?.id) return
    const orgId = org.id
    const interval = setInterval(async () => {
      const { data } = await supabase
        .from('organizations')
        .select('suspended_at, suspended_reason, leads_used, leads_limit, extra_leads, extra_ai_qualifications, whatsapp_campaigns_used, whatsapp_campaign_limit')
        .eq('id', orgId)
        .maybeSingle()
      if (data) {
        // Achado 16.5: `{...prev, ...data}` criava um objeto NOVO a cada
        // 45s mesmo quando nenhuma das colunas polladas mudou de verdade —
        // como `org` é o value do Context, qualquer nova referência
        // re-renderiza toda a árvore de consumidores do useOrg() a cada
        // ciclo. Só monta objeto novo quando algo realmente mudou.
        setOrg(prev => {
          if (!prev || prev.id !== orgId) return prev
          const changed = (Object.keys(data) as (keyof typeof data)[]).some(k => prev[k] !== data[k])
          return changed ? { ...prev, ...data } : prev
        })
      }
    }, 45_000)
    return () => clearInterval(interval)
  }, [org?.id])

  // Veredito do banco sobre o pagamento (check_subscription_active, que só aceita a PRÓPRIA org para um
  // usuário logado). A regra local sozinha deixava a tela liberada enquanto o banco já recusava as escritas:
  // trial de admin expirado, relógio do navegador e carência vencendo com a página aberta (Fase A3c,
  // 2026-10-04). Consulta na hora e a cada 45 s (mesma cadência do poll de suspensão acima) e de novo quando o
  // status/carência da assinatura muda ou a aba volta ao foco (tick). Erro de rede mantém o último valor:
  // sem veredito vale só a regra local, como antes. Só atualiza o estado quando o valor muda (sem rajada de
  // renderizações em toda a árvore de useOrg()).
  useEffect(() => {
    if (!org?.id) {
      setServerPaymentStatus(null)
      return
    }
    const orgId = org.id
    let ignore = false
    async function checkPayment() {
      const { data, error } = await supabase.rpc('check_subscription_active', { p_org_id: orgId })
      if (ignore || error || typeof data !== 'string') return
      setServerPaymentStatus(prev => (prev === data ? prev : data))
    }
    checkPayment()
    const interval = setInterval(checkPayment, 45_000)
    return () => {
      ignore = true
      clearInterval(interval)
    }
  }, [org?.id, subscription?.status, subscription?.grace_period_end, tick])

  const plan: Plan = org?.plan ?? 'basico'
  const leadsUsed = org?.leads_used ?? 0           // consumidos do PLANO (reseta no ciclo)
  const leadsLimit = org?.leads_limit ?? PLAN_LIMITS[plan]
  // Extras: saldo persistente (migration 034 — nao reseta no ciclo).
  // Consumo so toca aqui depois que o plano esgotou (leads_used == leads_limit).
  const extraLeads = org?.extra_leads ?? 0
  const planRemaining = Math.max(0, leadsLimit - leadsUsed)
  const effectiveLeadsLimit = leadsLimit + extraLeads
  const leadsRemaining = planRemaining + extraLeads
  // % sobre o total que o user tem direito (plano + extras)
  const leadsPercent = effectiveLeadsLimit > 0
    ? Math.min(100, Math.round((leadsUsed / effectiveLeadsLimit) * 100))
    : 0
  const isOverLeadsLimit = leadsRemaining <= 0 && effectiveLeadsLimit > 0
  // Aviso amigavel quando o plano esta no limite E nao tem extras
  // OU quando o user esta a < 100 leads totais de estourar tudo
  const isNearLeadsLimit = !isOverLeadsLimit && (
    (extraLeads === 0 && leadsUsed >= leadsLimit * 0.8) ||
    leadsRemaining < 100
  )
  // Capacidade da base — leads_storage_cap NULL no banco (org já carregada)
  // significa ilimitado de propósito (ação de admin); org ainda não
  // carregada (org === null) cai no fallback do plano via ??, nunca em
  // "ilimitado" por acidente.
  const leadsStored = (org as DbOrganization & { leads_stored?: number })?.leads_stored ?? 0
  const leadsStorageCapRaw = (org as DbOrganization & { leads_storage_cap?: number | null } | null)?.leads_storage_cap
  const isUnlimitedStorage = org != null && leadsStorageCapRaw === null
  const leadsStorageCap = isUnlimitedStorage ? null : (leadsStorageCapRaw ?? STORAGE_CAP_LIMITS[plan])
  const storagePercent = (!isUnlimitedStorage && leadsStorageCap && leadsStorageCap > 0)
    ? Math.min(100, Math.round((leadsStored / leadsStorageCap) * 100))
    : 0
  const isOverStorageCap = !isUnlimitedStorage && leadsStorageCap != null && leadsStored >= leadsStorageCap
  const isNearStorageCap = !isUnlimitedStorage && !isOverStorageCap && leadsStorageCap != null && leadsStored >= leadsStorageCap * 0.8

  // Migration 536: limite EFETIVO é o override da org (Business sob medida)
  // quando definido, senão o padrão do plano -- mesma lógica de COALESCE já
  // usada no banco (get_org_resource_limit).
  const canUseWhatsApp = (org?.whatsapp_instances_limit ?? WHATSAPP_LIMITS[plan]) > 0
  const whatsappLimit = org?.whatsapp_instances_limit ?? WHATSAPP_LIMITS[plan]
  const emailLimit = org?.email_configs_limit ?? EMAIL_LIMITS[plan]
  const monitorLimit = org?.radar_monitors_limit ?? MONITOR_LIMITS[plan]

  // Cota de campanhas de WhatsApp — mesmo padrão de leads (plano + extras
  // persistentes, migration 279). Colunas chegam via get_my_org_context()
  // (to_jsonb(o) já inclui tudo de organizations), não estão no tipo
  // DbOrganization por serem "extras" no mesmo estilo de extra_leads.
  const whatsappCampaignsUsed = (org as DbOrganization & { whatsapp_campaigns_used?: number })?.whatsapp_campaigns_used ?? 0
  const whatsappCampaignLimit = (org as DbOrganization & { whatsapp_campaign_limit?: number })?.whatsapp_campaign_limit ?? WHATSAPP_CAMPAIGN_LIMITS[plan]
  const extraWhatsappCampaigns = (org as DbOrganization & { extra_whatsapp_campaigns?: number })?.extra_whatsapp_campaigns ?? 0
  const whatsappCampaignPlanRemaining = Math.max(0, whatsappCampaignLimit - whatsappCampaignsUsed)
  const effectiveWhatsappCampaignLimit = whatsappCampaignLimit + extraWhatsappCampaigns
  const whatsappCampaignsRemaining = whatsappCampaignPlanRemaining + extraWhatsappCampaigns
  // Sem o "&& effectiveWhatsappCampaignLimit > 0": org do básico (limite 0, sem
  // extra) tem effectiveLimit 0 e remaining 0 — precisa reportar over-limit
  // mesmo assim, senão nunca bloqueia quem não tem cota nenhuma.
  const isOverWhatsappCampaignLimit = whatsappCampaignsRemaining <= 0
  // % sobre o total que a org tem direito (plano + extras) — mesmo cálculo de leadsPercent
  const whatsappCampaignPercent = effectiveWhatsappCampaignLimit > 0
    ? Math.min(100, Math.round((whatsappCampaignsUsed / effectiveWhatsappCampaignLimit) * 100))
    : 0
  // Aviso de 80% calculado sobre o limite EFETIVO (plano + extras) — reusa
  // whatsappCampaignPercent em vez de exigir extraWhatsappCampaigns === 0, senão
  // orgs que já compraram cota extra nunca veem o aviso mesmo perto do limite real.
  const isNearWhatsappCampaignLimit = whatsappCampaignPercent >= 80 && !isOverWhatsappCampaignLimit

  // Cycle calculations
  const cycleStart = org?.leads_cycle_start ? new Date(org.leads_cycle_start) : null
  const cycleResetDate = cycleStart
    ? new Date(cycleStart.getTime() + CYCLE_DAYS * 24 * 60 * 60 * 1000)
    : null
  const daysUntilReset = cycleResetDate
    ? Math.max(0, Math.ceil((cycleResetDate.getTime() - Date.now()) / (24 * 60 * 60 * 1000)))
    : null

  // Ciclo da cota de campanhas de WhatsApp — mesmo cálculo, fonte diferente
  // (renova no aniversário da assinatura via webhook Stripe; fallback de 30
  // dias rolantes na RPC try_count_whatsapp_campaign_dispatch pra quem não
  // tem Stripe real).
  const whatsappCampaignCycleStartRaw = (org as DbOrganization & { whatsapp_campaign_cycle_start?: string })?.whatsapp_campaign_cycle_start
  const whatsappCampaignCycleStart = whatsappCampaignCycleStartRaw ? new Date(whatsappCampaignCycleStartRaw) : null
  const whatsappCampaignCycleResetDate = whatsappCampaignCycleStart
    ? new Date(whatsappCampaignCycleStart.getTime() + CYCLE_DAYS * 24 * 60 * 60 * 1000)
    : null
  const whatsappCampaignDaysUntilReset = whatsappCampaignCycleResetDate
    ? Math.max(0, Math.ceil((whatsappCampaignCycleResetDate.getTime() - Date.now()) / (24 * 60 * 60 * 1000)))
    : null

  // Estado da assinatura (needsPlan / isInGrace / isOverdue): regra em paymentGate.ts, que SOMA o veredito
  // do banco (serverPaymentStatus) à regra local — ver o efeito do check_subscription_active acima.
  // Os comentários históricos dos status que bloqueiam (achado 5.1 do Ultimate Code Review: 'incomplete'/
  // 'incomplete_expired'/'canceling'; trial cancelado sem Stripe) foram para lá junto com a regra.
  const { needsPlan, isInGrace, isOverdue, gracePeriodEnd } = derivePaymentGate(
    subscription, serverPaymentStatus, new Date(), loading,
  )

  const graceDaysLeft = isInGrace && gracePeriodEnd
    ? Math.max(0, Math.ceil((gracePeriodEnd.getTime() - Date.now()) / (24 * 60 * 60 * 1000)))
    : 0

  // TERMS_VERSION (ex: '2026-07-accept') = aceite explícito pelo usuário
  // '<ano>-<mes>' (sem sufixo '-accept') = backfill retroativo da migration 093 — exige aceite
  // Igualdade OU versão mais nova: ver isTermsVersionAccepted (aba desatualizada não pode pedir aceite de novo)
  const termsAccepted = !loading && isTermsVersionAccepted(profile?.terms_version)
  // Sem perfil carregado não há o que avisar nem bloquear (mesma razão do guard do TermsGate: não abrir modal para quem já aceitou).
  const termsState: TermsGateState = loading || !profile
    ? 'ok'
    : termsGateState({
        acceptedVersion: profile.terms_version,
        hasEverAccepted: !!profile.accepted_terms_at,
        now: new Date(),
      })

  function dismissPlanChangeEvent() {
    setPlanChangeEvent(null)
  }

  // Helper de dev — permite disparar notificação manualmente via console/testes
  // Tree-shaken pelo Vite em produção (import.meta.env.DEV → false → dead code)
  if (import.meta.env.DEV) {
    ;(window as Window & { __setPlanChangeEvent?: typeof setPlanChangeEvent }).__setPlanChangeEvent = setPlanChangeEvent
  }

  // Fase 2 da auditoria de veracidade/LGPD (2026-07-30): antes era um UPDATE
  // direto em profiles — sobrescrevia o aceite anterior (sem histórico) e não
  // registrava IP/user-agent, tornando o registro repudiável (o próprio
  // usuário conseguia reescrever accepted_terms_at via PATCH no PostgREST).
  // Agora passa pela Edge Function record-terms-acceptance, que captura o IP
  // real (o client não tem acesso confiável a ele) e chama a RPC
  // record_terms_acceptance (migration 339, SECURITY DEFINER, append-only em
  // terms_acceptances). O UPDATE direto em profiles agora é bloqueado pra
  // authenticated (REVOKE + trigger, migration 339).
  async function acceptTerms() {
    if (!user) return
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) throw new Error('Sessão expirada — faça login novamente.')

    const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/record-terms-acceptance`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
        'Authorization': `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ version: TERMS_VERSION, context: 'gate' }),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body.error ?? 'Erro ao registrar aceite dos termos')

    const now = new Date().toISOString()
    setProfile(p => p ? { ...p, accepted_terms_at: now, terms_version: TERMS_VERSION } : p)
  }

  const extraAiQualifications = org?.extra_ai_qualifications ?? 0
  const currentRole: OrgRole = (profile?.role ?? 'member') as OrgRole
  const isAdmin = currentRole === 'owner' || currentRole === 'admin'
  const memberLimit = MEMBER_LIMITS[plan]
  const flowAutomationsLimit = org?.flow_automations_limit ?? FLOW_AUTOMATIONS_LIMITS[plan]
  const triggersLimit = org?.triggers_limit ?? TRIGGERS_LIMITS[plan]
  const campaignSchedulesLimit = org?.campaign_schedules_limit ?? CAMPAIGN_SCHEDULES_LIMITS[plan]
  const templateLimit = org?.whatsapp_templates_limit ?? TEMPLATE_LIMITS[plan]
  const officialAutomationLimit = org?.official_automations_limit ?? OFFICIAL_AUTOMATION_LIMITS[plan]

  function hasPermission(key: PermissionKey): boolean {
    if (currentRole === 'owner') return true
    const perms = (profile?.permissions ?? {}) as Partial<Record<PermissionKey, boolean>>
    const explicit = perms[key]
    if (explicit !== undefined) return explicit
    if (currentRole === 'admin') return true
    return (
      key === 'can_manage_campaigns' ||
      key === 'can_manage_forms' ||
      key === 'can_access_radar' ||
      key === 'can_access_pipeline' ||
      key === 'can_access_calendar' ||
      key === 'can_access_smart_lists' ||
      key === 'can_enrich_leads'
    )
  }

  return (
    <OrgContext.Provider value={{
      org,
      subscription,
      profile,
      loading,
      termsAccepted,
      termsState,
      acceptTerms,
      leadsUsed,
      leadsLimit,
      extraLeads,
      effectiveLeadsLimit,
      leadsPercent,
      leadsRemaining,
      isOverLeadsLimit,
      isNearLeadsLimit,
      leadsStored,
      leadsStorageCap,
      storagePercent,
      isOverStorageCap,
      isNearStorageCap,
      plan,
      canUseWhatsApp,
      whatsappLimit,
      emailLimit,
      monitorLimit,
      whatsappCampaignsUsed,
      whatsappCampaignLimit,
      extraWhatsappCampaigns,
      effectiveWhatsappCampaignLimit,
      whatsappCampaignsRemaining,
      whatsappCampaignPercent,
      isOverWhatsappCampaignLimit,
      isNearWhatsappCampaignLimit,
      whatsappCampaignCycleStart,
      whatsappCampaignCycleResetDate,
      whatsappCampaignDaysUntilReset,
      cycleStart,
      cycleResetDate,
      daysUntilReset,
      needsPlan,
      isInGrace,
      isOverdue,
      graceDaysLeft,
      planChangeEvent,
      dismissPlanChangeEvent,
      refetch: () => setTick(t => t + 1),
      extraAiQualifications,
      currentRole,
      isAdmin,
      memberLimit,
      flowAutomationsLimit,
      triggersLimit,
      campaignSchedulesLimit,
      templateLimit,
      officialAutomationLimit,
      hasPermission,
    }}>
      {children}
    </OrgContext.Provider>
  )
}

export function useOrg() {
  const ctx = useContext(OrgContext)
  if (!ctx) throw new Error('useOrg must be used within OrgProvider')
  return ctx
}
