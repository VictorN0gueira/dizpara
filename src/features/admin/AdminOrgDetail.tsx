import { useState, useEffect, useRef } from 'react'
import { useParams, useNavigate, Link } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  ArrowLeft, ArrowRight, Buildings, CircleNotch, Prohibit, CheckCircle, PencilSimple,
  CreditCard, Users, Lightning, Warning, Trash, ArrowsClockwise,
  WhatsappLogo, EnvelopeSimple, WifiHigh, WifiSlash, QrCode, SmileyXEyes,
  GoogleLogo, Plugs, Timer, Gift, ClockCounterClockwise, Brain, Plus, Minus, Eye, EyeSlash,
  Database, Thermometer,
} from '@phosphor-icons/react'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/shared/ui/dialog'
import { supabase } from '@/shared/lib/supabase'
import { adminCall, adminRead } from '@/shared/lib/admin'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { CustomSelect } from '@/shared/ui/custom-select'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import { TransferMemberDialog } from '@/features/admin/components/TransferMemberDialog'
import { OrgResourceLimitsCard } from '@/features/admin/components/OrgResourceLimitsCard'
import { OrgIntegrationsSection } from '@/features/admin/components/OrgIntegrationsSection'
import type { Plan } from '@/shared/types/database'
import { PLAN_DISPLAY_NAMES } from '@/shared/lib/planFeatures'
import { getWarmupState } from '@/shared/lib/warmup'

const ROLE_LABELS: Record<string, string> = { owner: 'Dono', admin: 'Admin', member: 'Vendedor' }
const ROLE_COLORS: Record<string, string> = {
  owner: 'bg-purple-100 text-purple-700',
  admin: 'bg-blue-100 text-blue-700',
  member: 'bg-zinc-100 text-zinc-600',
}

const WARMUP_DAY_CHIPS: { label: string; day: number }[] = [
  { label: 'Dia 1', day: 1 },
  { label: 'Dia 3', day: 3 },
  { label: 'Dia 5', day: 5 },
  { label: 'Dia 7', day: 7 },
  { label: 'Dia 9', day: 9 },
  { label: 'Maduro', day: 11 },
]

interface OrgDetail {
  id: string
  name: string
  slug: string
  plan: Plan
  leads_used: number
  leads_limit: number
  extra_leads: number
  extra_ai_qualifications: number
  leads_cycle_start: string | null
  leads_storage_cap: number | null
  leads_stored: number
  whatsapp_campaigns_used: number
  whatsapp_campaign_limit: number
  whatsapp_campaign_cycle_start: string | null
  suspended_at: string | null
  suspended_reason: string | null
  official_whatsapp_blocked: boolean
  official_whatsapp_blocked_reason: string | null
  official_whatsapp_blocked_at: string | null
  created_at: string
  // Migration 536: limites customizados por org (Business "sob medida") --
  // NULL = usa o padrão do plan_resource_limit() do plano, número = override.
  email_configs_limit: number | null
  whatsapp_instances_limit: number | null
  flow_automations_limit: number | null
  triggers_limit: number | null
  radar_monitors_limit: number | null
  campaign_schedules_limit: number | null
  whatsapp_templates_limit: number | null
  official_automations_limit: number | null
}

interface SubDetail {
  org_id: string
  plan: Plan
  status: string
  stripe_subscription_id: string | null
  current_period_end: string | null
  grace_period_end: string | null
}

interface UserRow {
  id: string
  name: string
  role: string
  created_at: string
  email?: string | null
}

interface OrgCountStats {
  leads_count: number
  campaigns_count: number
  last_activity: string | null
}

interface WaInstance {
  id: string
  instance_name: string
  phone_number: string | null
  status: 'connected' | 'disconnected' | 'qr_pending' | 'error'
  connected_at: string | null
  // Fase 9.2 do plano Anti-ban v3
  risk_profile: 'conservador' | 'equilibrado' | 'agressivo' | 'livre'
  throttle_reason: string | null
  throttle_until: string | null
  // Bloco 7 (Fase 2): diferenciar Meta de Evolution e habilitar reconciliação de webhook
  provider: 'evolution' | 'meta_official'
  webhook_registered: boolean
  phone_number_id: string | null
}

interface EmailCfg {
  id: string
  name: string
  provider: 'smtp' | 'gmail'
  from_email: string
  smtp_host: string | null
  is_verified: boolean
  created_at: string
}

interface RefundHistoryEntry {
  id: string
  refund_amount_cents: number
  card_fingerprint: string | null
  billing_email: string | null
  account_email: string | null
  ip_address: string | null
  stripe_refund_id: string
  created_at: string
  seen_elsewhere: boolean
}

interface AuditLogEntry {
  id: string
  created_at: string
  action: string
  admin_id?: string
  before?: Record<string, unknown>
  after?: Record<string, unknown>
  metadata?: Record<string, unknown>
}

const PLAN_OPTIONS: Plan[] = ['basico', 'inicial', 'pro', 'business']
const PLAN_LABELS: Record<Plan, string> = PLAN_DISPLAY_NAMES

export default function AdminOrgDetail() {
  const { id: orgId = '' } = useParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { confirm, dialog } = useAlertDialog()

  const [editPlan, setEditPlan] = useState(false)
  const [newPlan, setNewPlan] = useState<Plan>('inicial')
  const [newLimit, setNewLimit] = useState('')
  const [newPlanReason, setNewPlanReason] = useState('')
  const [editLeads, setEditLeads] = useState(false)
  const [leadsLimitInput, setLeadsLimitInput] = useState('')
  const [editStorageCap, setEditStorageCap] = useState(false)
  const [storageCapInput, setStorageCapInput] = useState('')
  const [storageCapUnlimited, setStorageCapUnlimited] = useState(false)
  const [editWhatsappCampaigns, setEditWhatsappCampaigns] = useState(false)
  const [whatsappCampaignLimitInput, setWhatsappCampaignLimitInput] = useState('')
  const [editName, setEditName] = useState(false)
  const [nameInput, setNameInput] = useState('')
  const [showDeleteDialog, setShowDeleteDialog] = useState(false)
  const [deleteConfirmName, setDeleteConfirmName] = useState('')

  const isValidOrgId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orgId)

  const { data: org, isLoading } = useQuery<OrgDetail | null>({
    queryKey: ['admin-org', orgId],
    enabled: isValidOrgId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('organizations')
        .select('id, name, slug, plan, leads_used, leads_limit, extra_leads, extra_ai_qualifications, leads_cycle_start, leads_storage_cap, leads_stored, whatsapp_campaigns_used, whatsapp_campaign_limit, whatsapp_campaign_cycle_start, suspended_at, suspended_reason, official_whatsapp_blocked, official_whatsapp_blocked_reason, official_whatsapp_blocked_at, created_at, email_configs_limit, whatsapp_instances_limit, flow_automations_limit, triggers_limit, radar_monitors_limit, campaign_schedules_limit, whatsapp_templates_limit, official_automations_limit')
        .eq('id', orgId)
        .maybeSingle()
      if (error) throw error
      return data as OrgDetail | null
    },
  })

  const { data: sub } = useQuery<SubDetail | null>({
    queryKey: ['admin-org-sub', orgId],
    queryFn: async () => {
      const { data } = await supabase
        .from('subscriptions')
        .select('org_id, plan, status, stripe_subscription_id, current_period_end, grace_period_end')
        .eq('org_id', orgId)
        .maybeSingle()
      return data as SubDetail | null
    },
    enabled: !!orgId,
  })

  const { data: orgStats } = useQuery<OrgCountStats>({
    queryKey: ['admin-org-counts', orgId],
    queryFn: () => adminRead<OrgCountStats>('get_org_stats', { org_id: orgId }),
    enabled: !!orgId,
    staleTime: 30_000,
  })

  const { data: usersWithEmail = [] } = useQuery<UserRow[]>({
    queryKey: ['admin-org-users-email', orgId],
    queryFn: async () => {
      const result = await adminRead<{ data: UserRow[] }>('list_org_users_with_email', { org_id: orgId })
      return result.data ?? []
    },
    enabled: !!orgId,
    staleTime: 60_000,
  })

  const { data: waInstances = [] } = useQuery<WaInstance[]>({
    queryKey: ['admin-org-wa', orgId],
    queryFn: async () => {
      const result = await adminRead<{ data: WaInstance[] }>('get_org_wa_instances', { org_id: orgId })
      return result.data ?? []
    },
    enabled: !!orgId,
    staleTime: 10_000,
  })

  const { data: emailConfigs = [] } = useQuery<EmailCfg[]>({
    queryKey: ['admin-org-email', orgId],
    queryFn: async () => {
      const result = await adminRead<{ data: EmailCfg[] }>('get_org_email_configs', { org_id: orgId })
      return result.data ?? []
    },
    enabled: !!orgId,
    staleTime: 10_000,
  })

  const { data: refundHistory } = useQuery<{ refunds: RefundHistoryEntry[]; refund_exceptions_granted: number }>({
    queryKey: ['admin-org-refunds', orgId],
    queryFn: () => adminRead('get_org_refund_history', { org_id: orgId }),
    enabled: !!orgId,
    staleTime: 10_000,
  })

  // Realtime — atualiza conexões sem refresh manual
  useEffect(() => {
    if (!orgId) return
    const ch = supabase
      .channel(`admin-connections-${orgId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'whatsapp_instances', filter: `org_id=eq.${orgId}` }, () => {
        qc.invalidateQueries({ queryKey: ['admin-org-wa', orgId] })
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'email_configs', filter: `org_id=eq.${orgId}` }, () => {
        qc.invalidateQueries({ queryKey: ['admin-org-email', orgId] })
      })
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [orgId, qc])

  // Realtime — mantém leads/plano/cota de campanhas WhatsApp em tempo real
  // sem depender só de invalidateQueries no onSuccess da mutation (que não
  // cobre alterações vindas de outras fontes, ex.: disparo de campanha
  // consumindo a cota, ou webhook do Stripe mudando o plano).
  useEffect(() => {
    if (!orgId) return
    const ch = supabase
      .channel(`admin-org-rt-${orgId}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'organizations', filter: `id=eq.${orgId}` }, (payload) => {
        qc.setQueryData(['admin-org', orgId], (prev: OrgDetail | null | undefined) =>
          prev ? { ...prev, ...(payload.new as Partial<OrgDetail>) } : prev
        )
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'subscriptions', filter: `org_id=eq.${orgId}` }, (payload) => {
        qc.setQueryData(['admin-org-sub', orgId], payload.eventType === 'DELETE' ? null : (payload.new as SubDetail))
      })
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [orgId, qc])

  function invalidate() {
    qc.invalidateQueries({ queryKey: ['admin-org', orgId] })
    qc.invalidateQueries({ queryKey: ['admin-org-sub', orgId] })
    qc.invalidateQueries({ queryKey: ['admin-org-users-email', orgId] })
    qc.invalidateQueries({ queryKey: ['admin-org-audit', orgId] })
    qc.invalidateQueries({ queryKey: ['admin-org-ai-quota', orgId] })
    qc.invalidateQueries({ queryKey: ['admin-orgs'] })
    qc.invalidateQueries({ queryKey: ['admin-stats'] })
    qc.invalidateQueries({ queryKey: ['admin-audit'] })
    qc.invalidateQueries({ queryKey: ['admin-dashboard-recent-audit'] })
  }

  const planMutation = useMutation({
    mutationFn: async () => {
      if (newPlanReason.trim().length < 5) throw new Error('Motivo obrigatório (mín. 5 caracteres)')
      const payload: Record<string, unknown> = { org_id: orgId, plan: newPlan, reason: newPlanReason.trim() }
      if (newLimit.trim()) {
        const n = Number(newLimit)
        if (!Number.isFinite(n) || n < 0) throw new Error('Limite de leads inválido')
        payload.leads_limit = n
      }
      return adminCall('update_org_plan', payload)
    },
    onSuccess: () => {
      toast.success('Plano atualizado')
      invalidate()
      setEditPlan(false)
      setNewPlanReason('')
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const leadsMutation = useMutation({
    mutationFn: () => {
      const n = Number(leadsLimitInput)
      if (!Number.isFinite(n) || n < 0) throw new Error('Limite de leads inválido')
      return adminCall('update_org_leads', { org_id: orgId, leads_limit: n })
    },
    onSuccess: () => {
      toast.success('Limite de leads atualizado')
      invalidate()
      setEditLeads(false)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const storageCapMutation = useMutation({
    mutationFn: () => {
      if (storageCapUnlimited) return adminCall('update_org_storage_cap', { org_id: orgId, unlimited: true })
      const n = Number(storageCapInput)
      if (!Number.isFinite(n) || n < 0) throw new Error('Capacidade da base inválida')
      return adminCall('update_org_storage_cap', { org_id: orgId, leads_storage_cap: n })
    },
    onSuccess: () => {
      toast.success('Capacidade da base atualizada')
      invalidate()
      setEditStorageCap(false)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const recountStorageMutation = useMutation({
    mutationFn: () => adminCall('recount_leads_stored', { org_id: orgId }),
    onSuccess: () => { toast.success('Contador recalculado (todas as orgs)'); invalidate() },
    onError: (e: Error) => toast.error(e.message),
  })

  const suspendMutation = useMutation({
    mutationFn: (reason: string) => adminCall('suspend_org', { org_id: orgId, reason }),
    onSuccess: () => { toast.success('Org suspensa'); invalidate() },
    onError: (e: Error) => toast.error(e.message),
  })

  const unsuspendMutation = useMutation({
    mutationFn: () => adminCall('unsuspend_org', { org_id: orgId }),
    onSuccess: () => { toast.success('Org reativada'); invalidate() },
    onError: (e: Error) => toast.error(e.message),
  })

  // Bloco E: kill-switch administrativo do canal oficial (Meta) -- diferente
  // de suspender a org inteira, só bloqueia envio via provider=meta_official.
  const setOfficialWhatsAppBlockedMutation = useMutation({
    mutationFn: (vars: { blocked: boolean; reason?: string }) =>
      adminCall('set_official_whatsapp_blocked', { org_id: orgId, blocked: vars.blocked, reason: vars.reason }),
    onSuccess: (_data, vars) => {
      toast.success(vars.blocked ? 'WhatsApp Oficial bloqueado' : 'WhatsApp Oficial desbloqueado')
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const renameMutation = useMutation({
    mutationFn: () => adminCall('rename_org', { org_id: orgId, name: nameInput.trim() }),
    onSuccess: () => { toast.success('Org renomeada'); invalidate(); setEditName(false) },
    onError: (e: Error) => toast.error(e.message),
  })

  const resetCycleMutation = useMutation({
    mutationFn: () => adminCall('reset_org_leads_cycle', { org_id: orgId }),
    onSuccess: () => { toast.success('Ciclo de leads resetado'); invalidate() },
    onError: (e: Error) => toast.error(e.message),
  })

  const whatsappCampaignLimitMutation = useMutation({
    mutationFn: () => {
      const n = Number(whatsappCampaignLimitInput)
      if (!Number.isFinite(n) || n < 0) throw new Error('Limite de campanhas WhatsApp inválido')
      return adminCall('adjust_whatsapp_campaign_limit', { org_id: orgId, whatsapp_campaign_limit: n })
    },
    onSuccess: () => {
      toast.success('Limite de campanhas WhatsApp atualizado')
      invalidate()
      setEditWhatsappCampaigns(false)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const resetWhatsappCampaignQuotaMutation = useMutation({
    mutationFn: () => adminCall('reset_whatsapp_campaign_quota', { org_id: orgId }),
    onSuccess: () => { toast.success('Cota de campanhas WhatsApp resetada'); invalidate() },
    onError: (e: Error) => toast.error(e.message),
  })

  const grantRefundExceptionMutation = useMutation({
    mutationFn: () => adminCall('grant_refund_exception', { org_id: orgId }),
    onSuccess: () => {
      toast.success('Reembolso extra concedido')
      invalidate()
      qc.invalidateQueries({ queryKey: ['admin-org-refunds', orgId] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // ── Novas ações admin ─────────────────────────────────────────────────────
  const [graceDays, setGraceDays] = useState(7)
  const [trialDays, setTrialDays] = useState(7)
  const [trialPlan, setTrialPlan] = useState<'basico'|'inicial'|'pro'|'business'>('inicial')
  const [trialReason, setTrialReason] = useState('')
  const [disconnectReason, setDisconnectReason] = useState('')
  const [expandedWarmupId, setExpandedWarmupId] = useState<string | null>(null)
  const [selectedWarmupDay, setSelectedWarmupDay] = useState<number | null>(null)
  const [warmupReason, setWarmupReason] = useState('')

  // ── Fase 6 (Ultimate Code Review): cota extra manual (persistente, não reseta,
  // consumida só depois da cota do plano) — distinta do limite mensal fixo acima.
  // 'grant' credita, 'revoke' corrige uma concessão feita por engano.
  const [extraLeadsMode, setExtraLeadsMode] = useState<'grant' | 'revoke' | null>(null)
  const [extraLeadsAmount, setExtraLeadsAmount] = useState('')
  const [extraLeadsReason, setExtraLeadsReason] = useState('')
  const [extraAiMode, setExtraAiMode] = useState<'grant' | 'revoke' | null>(null)
  const [extraAiAmount, setExtraAiAmount] = useState('')
  const [extraAiReason, setExtraAiReason] = useState('')

  // client_request_id: gerado uma vez por tentativa de concessão e reenviado
  // em qualquer retry (sem resetar em onError) — o backend usa isso como
  // chave de idempotência (mesmo mecanismo de p_stripe_session_id de
  // add_extra_leads/add_extra_ai_qualifications). Sem isso, um retry de rede
  // (timeout do cliente, resposta perdida) depois de uma concessão que na
  // verdade já tinha sido creditada no servidor credita em dobro.
  const extraLeadsRequestId = useRef<string | null>(null)
  const extraAiRequestId = useRef<string | null>(null)

  const extraLeadsMutation = useMutation({
    mutationFn: () => {
      const n = Number(extraLeadsAmount)
      if (!Number.isInteger(n) || n < 1) throw new Error('Quantidade inválida')
      if (extraLeadsReason.trim().length < 5) throw new Error('Motivo obrigatório (mín. 5 caracteres)')
      const action = extraLeadsMode === 'revoke' ? 'revoke_extra_leads' : 'grant_extra_leads'
      if (!extraLeadsRequestId.current) extraLeadsRequestId.current = crypto.randomUUID()
      return adminCall(action, { org_id: orgId, amount: n, reason: extraLeadsReason.trim(), client_request_id: extraLeadsRequestId.current })
    },
    onSuccess: (d) => {
      const verb = extraLeadsMode === 'revoke' ? 'removidos' : 'concedidos'
      toast.success(`${extraLeadsAmount} leads extras ${verb} (saldo: ${d['extra_leads'] as number})`)
      invalidate()
      setExtraLeadsMode(null)
      setExtraLeadsAmount('')
      setExtraLeadsReason('')
      extraLeadsRequestId.current = null
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const extraAiMutation = useMutation({
    mutationFn: () => {
      const n = Number(extraAiAmount)
      if (!Number.isInteger(n) || n < 1) throw new Error('Quantidade inválida')
      if (extraAiReason.trim().length < 5) throw new Error('Motivo obrigatório (mín. 5 caracteres)')
      const action = extraAiMode === 'revoke' ? 'revoke_extra_ai_qualifications' : 'grant_extra_ai_qualifications'
      if (!extraAiRequestId.current) extraAiRequestId.current = crypto.randomUUID()
      return adminCall(action, { org_id: orgId, amount: n, reason: extraAiReason.trim(), client_request_id: extraAiRequestId.current })
    },
    onSuccess: (d) => {
      const verb = extraAiMode === 'revoke' ? 'removidas' : 'concedidas'
      toast.success(`${extraAiAmount} qualificações de IA extras ${verb} (saldo: ${d['extra_ai_qualifications'] as number})`)
      invalidate()
      setExtraAiMode(null)
      setExtraAiAmount('')
      setExtraAiReason('')
      extraAiRequestId.current = null
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // ── Estado: CRUD de membros ────────────────────────────────────────────────
  const [showCreateUser, setShowCreateUser] = useState(false)
  const [createEmail, setCreateEmail] = useState('')
  const [createName, setCreateName]   = useState('')
  const [createRole, setCreateRole]   = useState('member')
  const [createPass, setCreatePass]   = useState('')
  const [showCreatePass, setShowCreatePass] = useState(false)

  const [editingUser, setEditingUser] = useState<UserRow | null>(null)
  const [editUserName, setEditUserName] = useState('')
  const [editUserRole, setEditUserRole] = useState('')
  const [transferringUser, setTransferringUser] = useState<UserRow | null>(null)

  const extendGraceMutation = useMutation({
    mutationFn: () => adminCall('extend_grace_period', { org_id: orgId, days: graceDays }),
    onSuccess: () => { toast.success(`Grace period estendido por ${graceDays} dia(s)`); invalidate() },
    onError: (e: Error) => toast.error(e.message),
  })
  const resetAiQuotaMutation = useMutation({
    mutationFn: () => adminCall('reset_ai_quota', { org_id: orgId }),
    onSuccess: (d) => { toast.success(`Quota de IA zerada (era ${d['previous_count'] as number})`); invalidate() },
    onError: (e: Error) => toast.error(e.message),
  })
  const disconnectWaMutation = useMutation({
    mutationFn: () => adminCall('disconnect_wa_instances', { org_id: orgId, reason: disconnectReason }),
    onSuccess: (d) => { toast.success(`${d['disconnected'] as number} instância(s) desconectada(s)`); invalidate() },
    onError: (e: Error) => toast.error(e.message),
  })
  const setWarmupMutation = useMutation({
    mutationFn: (vars: { instanceId: string; targetDay: number; reason: string }) =>
      adminCall('set_wa_warmup_level', { instance_id: vars.instanceId, target_day: vars.targetDay, reason: vars.reason }),
    onSuccess: (d) => {
      toast.success(`Aquecimento ajustado para dia ${d['day_number'] as number}`)
      invalidate()
      qc.invalidateQueries({ queryKey: ['admin-org-wa', orgId] })
      setExpandedWarmupId(null)
      setSelectedWarmupDay(null)
      setWarmupReason('')
    },
    onError: (e: Error) => toast.error(e.message),
  })
  // Fase 9.1/9.1b do plano Anti-ban v3 — ajusta livremente entre
  // conservador/equilibrado/agressivo, e revoga 'livre' (o backend rejeita
  // qualquer tentativa de ATIVAR 'livre' por aqui — exige aceite do cliente).
  const setRiskProfileMutation = useMutation({
    mutationFn: (vars: { instanceId: string; riskProfile: string; reason: string }) =>
      adminCall('set_wa_risk_profile', { instance_id: vars.instanceId, risk_profile: vars.riskProfile, reason: vars.reason }),
    onSuccess: (d) => {
      toast.success(`Perfil de risco alterado para ${d['risk_profile'] as string}`)
      qc.invalidateQueries({ queryKey: ['admin-org-wa', orgId] })
      setWarmupReason('')
    },
    onError: (e: Error) => toast.error(e.message),
  })
  // Fase 9.1 — freio é recalculado a cada envio; limpar aqui é só
  // diagnóstico/emergência, não desliga a proteção de verdade.
  const clearThrottleMutation = useMutation({
    mutationFn: (vars: { instanceId: string; reason: string }) =>
      adminCall('clear_wa_throttle', { instance_id: vars.instanceId, reason: vars.reason }),
    onSuccess: () => {
      toast.success('Freio de saúde limpo')
      qc.invalidateQueries({ queryKey: ['admin-org-wa', orgId] })
      setWarmupReason('')
    },
    onError: (e: Error) => toast.error(e.message),
  })
  // Correção pós-plano Anti-ban v3 (2026-07-31) — fecha o gap da Fase 9.1
  // ("forçar re-diagnóstico"): a detecção de queda de conexão é reativa e
  // pode ficar stale por horas. Sem "reason" — é uma correção de status, não
  // uma decisão de negócio.
  const forceRecheckConnectionMutation = useMutation({
    mutationFn: (vars: { instanceId: string }) =>
      adminCall('force_recheck_wa_connection', { instance_id: vars.instanceId }),
    onSuccess: (d) => {
      toast.success(d['message'] as string)
      qc.invalidateQueries({ queryKey: ['admin-org-wa', orgId] })
    },
    onError: (e: Error) => toast.error(e.message),
  })
  // Bloco 7 (Fase 2) — equivalente admin do botão "registrar webhook" que o
  // dono da org já tem em Conexões, pra suporte/superadmin reconciliar sem
  // depender do cliente clicar sozinho.
  const reconcileMetaWebhookMutation = useMutation({
    mutationFn: (vars: { instanceId: string }) =>
      adminCall('reconcile_meta_webhook', { instance_id: vars.instanceId }),
    onSuccess: (d) => {
      if (d['ok']) toast.success(d['message'] as string)
      else toast.error(d['message'] as string)
      qc.invalidateQueries({ queryKey: ['admin-org-wa', orgId] })
    },
    onError: (e: Error) => toast.error(e.message),
  })
  const grantTrialMutation = useMutation({
    mutationFn: () => adminCall('grant_trial', { org_id: orgId, days: trialDays, plan: trialPlan, reason: trialReason }),
    onSuccess: (d) => { toast.success(`Trial concedido: plano ${d['plan'] as string} por ${d['days'] as number} dia(s)`); invalidate(); setTrialReason('') },
    onError: (e: Error) => toast.error(e.message),
  })
  const { data: auditLog, isError: auditLogError } = useQuery<{ logs: AuditLogEntry[] }>({
    queryKey: ['admin-org-audit', orgId],
    queryFn: () => adminRead('get_org_audit_log', { org_id: orgId }),
    enabled: !!orgId,
  })
  const { data: aiQuotaData } = useQuery<{ quota: Array<{ week_start: string; count: number; notified_80: boolean; notified_100: boolean }> }>({
    queryKey: ['admin-org-ai-quota', orgId],
    queryFn: () => adminRead('get_org_ai_quota', { org_id: orgId }),
    enabled: !!orgId,
  })

  const deleteMutation = useMutation({
    mutationFn: () => adminCall('delete_org', { org_id: orgId, confirm_name: deleteConfirmName }),
    onSuccess: () => {
      toast.success('Organização excluída')
      qc.invalidateQueries({ queryKey: ['admin-orgs'] })
      qc.invalidateQueries({ queryKey: ['admin-stats'] })
      qc.invalidateQueries({ queryKey: ['admin-audit'] })
      qc.invalidateQueries({ queryKey: ['admin-profiles'] })
      qc.invalidateQueries({ queryKey: ['admin-dashboard-recent-audit'] })
      navigate('/admin/orgs')
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // ── Mutations: CRUD de membros ─────────────────────────────────────────────
  const createUserMutation = useMutation({
    mutationFn: () => adminCall('create_org_member', {
      org_id: orgId,
      email: createEmail.trim().toLowerCase(),
      name: createName.trim(),
      role: createRole,
      password: createPass,
    }),
    onSuccess: () => {
      toast.success('Usuário criado com sucesso')
      qc.invalidateQueries({ queryKey: ['admin-org-users-email', orgId] })
      qc.invalidateQueries({ queryKey: ['admin-org-audit', orgId] })
      setShowCreateUser(false)
      setCreateEmail(''); setCreateName(''); setCreatePass(''); setCreateRole('member')
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const updateUserMutation = useMutation({
    mutationFn: () => adminCall('update_user_profile', {
      user_id: editingUser!.id,
      name: editUserName.trim(),
      role: editUserRole,
    }),
    onSuccess: () => {
      toast.success('Usuário atualizado')
      qc.invalidateQueries({ queryKey: ['admin-org-users-email', orgId] })
      setEditingUser(null)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const deleteUserMutation = useMutation({
    mutationFn: (userId: string) => adminCall('delete_user', { user_id: userId }),
    onSuccess: () => {
      toast.success('Usuário removido da organização')
      qc.invalidateQueries({ queryKey: ['admin-org-users-email', orgId] })
      qc.invalidateQueries({ queryKey: ['admin-org-audit', orgId] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  if (isLoading) {
    return <div className="flex justify-center py-10"><CircleNotch size={24} className="animate-spin text-muted-foreground/50" /></div>
  }
  if (!org) {
    return (
      <div className="text-center py-10 text-sm text-muted-foreground">
        Organização não encontrada. <Link to="/admin/orgs" className="underline">Voltar</Link>
      </div>
    )
  }

  const percent = org.leads_limit > 0 ? Math.min(100, Math.round((org.leads_used / org.leads_limit) * 100)) : 0
  const storagePercent = org.leads_storage_cap != null && org.leads_storage_cap > 0
    ? Math.min(100, Math.round((org.leads_stored / org.leads_storage_cap) * 100))
    : 0
  const whatsappCampaignPercent = org.whatsapp_campaign_limit > 0
    ? Math.min(100, Math.round((org.whatsapp_campaigns_used / org.whatsapp_campaign_limit) * 100))
    : 0
  // Mesmo conceito do isAwaitingFirstSubscription no Billing: subscription
  // criada pelo trigger handle_new_user mas user ainda nao pagou nada.
  const isAwaitingFirstSub = sub?.status === 'trialing' && !sub?.stripe_subscription_id

  return (
    <div className="max-w-5xl space-y-5">
      {dialog}

      {/* Header */}
      <div className="flex items-start gap-3">
        <Button variant="ghost" size="sm" onClick={() => navigate('/admin/orgs')} className="mt-1">
          <ArrowLeft size={14} />
        </Button>
        <div className="w-12 h-12 rounded-2xl bg-purple-500/10 border border-purple-500/30 flex items-center justify-center flex-shrink-0">
          <Buildings size={22} weight="fill" className="text-purple-500" />
        </div>
        <div className="flex-1 min-w-0">
          {editName ? (
            <div className="flex items-center gap-2">
              <Input
                value={nameInput}
                onChange={e => setNameInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && nameInput.trim() && nameInput.trim() !== org.name) renameMutation.mutate()
                  else if (e.key === 'Escape') setEditName(false)
                }}
                autoFocus
                className="h-9 text-base font-semibold max-w-md"
              />
              <Button size="sm" onClick={() => renameMutation.mutate()} disabled={renameMutation.isPending || !nameInput.trim() || nameInput.trim() === org.name}>
                Salvar
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditName(false)}>Cancelar</Button>
            </div>
          ) : (
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-2xl font-bold">{org.name}</h1>
              <button
                onClick={() => { setEditName(true); setNameInput(org.name) }}
                className="p-1 rounded text-muted-foreground hover:text-brand-blue hover:bg-brand-blue/10 transition-colors"
                title="Renomear org"
              >
                <PencilSimple size={14} />
              </button>
              {org.suspended_at ? (
                <span className="inline-flex items-center gap-1 text-red-500 text-xs font-medium px-2 py-0.5 rounded-full bg-red-500/10 border border-red-500/30">
                  <Prohibit size={11} weight="fill" /> Suspensa
                </span>
              ) : isAwaitingFirstSub ? (
                <span className="inline-flex items-center gap-1 text-amber-600 text-xs font-medium px-2 py-0.5 rounded-full bg-amber-500/10 border border-amber-500/30">
                  <Warning size={11} weight="fill" /> Aguardando assinatura
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-emerald-600 text-xs font-medium px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30">
                  <CheckCircle size={11} weight="fill" /> Ativa
                </span>
              )}
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            {org.slug} · criada em {new Date(org.created_at).toLocaleDateString('pt-BR')}
          </p>
        </div>
      </div>

      {/* Banner quando org ainda nao assinou nada (trialing sem stripe) */}
      {isAwaitingFirstSub && (
        <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-2xl p-4 flex items-start gap-3">
          <Warning size={18} weight="fill" className="text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
          <div className="text-sm">
            <p className="font-bold text-amber-800 dark:text-amber-400 mb-1">Esta org ainda não tem plano ativo</p>
            <p className="text-xs text-amber-700 dark:text-amber-300 leading-relaxed">
              A subscription foi criada pelo trigger de signup (<code className="font-mono text-[11px] bg-amber-100 dark:bg-amber-900/50 px-1 rounded">status='trialing'</code> sem <code className="font-mono text-[11px] bg-amber-100 dark:bg-amber-900/50 px-1 rounded">stripe_subscription_id</code>).
              O user vê todas as funcionalidades bloqueadas e é redirecionado pra <code className="font-mono text-[11px] bg-amber-100 dark:bg-amber-900/50 px-1 rounded">/billing</code>. Os números de leads_limit/leads_used abaixo refletem o default do plano <strong>inicial</strong> mas não estão em uso real.
            </p>
          </div>
        </div>
      )}

      {/* Banner: última ocorrência de cancelamento/reembolso desta org */}
      {refundHistory && refundHistory.refunds.length > 0 && (() => {
        const last = refundHistory.refunds[0]
        return (
          <div className="bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 rounded-2xl p-4 flex items-start gap-3">
            <Warning size={18} weight="fill" className="text-purple-600 dark:text-purple-400 flex-shrink-0 mt-0.5" />
            <div className="text-sm">
              <p className="font-bold text-purple-800 dark:text-purple-300 mb-1">
                Reembolso de {new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(last.refund_amount_cents / 100)} emitido
                em {new Date(last.created_at).toLocaleDateString('pt-BR')}
              </p>
              <p className="text-xs text-purple-700 dark:text-purple-300 leading-relaxed">
                {refundHistory.refunds.length} reembolso(s) no histórico desta org.
                {last.seen_elsewhere && ' O cartão, e-mail ou IP usado aqui já apareceu em reembolso de OUTRA org — revise antes de conceder exceção.'}
              </p>
            </div>
          </div>
        )
      })()}

      {/* Plano + leads */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b flex items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Plano e limites</p>
          </div>
        </div>
        <div className="divide-y">
          {/* Plano */}
          <div className="px-6 py-4 flex items-center gap-4">
            <CreditCard size={18} className="text-muted-foreground" />
            <div className="flex-1">
              <p className="text-sm font-semibold">Plano atual</p>
              <p className="text-xs text-muted-foreground">
                Muda também o leads_limit (a menos que você informe um valor explícito)
              </p>
            </div>
            {editPlan ? (
              <div className="flex flex-col gap-2 items-end">
                <div className="flex items-center gap-2">
                  <CustomSelect
                    value={newPlan}
                    onValueChange={v => setNewPlan(v as Plan)}
                    options={PLAN_OPTIONS.map(p => ({ value: p, label: PLAN_LABELS[p] }))}
                    className="h-9 w-32"
                  />
                  <Input
                    type="number"
                    min={0}
                    value={newLimit}
                    onChange={e => setNewLimit(e.target.value)}
                    placeholder="leads_limit (opcional)"
                    className="h-9 w-44"
                  />
                </div>
                <Input
                  value={newPlanReason}
                  onChange={e => setNewPlanReason(e.target.value)}
                  placeholder="Motivo (obrigatório, mín. 5 caracteres)"
                  className="h-9 w-full"
                />
                <div className="flex items-center gap-2">
                  <Button size="sm" onClick={() => {
                    confirm({
                      title: `Mudar plano para "${PLAN_LABELS[newPlan]}"?`,
                      description: `O plano de ${org.name} mudará de ${PLAN_LABELS[org.plan]} → ${PLAN_LABELS[newPlan]}. Esta ação é registrada na auditoria. Se a org tiver assinatura Stripe real, será bloqueada — use "Conceder leads/qualificações extra" nesse caso.`,
                      confirmLabel: 'Confirmar mudança',
                      onConfirm: () => planMutation.mutate(),
                    })
                  }} disabled={planMutation.isPending || newPlanReason.trim().length < 5}>
                    {planMutation.isPending && <CircleNotch size={12} className="animate-spin" />}
                    Salvar
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => { setEditPlan(false); setNewPlanReason('') }}>Cancelar</Button>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <span className="font-semibold text-sm">{PLAN_LABELS[org.plan]}</span>
                <Button size="sm" variant="outline" onClick={() => { setEditPlan(true); setNewPlan(org.plan); setNewLimit(''); setNewPlanReason('') }}>
                  <PencilSimple size={12} /> Mudar
                </Button>
              </div>
            )}
          </div>

          {/* Leads limit */}
          <div className="px-6 py-4 flex items-center gap-4">
            <Lightning size={18} className="text-muted-foreground" />
            <div className="flex-1">
              <p className="text-sm font-semibold">Limite de leads do ciclo</p>
              <p className="text-xs text-muted-foreground">
                {org.leads_used.toLocaleString('pt-BR')} usados de {org.leads_limit.toLocaleString('pt-BR')} ({percent}%)
              </p>
              <div className="h-1.5 bg-muted rounded-full overflow-hidden mt-2 max-w-xs">
                <div className={`h-full ${percent > 90 ? 'bg-red-500' : percent > 70 ? 'bg-amber-500' : 'bg-brand-cyan'}`} style={{ width: `${percent}%` }} />
              </div>
            </div>
            {editLeads ? (
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  min={0}
                  value={leadsLimitInput}
                  onChange={e => setLeadsLimitInput(e.target.value)}
                  className="h-9 w-32"
                />
                <Button size="sm" onClick={() => leadsMutation.mutate()} disabled={leadsMutation.isPending || !leadsLimitInput.trim()}>
                  {leadsMutation.isPending && <CircleNotch size={12} className="animate-spin" />}
                  Salvar
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditLeads(false)}>Cancelar</Button>
              </div>
            ) : (
              <Button size="sm" variant="outline" onClick={() => { setEditLeads(true); setLeadsLimitInput(String(org.leads_limit)) }}>
                <PencilSimple size={12} /> Ajustar
              </Button>
            )}
          </div>

          {/* Leads extras (saldo persistente — distinto do limite mensal acima: nunca reseta, só é
              consumido depois que o limite do ciclo esgota, igual ao top-up self-service pago) */}
          <div className="px-6 py-4 flex items-center gap-4 border-t">
            <Gift size={18} className="text-muted-foreground" />
            <div className="flex-1">
              <p className="text-sm font-semibold">Leads extras (saldo, não reseta)</p>
              <p className="text-xs text-muted-foreground">
                {org.extra_leads.toLocaleString('pt-BR')} disponíveis — conceder é o equivalente manual ao top-up pago
              </p>
            </div>
            {extraLeadsMode ? (
              <div className="flex flex-col items-end gap-2">
                <div className="flex items-center gap-2">
                  <Input
                    type="number"
                    min={1}
                    placeholder="Qtd."
                    value={extraLeadsAmount}
                    onChange={e => setExtraLeadsAmount(e.target.value)}
                    className="h-9 w-24"
                  />
                  <Input
                    placeholder="Motivo (obrigatório)"
                    value={extraLeadsReason}
                    onChange={e => setExtraLeadsReason(e.target.value)}
                    className="h-9 w-56"
                  />
                  <Button
                    size="sm"
                    variant={extraLeadsMode === 'revoke' ? 'destructive' : 'default'}
                    onClick={() => extraLeadsMutation.mutate()}
                    disabled={extraLeadsMutation.isPending || !extraLeadsAmount.trim() || extraLeadsReason.trim().length < 5}
                  >
                    {extraLeadsMutation.isPending && <CircleNotch size={12} className="animate-spin" />}
                    {extraLeadsMode === 'revoke' ? 'Remover' : 'Conceder'}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => { setExtraLeadsMode(null); setExtraLeadsAmount(''); setExtraLeadsReason('') }}>Cancelar</Button>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => setExtraLeadsMode('grant')}>
                  <Gift size={12} /> Conceder extra
                </Button>
                {org.extra_leads > 0 && (
                  <Button size="sm" variant="outline" onClick={() => setExtraLeadsMode('revoke')}>
                    <Minus size={12} /> Remover
                  </Button>
                )}
              </div>
            )}
          </div>

          {/* Base de leads (capacidade — eixo distinto do limite mensal acima: nunca reseta) */}
          <div className="px-6 py-4 flex items-center gap-4 border-t">
            <Database size={18} className="text-muted-foreground" />
            <div className="flex-1">
              <p className="text-sm font-semibold">Base de leads (capacidade)</p>
              <p className="text-xs text-muted-foreground">
                {org.leads_stored.toLocaleString('pt-BR')} guardados de{' '}
                {org.leads_storage_cap != null ? `${org.leads_storage_cap.toLocaleString('pt-BR')} (${storagePercent}%)` : 'ilimitado'}
              </p>
              {org.leads_storage_cap != null && (
                <div className="h-1.5 bg-muted rounded-full overflow-hidden mt-2 max-w-xs">
                  <div className={`h-full ${storagePercent > 90 ? 'bg-red-500' : storagePercent > 70 ? 'bg-amber-500' : 'bg-brand-cyan'}`} style={{ width: `${storagePercent}%` }} />
                </div>
              )}
            </div>
            {editStorageCap ? (
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={storageCapUnlimited}
                    onChange={e => setStorageCapUnlimited(e.target.checked)}
                  />
                  Ilimitado
                </label>
                {!storageCapUnlimited && (
                  <Input
                    type="number"
                    min={0}
                    value={storageCapInput}
                    onChange={e => setStorageCapInput(e.target.value)}
                    className="h-9 w-32"
                  />
                )}
                <Button size="sm" onClick={() => storageCapMutation.mutate()} disabled={storageCapMutation.isPending || (!storageCapUnlimited && !storageCapInput.trim())}>
                  {storageCapMutation.isPending && <CircleNotch size={12} className="animate-spin" />}
                  Salvar
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditStorageCap(false)}>Cancelar</Button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Button
                  size="sm" variant="outline"
                  onClick={() => recountStorageMutation.mutate()}
                  disabled={recountStorageMutation.isPending}
                  title="Recalcula leads_stored de todas as orgs (repara drift)"
                >
                  {recountStorageMutation.isPending
                    ? <CircleNotch size={12} className="animate-spin" />
                    : <ArrowsClockwise size={12} />}
                  Recontar
                </Button>
                <Button
                  size="sm" variant="outline"
                  onClick={() => {
                    setEditStorageCap(true)
                    setStorageCapUnlimited(org.leads_storage_cap == null)
                    setStorageCapInput(org.leads_storage_cap != null ? String(org.leads_storage_cap) : '')
                  }}
                >
                  <PencilSimple size={12} /> Ajustar
                </Button>
              </div>
            )}
          </div>

          {/* WhatsApp campaign quota */}
          <div className="px-6 py-4 flex items-center gap-4 border-t">
            <Lightning size={18} className="text-muted-foreground" />
            <div className="flex-1">
              <p className="text-sm font-semibold">Limite de campanhas WhatsApp do ciclo</p>
              <p className="text-xs text-muted-foreground">
                {org.whatsapp_campaigns_used.toLocaleString('pt-BR')} usadas de {org.whatsapp_campaign_limit.toLocaleString('pt-BR')} ({whatsappCampaignPercent}%)
              </p>
              <div className="h-1.5 bg-muted rounded-full overflow-hidden mt-2 max-w-xs">
                <div className={`h-full ${whatsappCampaignPercent > 90 ? 'bg-red-500' : whatsappCampaignPercent > 70 ? 'bg-amber-500' : 'bg-brand-cyan'}`} style={{ width: `${whatsappCampaignPercent}%` }} />
              </div>
            </div>
            {editWhatsappCampaigns ? (
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  min={0}
                  value={whatsappCampaignLimitInput}
                  onChange={e => setWhatsappCampaignLimitInput(e.target.value)}
                  className="h-9 w-32"
                />
                <Button size="sm" onClick={() => whatsappCampaignLimitMutation.mutate()} disabled={whatsappCampaignLimitMutation.isPending || !whatsappCampaignLimitInput.trim()}>
                  {whatsappCampaignLimitMutation.isPending && <CircleNotch size={12} className="animate-spin" />}
                  Salvar
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditWhatsappCampaigns(false)}>Cancelar</Button>
              </div>
            ) : (
              <Button size="sm" variant="outline" onClick={() => { setEditWhatsappCampaigns(true); setWhatsappCampaignLimitInput(String(org.whatsapp_campaign_limit)) }}>
                <PencilSimple size={12} /> Ajustar
              </Button>
            )}
          </div>
        </div>
      </div>

      {org.plan === 'business' && (
        <OrgResourceLimitsCard
          orgId={orgId}
          org={org}
          onSaved={invalidate}
        />
      )}

      <OrgIntegrationsSection orgId={orgId} />

      {/* Histórico de reembolsos */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b flex items-center justify-between gap-3">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Histórico de reembolsos</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => confirm({
              title: 'Conceder reembolso extra?',
              description: `${org.name} poderá receber mais 1 reembolso proporcional antes de ser tratada como reincidente. Esta ação é registrada na auditoria.`,
              confirmLabel: 'Conceder',
              onConfirm: () => grantRefundExceptionMutation.mutate(),
            })}
            disabled={grantRefundExceptionMutation.isPending}
          >
            {grantRefundExceptionMutation.isPending && <CircleNotch size={12} className="animate-spin" />}
            Conceder reembolso extra
          </Button>
        </div>
        <div className="px-6 py-4">
          <p className="text-xs text-muted-foreground mb-3">
            Passes extras concedidos: <strong>{refundHistory?.refund_exceptions_granted ?? 0}</strong>
          </p>
          {!refundHistory || refundHistory.refunds.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum reembolso emitido até agora.</p>
          ) : (
            <div className="space-y-2">
              {refundHistory.refunds.map(r => (
                <div key={r.id} className="flex items-center justify-between text-sm border-b last:border-b-0 py-2">
                  <span>{new Date(r.created_at).toLocaleDateString('pt-BR')}</span>
                  <span className="font-semibold">
                    {new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(r.refund_amount_cents / 100)}
                  </span>
                  {r.seen_elsewhere && (
                    <span className="text-xs text-red-600 dark:text-red-400 font-medium">Visto em outra org</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Subscription */}
      {sub && (
        <div className="bg-card border rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Assinatura</p>
          </div>
          <div className="p-6 grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
            <Field label="Status" value={sub.status} />
            <Field label="Plano (sub)" value={PLAN_LABELS[sub.plan]} />
            <Field label="Stripe ID" value={sub.stripe_subscription_id ?? '—'} mono small />
            <Field label="Próximo ciclo" value={sub.current_period_end ? new Date(sub.current_period_end).toLocaleDateString('pt-BR') : '—'} />
          </div>
        </div>
      )}

      {/* Estatísticas */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Estatísticas</p>
        </div>
        <div className="p-6 grid grid-cols-2 md:grid-cols-3 gap-4 text-sm">
          <Field
            label="Leads na base"
            value={orgStats ? orgStats.leads_count.toLocaleString('pt-BR') : '…'}
          />
          <Field
            label="Campanhas"
            value={orgStats ? orgStats.campaigns_count.toLocaleString('pt-BR') : '…'}
          />
          <Field
            label="Última atividade"
            value={orgStats?.last_activity
              ? new Date(orgStats.last_activity).toLocaleDateString('pt-BR')
              : orgStats ? '—' : '…'}
          />
        </div>
      </div>

      {/* Conexões — WhatsApp + Email */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">

        {/* WhatsApp */}
        <div className="bg-card border rounded-2xl overflow-hidden">
          <div className="px-5 py-3.5 border-b flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-[#25D366]/10 flex items-center justify-center">
                <WhatsappLogo size={14} weight="fill" className="text-[#25D366]" />
              </div>
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">WhatsApp</p>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground tabular-nums">{waInstances.length} instância{waInstances.length !== 1 ? 's' : ''}</span>
              {/* Badge "live" removido: RLS de whatsapp_instances exige org_id
                  = my_org_id() do próprio admin, sem bypass pra is_platform_admin()
                  — Realtime nunca entrega evento pra org de outro dono (o caso
                  comum desta tela). Não dá pra adicionar bypass de SELECT sem
                  cuidado: postgres_changes transmite a linha inteira, incluindo
                  evolution_key/webhook_secret, que hoje só ficam de fora porque
                  a leitura inicial da página os omite explicitamente no select. */}
            </div>
          </div>
          {waInstances.length === 0 ? (
            <div className="px-5 py-6 flex flex-col items-center gap-2 text-muted-foreground/50">
              <Plugs size={24} />
              <p className="text-xs">Nenhuma instância conectada</p>
            </div>
          ) : (
            <div className="divide-y">
              {waInstances.map(inst => {
                const statusMap = {
                  connected:    { label: 'Conectado',    cls: 'bg-green-500/10 text-green-600 border-green-500/20',  icon: <WifiHigh size={11} weight="bold" /> },
                  disconnected: { label: 'Desconectado', cls: 'bg-muted text-muted-foreground border-border',          icon: <WifiSlash size={11} weight="bold" /> },
                  qr_pending:   { label: 'Aguard. QR',   cls: 'bg-amber-500/10 text-amber-600 border-amber-500/20',  icon: <QrCode size={11} weight="bold" /> },
                  error:        { label: 'Erro',          cls: 'bg-red-500/10 text-red-500 border-red-500/20',        icon: <SmileyXEyes size={11} weight="bold" /> },
                }[inst.status] ?? { label: inst.status, cls: 'bg-muted text-muted-foreground border-border', icon: null }
                const isWarmupOpen = expandedWarmupId === inst.id
                return (
                  <div key={inst.id}>
                    <div className="px-5 py-3 flex items-center gap-3">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">{inst.instance_name}</p>
                        <p className="text-[11px] text-muted-foreground truncate">
                          {inst.phone_number ?? (inst.status === 'connected' ? '—' : 'Sem número')}
                        </p>
                      </div>
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${statusMap.cls}`}>
                        {statusMap.icon}{statusMap.label}
                      </span>
                      {inst.status === 'connected' && (
                        <button
                          type="button"
                          title="Ajustar aquecimento"
                          onClick={() => {
                            setExpandedWarmupId(isWarmupOpen ? null : inst.id)
                            setSelectedWarmupDay(null)
                            setWarmupReason('')
                          }}
                          className={`p-1.5 rounded-lg transition-colors flex-shrink-0 ${isWarmupOpen ? 'bg-orange-100 text-orange-600' : 'text-muted-foreground hover:bg-muted'}`}
                        >
                          <Thermometer size={14} />
                        </button>
                      )}
                    </div>
                    {/* Bloco 7 (Fase 2) — só pra instâncias Meta, separado do
                        painel de aquecimento (isWarmupOpen) que é conceito
                        Evolution-only (Bloco 3 desta Fase 2). Fallback de
                        suporte/superadmin equivalente ao botão "registrar
                        webhook" que o dono da org já tem em Conexões. */}
                    {inst.provider === 'meta_official' && (
                      <div className="px-5 pb-3 -mt-1 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                        <span>
                          Webhook Meta: <strong className={inst.webhook_registered ? 'text-green-600' : 'text-amber-600'}>
                            {inst.webhook_registered ? 'ativo' : 'inativo'}
                          </strong>
                        </span>
                        <Button
                          size="sm" variant="outline"
                          className="h-6 text-[10px] px-2"
                          onClick={() => reconcileMetaWebhookMutation.mutate({ instanceId: inst.id })}
                          disabled={reconcileMetaWebhookMutation.isPending}
                          title="Registra novamente o webhook da Graph API pra este número"
                        >
                          {reconcileMetaWebhookMutation.isPending ? <CircleNotch size={12} className="animate-spin" /> : <ArrowsClockwise size={12} />}
                          Reconciliar webhook
                        </Button>
                      </div>
                    )}
                    {isWarmupOpen && (
                      <div className="px-5 pb-4 -mt-1 space-y-2.5 bg-orange-50/50 border-t border-orange-100">
                        <p className="text-[11px] text-muted-foreground pt-3">
                          Dia atual: <strong>{getWarmupState(inst.connected_at).dayNumber}</strong> de aquecimento — isso muda o teto/velocidade de envio REAL da instância, não é só um contador visual.
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {WARMUP_DAY_CHIPS.map(chip => (
                            <button
                              key={chip.day}
                              type="button"
                              onClick={() => setSelectedWarmupDay(chip.day)}
                              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-colors ${
                                selectedWarmupDay === chip.day
                                  ? 'bg-orange-500 text-white border-orange-500'
                                  : 'bg-white dark:bg-card text-muted-foreground border-border hover:border-orange-300'
                              }`}
                            >
                              {chip.label}
                            </button>
                          ))}
                        </div>
                        {selectedWarmupDay === 1 && (
                          <p className="text-[10px] text-amber-600">
                            Atenção: "Dia 1" deixa connected_at ~1h atrás — o painel de Conexões do próprio cliente pode mostrar "reconectado recentemente" por essa 1h (cosmético, não bloqueia envio).
                          </p>
                        )}
                        <div className="flex items-center gap-2">
                          <input
                            placeholder="Motivo (obrigatório, min 5 chars)"
                            value={warmupReason}
                            onChange={e => setWarmupReason(e.target.value)}
                            className="h-8 text-xs border rounded-md px-2 flex-1"
                          />
                          <Button
                            size="sm" variant="outline"
                            className="text-orange-600 border-orange-300 hover:bg-orange-50"
                            onClick={() => setWarmupMutation.mutate({ instanceId: inst.id, targetDay: selectedWarmupDay!, reason: warmupReason })}
                            disabled={setWarmupMutation.isPending || selectedWarmupDay === null || warmupReason.trim().length < 5}
                          >
                            {setWarmupMutation.isPending ? <CircleNotch size={13} className="animate-spin" /> : <Thermometer size={13} />}
                            Aplicar
                          </Button>
                        </div>

                        {/* Fase 9.2 do plano Anti-ban v3 — perfil de risco + freio, mesmo motivo acima */}
                        <div className="pt-2 mt-2 border-t border-orange-100 space-y-2">
                          <p className="text-[11px] text-muted-foreground">
                            Perfil de risco atual: <strong>{inst.risk_profile}</strong>
                            {inst.risk_profile === 'livre' && (
                              <span className="text-red-600 font-semibold"> — proteções desligadas</span>
                            )}
                          </p>
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-[11px] text-muted-foreground">
                              Status de conexão: <strong>{inst.status}</strong>
                            </p>
                            <Button
                              size="sm" variant="outline"
                              className="h-6 text-[10px] px-2"
                              onClick={() => forceRecheckConnectionMutation.mutate({ instanceId: inst.id })}
                              disabled={forceRecheckConnectionMutation.isPending}
                              title="Confere o status real na Evolution API — corrige se estiver desatualizado"
                            >
                              {forceRecheckConnectionMutation.isPending ? <CircleNotch size={12} className="animate-spin" /> : <ArrowsClockwise size={12} />}
                              Reverificar conexão
                            </Button>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {(['conservador', 'equilibrado', 'agressivo'] as const).map(profile => (
                              <button
                                key={profile}
                                type="button"
                                onClick={() => setRiskProfileMutation.mutate({ instanceId: inst.id, riskProfile: profile, reason: warmupReason })}
                                disabled={setRiskProfileMutation.isPending || inst.risk_profile === profile || warmupReason.trim().length < 5}
                                className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                                  inst.risk_profile === profile
                                    ? 'bg-brand-cyan text-white border-brand-cyan'
                                    : 'bg-white dark:bg-card text-muted-foreground border-border hover:border-brand-cyan/40'
                                }`}
                              >
                                {profile}
                              </button>
                            ))}
                          </div>
                          {inst.risk_profile === 'livre' && (
                            <p className="text-[10px] text-red-600">
                              Só é possível REVOGAR o Modo Livre por aqui (botão acima leva a "equilibrado") — ativar exige aceite do próprio cliente.
                            </p>
                          )}
                          {inst.throttle_reason && (
                            <div className="flex items-center justify-between gap-2 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                              <p className="text-[10px] text-amber-700 flex-1">{inst.throttle_reason}</p>
                              <Button
                                size="sm" variant="outline"
                                className="h-6 text-[10px] px-2 text-amber-700 border-amber-300 hover:bg-amber-100"
                                onClick={() => clearThrottleMutation.mutate({ instanceId: inst.id, reason: warmupReason })}
                                disabled={clearThrottleMutation.isPending || warmupReason.trim().length < 5}
                              >
                                Limpar freio
                              </Button>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Email */}
        <div className="bg-card border rounded-2xl overflow-hidden">
          <div className="px-5 py-3.5 border-b flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-brand-blue/10 flex items-center justify-center">
                <EnvelopeSimple size={14} weight="fill" className="text-brand-blue" />
              </div>
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Email</p>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground tabular-nums">{emailConfigs.length} conta{emailConfigs.length !== 1 ? 's' : ''}</span>
              {/* Badge "live" removido — mesmo motivo do bloco de WhatsApp
                  acima (RLS sem bypass de admin + risco de vazar smtp_password/
                  gmail_refresh_token via payload completo do Realtime). */}
            </div>
          </div>
          {emailConfigs.length === 0 ? (
            <div className="px-5 py-6 flex flex-col items-center gap-2 text-muted-foreground/50">
              <EnvelopeSimple size={24} />
              <p className="text-xs">Nenhuma conta de email configurada</p>
            </div>
          ) : (
            <div className="divide-y">
              {emailConfigs.map(cfg => (
                <div key={cfg.id} className="px-5 py-3 flex items-center gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <p className="text-sm font-medium truncate">{cfg.name}</p>
                      {cfg.is_verified && (
                        <CheckCircle size={12} weight="fill" className="text-green-500 flex-shrink-0" />
                      )}
                    </div>
                    <p className="text-[11px] text-muted-foreground truncate">{cfg.from_email || cfg.smtp_host || '—'}</p>
                  </div>
                  {cfg.provider === 'gmail' ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border bg-red-500/10 text-red-500 border-red-500/20">
                      <GoogleLogo size={10} weight="bold" /> Gmail
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border bg-brand-blue/10 text-brand-blue border-brand-blue/20">
                      <EnvelopeSimple size={10} weight="bold" /> SMTP
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

      </div>

      {/* Usuários */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users size={14} className="text-muted-foreground" />
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Usuários ({usersWithEmail.length})
            </p>
          </div>
          <Button size="sm" variant="outline" onClick={() => setShowCreateUser(true)} className="h-7 text-xs gap-1">
            <Plus size={12} /> Criar usuário
          </Button>
        </div>
        {usersWithEmail.length === 0 ? (
          <div className="p-6 text-center text-sm text-muted-foreground">Nenhum usuário</div>
        ) : (
          <div className="divide-y">
            {usersWithEmail.map(u => {
              const isOwner = u.role === 'owner'
              return (
                <div key={u.id} className="px-6 py-3 flex items-center gap-3 text-sm">
                  <div className="w-8 h-8 rounded-full bg-muted flex items-center justify-center text-xs font-semibold text-muted-foreground flex-shrink-0 uppercase">
                    {(u.name || '?')[0]}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="font-medium truncate">{u.name || '—'}</p>
                      <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium flex-shrink-0 ${ROLE_COLORS[u.role] ?? 'bg-muted text-muted-foreground'}`}>
                        {ROLE_LABELS[u.role] ?? u.role}
                      </span>
                    </div>
                    {u.email && <p className="text-[11px] text-muted-foreground font-mono truncate">{u.email}</p>}
                    <p className="text-[11px] text-muted-foreground">criado em {new Date(u.created_at).toLocaleDateString('pt-BR')}</p>
                  </div>
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <Button
                      size="sm" variant="ghost"
                      className="h-7 w-7 p-0"
                      onClick={() => { setEditingUser(u); setEditUserName(u.name || ''); setEditUserRole(u.role) }}
                    >
                      <PencilSimple size={13} />
                    </Button>
                    {!isOwner && (
                      <Button
                        size="sm" variant="ghost"
                        className="h-7 w-7 p-0 text-purple-500 hover:text-purple-600 hover:bg-purple-50"
                        onClick={() => setTransferringUser(u)}
                        title="Mover para outra org"
                      >
                        <ArrowRight size={13} />
                      </Button>
                    )}
                    {!isOwner && (
                      <Button
                        size="sm" variant="ghost"
                        className="h-7 w-7 p-0 text-red-500 hover:text-red-600 hover:bg-red-50"
                        disabled={deleteUserMutation.isPending}
                        onClick={() => confirm({
                          title: `Remover ${u.name || u.email || 'usuário'}?`,
                          description: 'O usuário perderá acesso imediatamente. Leads atribuídos ficam na org.',
                          confirmLabel: 'Remover',
                          variant: 'destructive',
                          onConfirm: () => deleteUserMutation.mutate(u.id),
                        })}
                      >
                        <Trash size={13} />
                      </Button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Modal: Criar usuário na org */}
      <Dialog open={showCreateUser} onOpenChange={setShowCreateUser}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Plus size={16} /> Criar usuário na organização
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Nome</label>
              <Input
                placeholder="Nome completo"
                value={createName}
                onChange={e => setCreateName(e.target.value)}
                autoFocus
              />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Email</label>
              <Input
                type="email"
                placeholder="email@empresa.com"
                value={createEmail}
                onChange={e => setCreateEmail(e.target.value)}
              />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Papel</label>
              <CustomSelect
                value={createRole}
                onValueChange={setCreateRole}
                options={[
                  { value: 'member', label: 'Vendedor' },
                  { value: 'admin', label: 'Admin' },
                  { value: 'owner', label: 'Dono' },
                ]}
              />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Senha inicial</label>
              <div className="relative">
                <Input
                  type={showCreatePass ? 'text' : 'password'}
                  placeholder="Mínimo 8 caracteres"
                  value={createPass}
                  onChange={e => setCreatePass(e.target.value)}
                  className="pr-9"
                />
                <button
                  type="button"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  onClick={() => setShowCreatePass(p => !p)}
                >
                  {showCreatePass ? <EyeSlash size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCreateUser(false)}>Cancelar</Button>
            <Button
              onClick={() => {
                // Fase 28.1: promover a "Dono" é consequencial e sem
                // desfazer fácil — o backend já bloqueia um segundo owner,
                // mas mesmo criando o primeiro owner de uma org vale
                // confirmar antes (a UI não pedia nada até aqui).
                if (createRole === 'owner') {
                  confirm({
                    title: 'Criar usuário como Dono da organização?',
                    description: 'O papel "Dono" tem acesso total à organização, incluindo exclusão de conta e dados. Confirme que é isso mesmo.',
                    confirmLabel: 'Criar como Dono',
                    onConfirm: () => createUserMutation.mutate(),
                  })
                  return
                }
                createUserMutation.mutate()
              }}
              disabled={createUserMutation.isPending || !createEmail.trim() || !createName.trim() || createPass.length < 8}
            >
              {createUserMutation.isPending ? <CircleNotch size={14} className="animate-spin" /> : <Plus size={14} />}
              Criar usuário
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal: Editar usuário */}
      <Dialog open={!!editingUser} onOpenChange={open => { if (!open) setEditingUser(null) }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <PencilSimple size={16} /> Editar usuário
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Nome</label>
              <Input
                value={editUserName}
                onChange={e => setEditUserName(e.target.value)}
                autoFocus
              />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Papel</label>
              <CustomSelect
                value={editUserRole}
                onValueChange={setEditUserRole}
                options={[
                  { value: 'member', label: 'Vendedor' },
                  { value: 'admin', label: 'Admin' },
                  { value: 'owner', label: 'Dono' },
                ]}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditingUser(null)}>Cancelar</Button>
            <Button
              onClick={() => {
                // Fase 28.1: promover um membro existente a "Dono" muda a
                // invariante "1 dono por org" da qual todo o resto do produto
                // depende (exclusão de conta, campos customizados, retenção).
                if (editUserRole === 'owner' && editingUser?.role !== 'owner') {
                  confirm({
                    title: 'Promover este usuário a Dono da organização?',
                    description: 'O papel "Dono" tem acesso total à organização, incluindo exclusão de conta e dados. Confirme que é isso mesmo.',
                    confirmLabel: 'Promover a Dono',
                    onConfirm: () => updateUserMutation.mutate(),
                  })
                  return
                }
                updateUserMutation.mutate()
              }}
              disabled={updateUserMutation.isPending || !editUserName.trim()}
            >
              {updateUserMutation.isPending ? <CircleNotch size={14} className="animate-spin" /> : <CheckCircle size={14} />}
              Salvar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Zona de risco */}
      <div className="bg-card border border-red-500/30 rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-red-500/20 bg-red-500/5">
          <p className="text-xs font-semibold uppercase tracking-wider text-red-500 flex items-center gap-2">
            <Warning size={14} weight="fill" /> Zona de risco
          </p>
        </div>
        <div className="divide-y">
          {/* Suspender / reativar */}
          <div className="p-6">
            {org.suspended_at ? (
              <div className="flex items-center justify-between gap-4">
                <div>
                  <p className="text-sm font-semibold">Reativar organização</p>
                  <p className="text-xs text-muted-foreground">
                    Suspensa em {new Date(org.suspended_at).toLocaleString('pt-BR')}
                    {org.suspended_reason && ` — Motivo: ${org.suspended_reason}`}
                  </p>
                </div>
                <Button onClick={() => unsuspendMutation.mutate()} disabled={unsuspendMutation.isPending}>
                  {unsuspendMutation.isPending
                    ? <CircleNotch size={14} className="animate-spin" />
                    : <CheckCircle size={14} />
                  }
                  Reativar
                </Button>
              </div>
            ) : (
              <SuspendForm
                isPending={suspendMutation.isPending}
                onSuspend={(reason) => {
                  confirm({
                    title: `Suspender ${org.name}?`,
                    description: 'Os usuários da org perderão acesso até reativação. Esta ação é reversível e registrada na auditoria.',
                    confirmLabel: 'Suspender',
                    variant: 'destructive',
                    onConfirm: () => suspendMutation.mutate(reason),
                  })
                }}
              />
            )}
          </div>

          {/* Bloco E: kill-switch do WhatsApp Oficial (Meta) -- diferente de
              suspender a org inteira, só bloqueia o canal oficial. */}
          <div className="p-6">
            {org.official_whatsapp_blocked ? (
              <div className="flex items-center justify-between gap-4">
                <div>
                  <p className="text-sm font-semibold">Desbloquear WhatsApp Oficial</p>
                  <p className="text-xs text-muted-foreground">
                    Bloqueado em {org.official_whatsapp_blocked_at && new Date(org.official_whatsapp_blocked_at).toLocaleString('pt-BR')}
                    {org.official_whatsapp_blocked_reason && ` — Motivo: ${org.official_whatsapp_blocked_reason}`}
                  </p>
                </div>
                <Button
                  onClick={() => setOfficialWhatsAppBlockedMutation.mutate({ blocked: false })}
                  disabled={setOfficialWhatsAppBlockedMutation.isPending}
                >
                  {setOfficialWhatsAppBlockedMutation.isPending
                    ? <CircleNotch size={14} className="animate-spin" />
                    : <CheckCircle size={14} />
                  }
                  Desbloquear
                </Button>
              </div>
            ) : (
              <BlockOfficialWhatsAppForm
                isPending={setOfficialWhatsAppBlockedMutation.isPending}
                onBlock={(reason) => {
                  confirm({
                    title: `Bloquear WhatsApp Oficial de ${org.name}?`,
                    description: 'A org perde acesso ao envio pelo canal oficial da Meta (Evolution/WhatsApp não-oficial não é afetado). Reversível, registrado na auditoria.',
                    confirmLabel: 'Bloquear',
                    variant: 'destructive',
                    onConfirm: () => setOfficialWhatsAppBlockedMutation.mutate({ blocked: true, reason }),
                  })
                }}
              />
            )}
          </div>

          {/* Resetar ciclo de leads */}
          <div className="p-6 flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold">Resetar ciclo de leads</p>
              <p className="text-xs text-muted-foreground">
                Zera <strong>leads_used</strong> e reinicia o ciclo agora. Útil pra dar mais leads sem mudar o plano.
              </p>
            </div>
            <Button
              variant="outline"
              onClick={() => confirm({
                title: 'Resetar ciclo de leads?',
                description: `leads_used vai de ${org.leads_used.toLocaleString('pt-BR')} → 0 e o ciclo recomeça agora.`,
                confirmLabel: 'Resetar ciclo',
                onConfirm: () => resetCycleMutation.mutate(),
              })}
              disabled={resetCycleMutation.isPending}
            >
              {resetCycleMutation.isPending
                ? <CircleNotch size={14} className="animate-spin" />
                : <ArrowsClockwise size={14} />
              }
              Resetar ciclo
            </Button>
          </div>

          {/* Resetar cota de campanhas WhatsApp */}
          <div className="p-6 flex items-center justify-between gap-4 border-t">
            <div>
              <p className="text-sm font-semibold">Resetar cota de campanhas WhatsApp</p>
              <p className="text-xs text-muted-foreground">
                Zera <strong>whatsapp_campaigns_used</strong> e reinicia o ciclo agora. Não afeta campanhas extras compradas.
              </p>
            </div>
            <Button
              variant="outline"
              onClick={() => confirm({
                title: 'Resetar cota de campanhas WhatsApp?',
                description: `whatsapp_campaigns_used vai de ${org.whatsapp_campaigns_used.toLocaleString('pt-BR')} → 0 e o ciclo recomeça agora.`,
                confirmLabel: 'Resetar cota',
                onConfirm: () => resetWhatsappCampaignQuotaMutation.mutate(),
              })}
              disabled={resetWhatsappCampaignQuotaMutation.isPending}
            >
              {resetWhatsappCampaignQuotaMutation.isPending
                ? <CircleNotch size={14} className="animate-spin" />
                : <ArrowsClockwise size={14} />
              }
              Resetar cota
            </Button>
          </div>

          {/* ── Estender grace period ─────────────────────────────────────────── */}
          <div className="p-6 flex items-center justify-between gap-4 border-t">
            <div>
              <p className="text-sm font-semibold">Estender grace period</p>
              <p className="text-xs text-muted-foreground">Concede dias extras para recuperação de pagamento sem mexer no Stripe.</p>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="number" min={1} max={30} value={graceDays}
                onChange={e => setGraceDays(Number(e.target.value))}
                className="w-16 h-8 text-sm border rounded-md px-2 text-center"
              />
              <span className="text-xs text-muted-foreground">dias</span>
              <Button size="sm" variant="outline" onClick={() => extendGraceMutation.mutate()} disabled={extendGraceMutation.isPending}>
                {extendGraceMutation.isPending ? <CircleNotch size={13} className="animate-spin" /> : <Timer size={13} />}
                Conceder
              </Button>
            </div>
          </div>

          {/* ── Resetar quota de IA da semana ────────────────────────────────── */}
          <div className="p-6 flex items-center justify-between gap-4 border-t">
            <div>
              <p className="text-sm font-semibold">Resetar quota de IA</p>
              <p className="text-xs text-muted-foreground">
                Zera o contador semanal de qualificações.
                {aiQuotaData?.quota?.[0] && (
                  <span className="ml-1 font-medium text-foreground">
                    Uso atual: {aiQuotaData.quota[0].count} esta semana.
                  </span>
                )}
              </p>
            </div>
            <Button size="sm" variant="outline" onClick={() => resetAiQuotaMutation.mutate()} disabled={resetAiQuotaMutation.isPending}>
              {resetAiQuotaMutation.isPending ? <CircleNotch size={13} className="animate-spin" /> : <ArrowsClockwise size={13} />}
              Resetar quota IA
            </Button>
          </div>

          {/* ── Conceder qualificações de IA extras (saldo persistente — não reseta,
              consumido só depois da cota semanal esgotar, igual ao top-up pago) ── */}
          <div className="p-6 flex items-center justify-between gap-4 border-t">
            <div>
              <p className="text-sm font-semibold">Qualificações de IA extras (saldo, não reseta)</p>
              <p className="text-xs text-muted-foreground">
                {org.extra_ai_qualifications.toLocaleString('pt-BR')} disponíveis — conceder é o equivalente manual ao top-up pago
              </p>
            </div>
            {extraAiMode ? (
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  min={1}
                  placeholder="Qtd."
                  value={extraAiAmount}
                  onChange={e => setExtraAiAmount(e.target.value)}
                  className="h-9 w-24"
                />
                <Input
                  placeholder="Motivo (obrigatório)"
                  value={extraAiReason}
                  onChange={e => setExtraAiReason(e.target.value)}
                  className="h-9 w-56"
                />
                <Button
                  size="sm"
                  variant={extraAiMode === 'revoke' ? 'destructive' : 'default'}
                  onClick={() => extraAiMutation.mutate()}
                  disabled={extraAiMutation.isPending || !extraAiAmount.trim() || extraAiReason.trim().length < 5}
                >
                  {extraAiMutation.isPending && <CircleNotch size={12} className="animate-spin" />}
                  {extraAiMode === 'revoke' ? 'Remover' : 'Conceder'}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => { setExtraAiMode(null); setExtraAiAmount(''); setExtraAiReason('') }}>Cancelar</Button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => setExtraAiMode('grant')}>
                  <Gift size={13} /> Conceder extra
                </Button>
                {org.extra_ai_qualifications > 0 && (
                  <Button size="sm" variant="outline" onClick={() => setExtraAiMode('revoke')}>
                    <Minus size={13} /> Remover
                  </Button>
                )}
              </div>
            )}
          </div>

          {/* ── Desconectar instâncias WhatsApp ──────────────────────────────── */}
          <div className="p-6 flex items-start justify-between gap-4 border-t">
            <div>
              <p className="text-sm font-semibold text-amber-600">Desconectar instâncias WhatsApp</p>
              <p className="text-xs text-muted-foreground">Desconecta todas as instâncias WA da org (medida de segurança).</p>
            </div>
            <div className="flex items-center gap-2">
              <input
                placeholder="Motivo (obrigatório, mín. 5 caracteres)"
                value={disconnectReason}
                onChange={e => setDisconnectReason(e.target.value)}
                className="h-8 text-sm border rounded-md px-2 w-48"
              />
              <Button
                size="sm" variant="outline"
                className="text-amber-600 border-amber-300 hover:bg-amber-50"
                onClick={() => disconnectWaMutation.mutate()}
                disabled={disconnectWaMutation.isPending || disconnectReason.trim().length < 5}
              >
                {disconnectWaMutation.isPending ? <CircleNotch size={13} className="animate-spin" /> : <WifiSlash size={13} />}
                Desconectar
              </Button>
            </div>
          </div>

          {/* ── Conceder trial temporário ─────────────────────────────────────── */}
          <div className="p-6 border-t space-y-3">
            <div>
              <p className="text-sm font-semibold text-purple-600">Conceder trial temporário</p>
              <p className="text-xs text-muted-foreground">Ativa a org por N dias em um plano específico sem cobrança Stripe. Expira automaticamente.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={trialPlan}
                onChange={e => setTrialPlan(e.target.value as typeof trialPlan)}
                className="h-8 text-sm border rounded-md px-2"
              >
                <option value="basico">Básico</option>
                <option value="inicial">Starter</option>
                <option value="pro">Pro</option>
                <option value="business">Business</option>
              </select>
              <input
                type="number" min={1} max={90} value={trialDays}
                onChange={e => setTrialDays(Number(e.target.value))}
                className="w-16 h-8 text-sm border rounded-md px-2 text-center"
              />
              <span className="text-xs text-muted-foreground">dias</span>
              <input
                placeholder="Motivo (obrigatório, min 5 chars)"
                value={trialReason}
                onChange={e => setTrialReason(e.target.value)}
                className="h-8 text-sm border rounded-md px-2 flex-1 min-w-48"
              />
              <Button
                size="sm" variant="outline"
                className="text-purple-600 border-purple-300 hover:bg-purple-50"
                onClick={() => grantTrialMutation.mutate()}
                disabled={grantTrialMutation.isPending || trialReason.trim().length < 5}
              >
                {grantTrialMutation.isPending ? <CircleNotch size={13} className="animate-spin" /> : <Gift size={13} />}
                Conceder trial
              </Button>
            </div>
          </div>

          {/* Excluir organização */}
          <div className="p-6 flex items-center justify-between gap-4 border-t">
            <div>
              <p className="text-sm font-semibold text-red-500">Excluir organização</p>
              <p className="text-xs text-muted-foreground">
                Apaga a org e <strong>todos</strong> os dados associados (leads, campanhas, usuários, conexões). <strong>Irreversível.</strong>
              </p>
            </div>
            <Button
              variant="destructive"
              onClick={() => { setShowDeleteDialog(true); setDeleteConfirmName('') }}
            >
              <Trash size={14} /> Excluir org
            </Button>
          </div>
        </div>
      </div>

      {/* Modal de confirmação de delete */}
      <Dialog open={showDeleteDialog} onOpenChange={(v) => !v && setShowDeleteDialog(false)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-red-500 flex items-center gap-2">
              <Warning size={18} weight="fill" /> Excluir &quot;{org.name}&quot;?
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <p>
              Isso vai apagar permanentemente: <strong>{usersWithEmail.length}</strong> usuário(s),
              todos os leads, campanhas, conexões SMTP/WhatsApp, automações, tags e a subscription.
            </p>
            <p className="text-red-500 font-semibold">Esta ação não pode ser desfeita.</p>
            <div>
              <label className="text-xs font-semibold block mb-1">
                Digite <span className="font-mono bg-muted px-1 rounded">{org.name}</span> pra confirmar:
              </label>
              <Input
                value={deleteConfirmName}
                onChange={e => setDeleteConfirmName(e.target.value)}
                placeholder={org.name}
                autoFocus
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setShowDeleteDialog(false)} disabled={deleteMutation.isPending}>
              Cancelar
            </Button>
            <Button
              variant="destructive"
              onClick={() => deleteMutation.mutate()}
              disabled={deleteMutation.isPending || deleteConfirmName.trim() !== org.name}
            >
              {deleteMutation.isPending ? <CircleNotch size={14} className="animate-spin" /> : <Trash size={14} />}
              Excluir permanentemente
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal: Transferir membro para outra org -- key força remount por
          identidade do membro, independente de como a UI de fundo evolua no
          futuro (defesa extra contra o mesmo tipo de vazamento de estado
          entre destinos já corrigido dentro do próprio TransferMemberDialog). */}
      {transferringUser && (
        <TransferMemberDialog
          key={transferringUser.id}
          member={transferringUser}
          currentOrgId={orgId}
          currentOrgName={org.name}
          onClose={() => setTransferringUser(null)}
        />
      )}

      {/* ── Log de Auditoria ─────────────────────────────────────────────────── */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b bg-muted/30 flex items-center gap-2">
          <ClockCounterClockwise size={16} weight="fill" className="text-muted-foreground" />
          <h3 className="text-sm font-semibold">Histórico de Ações Admin</h3>
          <span className="text-xs text-muted-foreground ml-auto">Últimas 50 ações</span>
        </div>
        <div className="divide-y max-h-80 overflow-y-auto">
          {auditLogError ? (
            <p className="px-6 py-4 text-xs text-red-500">Erro ao carregar histórico de ações. Tente recarregar a página.</p>
          ) : !auditLog?.logs?.length ? (
            <p className="px-6 py-4 text-xs text-muted-foreground">Nenhuma ação registrada.</p>
          ) : auditLog.logs.map((log) => (
            <div key={log.id} className="px-6 py-3 flex items-start justify-between gap-4">
              <div className="flex-1 min-w-0">
                <span className="text-xs font-mono bg-muted px-1.5 py-0.5 rounded text-foreground">{log.action}</span>
                {log.metadata?.reason != null && (
                  <span className="ml-2 text-xs text-muted-foreground">— {String(log.metadata.reason)}</span>
                )}
              </div>
              <span className="text-[10px] text-muted-foreground flex-shrink-0">
                {new Date(log.created_at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* ── Quota de IA semanal ──────────────────────────────────────────────── */}
      {(aiQuotaData?.quota?.length ?? 0) > 0 && (
        <div className="bg-card border rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b bg-muted/30 flex items-center gap-2">
            <Brain size={16} weight="fill" className="text-violet-500" />
            <h3 className="text-sm font-semibold">Uso de IA — Últimas Semanas</h3>
          </div>
          <div className="divide-y">
            {(aiQuotaData?.quota ?? []).map((q) => (
              <div key={q.week_start} className="px-6 py-3 flex items-center justify-between">
                <span className="text-xs text-muted-foreground">Semana {q.week_start}</span>
                <div className="flex items-center gap-3">
                  <span className="text-sm font-semibold">{q.count} qualificações</span>
                  {q.notified_100 && <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-red-100 text-red-600 font-semibold">ESGOTADO</span>}
                  {q.notified_80 && !q.notified_100 && <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-600 font-semibold">80%</span>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function Field({ label, value, mono, small }: { label: string; value: string; mono?: boolean; small?: boolean }) {
  return (
    <div>
      <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold mb-1">{label}</p>
      <p className={`${mono ? 'font-mono' : ''} ${small ? 'text-xs break-all' : 'text-sm'}`}>{value}</p>
    </div>
  )
}

function SuspendForm({ onSuspend, isPending }: { onSuspend: (reason: string) => void; isPending: boolean }) {
  const [reason, setReason] = useState('')
  return (
    <div className="flex items-end gap-3">
      <div className="flex-1">
        <p className="text-sm font-semibold mb-1">Suspender organização</p>
        <p className="text-xs text-muted-foreground mb-2">
          Bloqueia o acesso de todos os usuários da org. Reversível.
        </p>
        <Input
          value={reason}
          onChange={e => setReason(e.target.value)}
          placeholder="Motivo (ex: inadimplência, abuso, solicitação do cliente...)"
          className="h-9"
          disabled={isPending}
        />
      </div>
      <Button variant="destructive" onClick={() => onSuspend(reason.trim() || 'Suspensa por administrador')} disabled={isPending}>
        {isPending ? <CircleNotch size={14} className="animate-spin" /> : <Prohibit size={14} />}
        Suspender
      </Button>
    </div>
  )
}

function BlockOfficialWhatsAppForm({ onBlock, isPending }: { onBlock: (reason: string) => void; isPending: boolean }) {
  const [reason, setReason] = useState('')
  return (
    <div className="flex items-end gap-3">
      <div className="flex-1">
        <p className="text-sm font-semibold mb-1">Bloquear WhatsApp Oficial</p>
        <p className="text-xs text-muted-foreground mb-2">
          Impede envio pelo canal oficial da Meta (kill-switch, não afeta WhatsApp via Evolution nem suspende a org).
        </p>
        <Input
          value={reason}
          onChange={e => setReason(e.target.value)}
          placeholder="Motivo (ex: abuso, qualidade em risco, solicitação da Meta...)"
          className="h-9"
          disabled={isPending}
        />
      </div>
      <Button variant="destructive" onClick={() => onBlock(reason.trim() || 'Bloqueado por administrador')} disabled={isPending}>
        {isPending ? <CircleNotch size={14} className="animate-spin" /> : <WhatsappLogo size={14} />}
        Bloquear
      </Button>
    </div>
  )
}
