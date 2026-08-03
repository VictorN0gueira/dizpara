import { useState, useEffect, useRef, memo } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useSearchParams, useLocation } from 'react-router-dom'
import {
  MegaphoneSimple,
  FunnelSimple,
  Plus,
  EnvelopeSimple,
  WhatsappLogo,
  Users,
  CheckCircle,
  XCircle,
  Clock,
  ArrowRight,
  Trash,
  PaperPlaneTilt,
  TrendUp,
  CopySimple,
  CaretLeft,
  CaretRight,
  PencilSimple,
  ChartBar,
  Eye,
  CursorClick,
  List,
  Play,
  Pause,
  ArrowsClockwise,
} from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import { invalidateCampaigns } from '@/lib/invalidate'
import { useOrg } from '@/contexts/OrgContext'
import { useTeamMembers } from '@/hooks/useTeamMembers'
import { MemberAvatar } from '@/components/ui/MemberAvatar'
import { Button } from '@/components/ui/button'
import { useAlertDialog } from '@/components/ui/alert-dialog'
import { CampaignCreateModal } from '@/components/features/campaigns/CampaignCreateModal'
import type { CampaignPrefill, SequenceStep } from '@/components/features/campaigns/CampaignCreateModal'
import type { DbCampaign, DbOrgMember, CampaignStatus } from '@/types/database'
import { formatNumber } from '@/lib/utils'
import { toast } from 'sonner'

const PAGE_SIZE = 10

const statusConfig: Record<CampaignStatus, { label: string; dot: string; bg: string; text: string }> = {
  rascunho: { label: 'Rascunho', dot: 'bg-muted-foreground', bg: 'bg-muted/50', text: 'text-muted-foreground' },
  agendada: { label: 'Agendada', dot: 'bg-amber-400', bg: 'bg-amber-50 dark:bg-amber-950/30', text: 'text-amber-700 dark:text-amber-400' },
  enviando: { label: 'Enviando', dot: 'bg-brand-cyan animate-pulse', bg: 'bg-brand-cyan/10', text: 'text-brand-cyan' },
  concluida: { label: 'Concluída', dot: 'bg-green-500', bg: 'bg-green-50 dark:bg-green-950/30', text: 'text-green-700 dark:text-green-400' },
  pausada: { label: 'Pausada', dot: 'bg-amber-400', bg: 'bg-amber-50 dark:bg-amber-950/30', text: 'text-amber-700 dark:text-amber-400' },
  erro: { label: 'Erro', dot: 'bg-red-500', bg: 'bg-red-50 dark:bg-red-950/30', text: 'text-red-700 dark:text-red-400' },
}

export default function CampaignsPage() {
  const { org, isAdmin } = useOrg()
  const qc = useQueryClient()
  const location = useLocation()
  const [showCreate, setShowCreate] = useState(
    () => !!(location.state as { openCreate?: boolean } | null)?.openCreate
  )
  const [prefill, setPrefill] = useState<CampaignPrefill | undefined>()
  const [page, setPage] = useState(0)
  const [sendingIds, setSendingIds] = useState<Set<string>>(new Set())
  const [pausingIds, setPausingIds] = useState<Set<string>>(new Set())
  const { confirm, dialog } = useAlertDialog()
  const [searchParams, setSearchParams] = useSearchParams()
  const { data: teamMembers = [] } = useTeamMembers()

  const [viewMode, setViewMode] = useState<'lista' | 'comparativo'>('lista')
  const pageRef = useRef(page)
  useEffect(() => { pageRef.current = page }, [page])

  // Abre o modal pré-preenchido quando vier de "Agendar mensagem individual" no lead
  useEffect(() => {
    const leadId = searchParams.get('prefill_lead')
    if (!leadId) return
    setPrefill({ initialLeadIds: [leadId] })
    setShowCreate(true)
    setSearchParams(prev => { prev.delete('prefill_lead'); return prev }, { replace: true })
  }, [searchParams, setSearchParams])


  const { data, isLoading } = useQuery<{ campaigns: DbCampaign[]; count: number }>({
    queryKey: ['campaigns', org?.id, page],
    queryFn: async () => {
      const from = page * PAGE_SIZE
      const to = from + PAGE_SIZE - 1
      const { data, error, count } = await supabase
        .from('campaigns')
        .select('*', { count: 'exact' })
        .eq('org_id', org!.id)
        .order('created_at', { ascending: false })
        .range(from, to)
      if (error) throw error
      return { campaigns: (data ?? []) as DbCampaign[], count: count ?? 0 }
    },
    enabled: !!org?.id,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  })

  const { data: allStats } = useQuery<{ totalEnviados: number; totalFailed: number; concluidas: number; total: number }>({
    queryKey: ['campaigns-stats', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('campaign_stats')
      if (error) throw error
      return data as { total: number; concluidas: number; totalEnviados: number; totalFailed: number }
    },
    enabled: !!org?.id,
    staleTime: 30_000,
  })

  const { data: analyticsData } = useQuery<DbCampaign[]>({
    queryKey: ['campaigns-analytics', org?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from('campaigns')
        .select('id, name, channel, status, pause_reason, total_recipients, sent_count, failed_count, open_count, click_count, completed_at')
        .eq('org_id', org!.id)
        .not('status', 'eq', 'rascunho')
        .gt('sent_count', 0)
        .order('sent_count', { ascending: false })
        .limit(30)
      return (data ?? []) as DbCampaign[]
    },
    enabled: !!org?.id && viewMode === 'comparativo',
  })

  const { data: campaignFlowIdsArr = [] } = useQuery<string[]>({
    queryKey: ['campaign-active-flows', org?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from('flow_automations')
        .select('nodes')
        .eq('org_id', org!.id)
        .eq('enabled', true)
        .in('trigger_type', ['trigger_campaign_sent', 'trigger_campaign_replied'])
      const ids: string[] = []
      for (const flow of (data ?? []) as Array<{ nodes: unknown }>) {
        const nodes = (flow.nodes ?? []) as Array<{ type?: string; data?: { campaign_id?: string } }>
        for (const node of nodes) {
          if (node.data?.campaign_id && !ids.includes(node.data.campaign_id)) {
            ids.push(node.data.campaign_id)
          }
        }
      }
      return ids
    },
    enabled: !!org?.id && isAdmin,
    staleTime: 60_000,
  })
  const campaignFlowIds = new Set(campaignFlowIdsArr)

  const campaigns = data?.campaigns ?? []
  const totalCount = data?.count ?? 0
  const totalPages = Math.ceil(totalCount / PAGE_SIZE)

  const total = allStats?.total ?? 0
  const concluidas = allStats?.concluidas ?? 0
  const totalEnviados = allStats?.totalEnviados ?? 0
  const totalFailed = allStats?.totalFailed ?? 0
  const deliveryRate = totalEnviados + totalFailed > 0
    ? Math.round((totalEnviados / (totalEnviados + totalFailed)) * 100)
    : 0

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.rpc('delete_campaign', { p_campaign_id: id })
      if (error) throw error
    },
    onSuccess: () => {
      invalidateCampaigns(qc)
      toast.success('Campanha excluída')
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : 'Erro ao excluir campanha'
      toast.error(msg)
    },
  })

  const sendMutation = useMutation({
    mutationFn: async (campaign: DbCampaign) => {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) throw new Error('Não autenticado')

      const isSequence = campaign.campaign_type === 'sequence'
      if (!isSequence) {
        if (campaign.channel === 'whatsapp' && !campaign.whatsapp_instance_id) {
          throw new Error('Nenhuma instância do WhatsApp selecionada. Edite a campanha e selecione uma instância.')
        }
        if (campaign.channel === 'email' && !campaign.email_config_id) {
          throw new Error('Nenhuma configuração de email selecionada. Edite a campanha e configure o remetente.')
        }
      }

      // Sequências: chamar send-email/send-whatsapp apenas muda status → 'enviando'
      // e o advance-sequence cron processa os steps. Campanhas simples: comportamento normal.
      const fn = campaign.channel === 'email' ? 'send-email' : 'send-whatsapp'
      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
      const response = await fetch(`${supabaseUrl}/functions/v1/${fn}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
        body: JSON.stringify({ campaign_id: campaign.id }),
      })
      if (!response.ok) {
        const errText = await response.text().catch(() => '')
        let friendlyMsg = `Falha ao disparar campanha (HTTP ${response.status})`
        try {
          const parsed = JSON.parse(errText)
          const raw = parsed?.error ?? parsed?.message ?? ''
          if (raw === 'Failed to claim recipients') {
            friendlyMsg = 'Não foi possível iniciar o envio. Verifique se a campanha tem destinatários pendentes e tente novamente.'
          } else if (raw === 'whatsapp_campaign_quota_exceeded') {
            friendlyMsg = `Você atingiu o limite de ${parsed.limit} campanhas de WhatsApp deste ciclo. Faça upgrade de plano em Configurações → Cobrança para disparar mais.`
          } else if (raw) {
            friendlyMsg = raw
          }
        } catch { /* usa mensagem padrão */ }
        throw new Error(friendlyMsg)
      }
    },
    onMutate: (campaign) => {
      setSendingIds(prev => new Set([...prev, campaign.id]))
      qc.setQueryData<{ campaigns: DbCampaign[]; count: number }>(
        ['campaigns', org?.id, page],
        old => old ? { ...old, campaigns: old.campaigns.map(c => c.id === campaign.id ? { ...c, status: 'enviando' as CampaignStatus } : c) } : old
      )
      return { toastId: toast.loading(`Disparando "${campaign.name}"...`) }
    },
    onSuccess: (_, campaign, context) => {
      setSendingIds(prev => { const s = new Set(prev); s.delete(campaign.id); return s })
      // Não invalida aqui: o status otimista 'enviando' já está correto e o
      // realtime vai aplicar as atualizações quando send-whatsapp processar.
      // Invalidar agora causaria um flash de status antigo do banco.
      toast.success('Campanha disparada!', { id: context?.toastId })
    },
    onError: (err: Error, campaign, context) => {
      setSendingIds(prev => { const s = new Set(prev); s.delete(campaign.id); return s })
      invalidateCampaigns(qc)
      toast.error(err.message, { id: context?.toastId })
    },
  })

  const resumeMutation = useMutation({
    mutationFn: async (campaign: DbCampaign) => {
      const { error } = await supabase.rpc('resume_campaign', { p_id: campaign.id })
      if (error) throw error
      const isSeq = campaign.campaign_type === 'sequence'
      // Sequências: o RPC já muda status para 'enviando' e o advance-sequence cron
      // vai processar o próximo step no próximo ciclo. Não precisamos chamar Edge Function.
      // Campanhas simples: chamar send-email/send-whatsapp para retomar imediatamente.
      if (!isSeq) {
        const { data: { session } } = await supabase.auth.getSession()
        if (session) {
          const fn = campaign.channel === 'email' ? 'send-email' : 'send-whatsapp'
          const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
          const res = await fetch(`${supabaseUrl}/functions/v1/${fn}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
            body: JSON.stringify({ campaign_id: campaign.id }),
          })
          if (!res.ok) throw new Error(`Erro ao retomar campanha (${res.status})`)
        }
      }
    },
    onMutate: (campaign) => {
      setSendingIds(prev => new Set([...prev, campaign.id]))
      qc.setQueryData<{ campaigns: DbCampaign[]; count: number }>(
        ['campaigns', org?.id, page],
        old => old ? { ...old, campaigns: old.campaigns.map(c => c.id === campaign.id ? { ...c, status: 'enviando' as CampaignStatus, pause_reason: null } : c) } : old
      )
      return { toastId: toast.loading(`Retomando "${campaign.name}"...`) }
    },
    onSuccess: (_, campaign, context) => {
      setSendingIds(prev => { const s = new Set(prev); s.delete(campaign.id); return s })
      // Mesmo padrão do sendMutation: otimista já correto, realtime aplica o resto
      toast.success('Campanha retomada!', { id: context?.toastId })
    },
    onError: (err: Error, campaign, context) => {
      setSendingIds(prev => { const s = new Set(prev); s.delete(campaign.id); return s })
      invalidateCampaigns(qc)
      toast.error(err.message, { id: context?.toastId })
    },
  })

  const pauseMutation = useMutation({
    mutationFn: async (campaign: DbCampaign) => {
      const { error } = await supabase.rpc('pause_campaign', { p_id: campaign.id })
      if (error) throw error
    },
    onMutate: (campaign) => {
      setPausingIds(prev => new Set([...prev, campaign.id]))
      qc.setQueryData<{ campaigns: DbCampaign[]; count: number }>(
        ['campaigns', org?.id, page],
        old => old ? { ...old, campaigns: old.campaigns.map(c => c.id === campaign.id ? { ...c, status: 'pausada' as CampaignStatus } : c) } : old
      )
    },
    onSuccess: (_, campaign) => {
      setPausingIds(prev => { const s = new Set(prev); s.delete(campaign.id); return s })
      invalidateCampaigns(qc)
      toast.success('Campanha pausada')
    },
    onError: (err: Error, campaign) => {
      setPausingIds(prev => { const s = new Set(prev); s.delete(campaign.id); return s })
      invalidateCampaigns(qc)
      toast.error(err.message)
    },
  })

  // Realtime: atualiza status e contadores de campanhas em tempo real
  useEffect(() => {
    if (!org?.id) return
    const channel = supabase
      .channel(`campaigns-list-${org.id}`)
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'campaigns',
        filter: `org_id=eq.${org.id}`,
      }, (payload) => {
        const updated = payload.new as DbCampaign
        qc.setQueryData<{ campaigns: DbCampaign[]; count: number }>(
          ['campaigns', org.id, pageRef.current],
          old => old
            ? { ...old, campaigns: old.campaigns.map(c => c.id === updated.id ? { ...c, ...updated } : c) }
            : old
        )
      })
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'campaigns',
        filter: `org_id=eq.${org.id}`,
      }, () => {
        // Nova campanha criada por outro membro — recarrega a lista
        qc.invalidateQueries({ queryKey: ['campaigns', org.id] })
      })
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [org?.id, qc])

  function handleDuplicate(c: DbCampaign) {
    setPrefill({
      name: `${c.name} (cópia)`,
      channel: c.channel as 'email' | 'whatsapp',
      subject: c.subject ?? undefined,
      body_text: c.body_text ?? undefined,
      body_variants: c.body_variants?.map(v => v.body),
      email_config_id: c.email_config_id ?? undefined,
      whatsapp_instance_id: c.whatsapp_instance_id ?? undefined,
      campaign_type: c.campaign_type,
      interactive: c.interactive,
      // Achado 16.4: faltavam aqui — sem eles, duplicar sempre resetava a
      // campanha nova pros defaults do zod schema, silenciosamente diferente
      // do anti-ban e da mídia configurados na campanha original.
      send_speed: c.send_speed,
      daily_limit: c.daily_limit,
      random_interval: c.random_interval,
      work_hours_start: c.work_hours_start,
      work_hours_end: c.work_hours_end,
      send_optout_footer: c.send_optout_footer,
      ab_test_sample_pct: c.ab_test_sample_pct,
      ab_test_eval_hours: c.ab_test_eval_hours,
      media_url: c.media_url ?? undefined,
      media_type: c.media_type ?? undefined,
    })
    setShowCreate(true)
  }

  async function handleEdit(c: DbCampaign) {
    let existingSteps: CampaignPrefill['existingSteps'] = undefined

    if (c.campaign_type === 'sequence') {
      const { data: rawSteps } = await supabase
        .from('campaign_steps')
        .select('id, channel, body_text, subject, email_config_id, whatsapp_instance_id, delay_hours, delay_condition, media_url, media_type, interactive')
        .eq('campaign_id', c.id)
        .order('step_order', { ascending: true })
      const steps = (rawSteps ?? []) as Array<{
        id: string; channel: string | null; body_text: string | null; subject: string | null
        email_config_id: string | null; whatsapp_instance_id: string | null
        delay_hours: number; delay_condition: string | null
        media_url: string | null; media_type: string | null
        interactive: SequenceStep['interactive']
      }>

      // Achado 16.1 (CRÍTICO, Ultimate Code Review): campaign_instance_configs
      // por step nunca era carregado aqui — o modal de edição sempre partia de
      // instance_split_entries vazio, e o save (CampaignCreateModal:1300)
      // decide se reinsere o split multi-instância com base só nesse campo.
      // Resultado real: editar (e salvar) uma sequência com steps
      // multi-instância apagava o split de TODOS os steps, deixando-os sem
      // nenhuma conexão configurada (nem scalar, nem split — ambos ficam null).
      const stepIds = steps.map(s => s.id)
      const { data: rawStepConfigs } = stepIds.length > 0
        ? await supabase
            .from('campaign_instance_configs')
            .select('id, step_id, instance_id, split_pct, on_limit_action')
            .in('step_id', stepIds)
            .order('sort_order', { ascending: true })
        : { data: [] }
      const configsByStep = new Map<string, Array<{ id: string; instance_id: string; split_pct: number; on_limit_action: string }>>()
      for (const cfg of (rawStepConfigs ?? []) as Array<{ id: string; step_id: string; instance_id: string; split_pct: number; on_limit_action: string }>) {
        const list = configsByStep.get(cfg.step_id) ?? []
        list.push({ id: cfg.id, instance_id: cfg.instance_id, split_pct: cfg.split_pct, on_limit_action: cfg.on_limit_action })
        configsByStep.set(cfg.step_id, list)
      }

      existingSteps = steps.map(s => {
        const stepConfigs = configsByStep.get(s.id) ?? []
        return {
          id: s.id,
          channel: (s.channel ?? 'email') as 'email' | 'whatsapp',
          body_text: s.body_text ?? '',
          subject: s.subject ?? '',
          email_config_id: s.email_config_id ?? '',
          whatsapp_instance_id: s.whatsapp_instance_id ?? '',
          delay_hours: s.delay_hours ?? 0,
          delay_condition: (s.delay_condition ?? 'always') as 'always' | 'if_not_opened' | 'if_not_clicked' | 'if_not_replied',
          media_url: s.media_url ?? undefined,
          media_type: s.media_type ?? undefined,
          interactive: s.interactive,
          instance_split_entries: stepConfigs.length >= 2
            ? stepConfigs.map(cfg => ({ id: cfg.id, instance_id: cfg.instance_id, split_pct: cfg.split_pct }))
            : undefined,
          instance_limit_action: stepConfigs.length >= 2
            ? (stepConfigs[0].on_limit_action as 'wait' | 'redistribute')
            : undefined,
        }
      })
    }

    setPrefill({
      id: c.id,
      name: c.name,
      channel: c.channel as 'email' | 'whatsapp',
      subject: c.subject ?? undefined,
      body_text: c.body_text ?? undefined,
      body_variants: c.body_variants?.map(v => v.body),
      email_config_id: c.email_config_id ?? undefined,
      whatsapp_instance_id: c.whatsapp_instance_id ?? undefined,
      scheduled_at: c.scheduled_at ?? undefined,
      send_speed: c.send_speed,
      daily_limit: c.daily_limit,
      random_interval: c.random_interval,
      work_hours_start: c.work_hours_start,
      work_hours_end: c.work_hours_end,
      send_optout_footer: c.send_optout_footer,
      end_at: c.end_at ?? undefined,
      campaign_type: c.campaign_type,
      ab_test_sample_pct: c.ab_test_sample_pct,
      ab_test_eval_hours: c.ab_test_eval_hours,
      interactive: c.interactive,
      existingSteps,
    })
    setShowCreate(true)
  }

  function handleCloseCreate() {
    setShowCreate(false)
    setPrefill(undefined)
  }

  return (
    <div className="space-y-6">
      {dialog}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold">Campanhas</h2>
          <p className="text-sm text-muted-foreground mt-1">
            {total} campanha{total !== 1 ? 's' : ''} · {formatNumber(totalEnviados)} mensagens enviadas
          </p>
        </div>
        <Button onClick={() => { setPrefill(undefined); setShowCreate(true) }}>
          <Plus size={16} weight="bold" />
          Nova campanha
        </Button>
      </div>

      {/* Summary stat cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {[
          { label: 'Total', value: total, icon: MegaphoneSimple, color: 'text-brand-blue', bg: 'bg-brand-blue/10' },
          { label: 'Concluídas', value: concluidas, icon: CheckCircle, color: 'text-green-500', bg: 'bg-green-100 dark:bg-green-950/40' },
          { label: 'Enviadas', value: formatNumber(totalEnviados), icon: PaperPlaneTilt, color: 'text-brand-cyan', bg: 'bg-brand-cyan/10' },
          { label: 'Taxa entrega', value: `${deliveryRate}%`, icon: TrendUp, color: 'text-amber-500', bg: 'bg-amber-100 dark:bg-amber-950/40' },
        ].map(s => (
          <div key={s.label} className="bg-card border rounded-xl p-4 flex items-center gap-3">
            <div className={`w-9 h-9 rounded-lg ${s.bg} flex items-center justify-center flex-shrink-0`}>
              <s.icon size={17} className={s.color} weight="fill" />
            </div>
            <div>
              <p className="text-lg font-bold leading-tight">{s.value}</p>
              <p className="text-[11px] text-muted-foreground">{s.label}</p>
            </div>
          </div>
        ))}
      </div>

      {/* View toggle */}
      <div className="flex gap-1 p-1 bg-muted/50 rounded-xl border border-border/50 w-fit">
        <button
          type="button"
          onClick={() => setViewMode('lista')}
          className={[
            'flex items-center gap-1.5 py-1.5 px-3 rounded-lg text-xs font-semibold transition-all',
            viewMode === 'lista' ? 'bg-card shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground',
          ].join(' ')}
        >
          <List size={13} /> Lista
        </button>
        <button
          type="button"
          onClick={() => setViewMode('comparativo')}
          className={[
            'flex items-center gap-1.5 py-1.5 px-3 rounded-lg text-xs font-semibold transition-all',
            viewMode === 'comparativo' ? 'bg-card shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground',
          ].join(' ')}
        >
          <ChartBar size={13} /> Comparativo
        </button>
      </div>

      {/* ── Analytics view ── */}
      {viewMode === 'comparativo' && (
        <div className="bg-card border rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b flex items-center gap-2">
            <ChartBar size={15} className="text-brand-blue" />
            <h3 className="font-semibold text-sm">Ranking de campanhas</h3>
            <span className="text-[11px] text-muted-foreground ml-auto">por volume de envio</span>
          </div>
          {!analyticsData || analyticsData.length === 0 ? (
            <div className="p-10 text-center text-muted-foreground text-sm">
              Nenhuma campanha com envios ainda.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/30">
                    <th className="text-left px-5 py-3 text-[11px] font-bold text-muted-foreground uppercase tracking-wider w-8">#</th>
                    <th className="text-left px-4 py-3 text-[11px] font-bold text-muted-foreground uppercase tracking-wider">Campanha</th>
                    <th className="text-right px-4 py-3 text-[11px] font-bold text-muted-foreground uppercase tracking-wider">Enviados</th>
                    <th className="text-right px-4 py-3 text-[11px] font-bold text-muted-foreground uppercase tracking-wider">Entrega / Progresso</th>
                    <th className="text-right px-4 py-3 text-[11px] font-bold text-muted-foreground uppercase tracking-wider">
                      <span className="flex items-center justify-end gap-1"><Eye size={10} /> Abertura</span>
                    </th>
                    <th className="text-right px-4 py-3 text-[11px] font-bold text-muted-foreground uppercase tracking-wider">
                      <span className="flex items-center justify-end gap-1"><CursorClick size={10} /> Cliques</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {analyticsData.map((c, idx) => {
                    const sent = c.sent_count || 0
                    const isConcluida = c.status === 'concluida'
                    const delivery = isConcluida
                      ? (sent + c.failed_count > 0 ? Math.round((sent / (sent + c.failed_count)) * 100) : 0)
                      : (c.total_recipients > 0 ? Math.round((sent / c.total_recipients) * 100) : 0)
                    const openRate = c.channel === 'email' && sent > 0 ? Math.round(((c.open_count || 0) / sent) * 100) : null
                    const clickRate = c.channel === 'email' && sent > 0 ? Math.round(((c.click_count || 0) / sent) * 100) : null
                    const maxSent = analyticsData[0]?.sent_count || 1
                    return (
                      <tr key={c.id} className="hover:bg-muted/30 transition-colors">
                        <td className="px-5 py-3 text-xs font-bold text-muted-foreground">{idx + 1}</td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2 min-w-0">
                            {c.channel === 'email'
                              ? <EnvelopeSimple size={13} className="text-brand-blue flex-shrink-0" />
                              : <WhatsappLogo size={13} className="text-green-500 flex-shrink-0" />}
                            <Link to={`/campaigns/${c.id}`} className="font-medium truncate hover:text-brand-blue transition-colors max-w-[180px]">
                              {c.name}
                            </Link>
                            {c.status === 'pausada' && c.pause_reason && (
                              <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-md flex-shrink-0 ${
                                c.pause_reason === 'error' ? 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400'
                                : c.pause_reason === 'no_engagement' ? 'bg-orange-100 text-orange-700 dark:bg-orange-950/40 dark:text-orange-400'
                                : 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400'
                              }`}>
                                {c.pause_reason === 'error' ? 'Erro' : c.pause_reason === 'no_engagement' ? 'Sem resposta' : c.pause_reason === 'rate_limit' ? 'Limite' : 'Pausada'}
                              </span>
                            )}
                          </div>
                          <div className="mt-1.5 relative h-1.5 bg-muted rounded-full overflow-hidden w-full max-w-[180px]" style={{ marginLeft: 21 }}>
                            <div
                              className="absolute inset-y-0 left-0 bg-brand-blue/40 rounded-full"
                              style={{ width: `${Math.round((sent / maxSent) * 100)}%` }}
                            />
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums font-semibold text-sm">{formatNumber(sent)}</td>
                        <td className="px-4 py-3 text-right">
                          <span className={`text-sm font-bold tabular-nums ${isConcluida ? (delivery >= 90 ? 'text-green-600' : delivery >= 70 ? 'text-amber-500' : 'text-destructive') : 'text-brand-blue'}`}>
                            {delivery}%
                          </span>
                          {!isConcluida && (
                            <div className="text-[9px] text-muted-foreground/60 leading-none mt-0.5">progresso</div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {openRate !== null ? (
                            <span className={`text-sm font-bold tabular-nums ${openRate >= 20 ? 'text-brand-cyan' : 'text-muted-foreground'}`}>
                              {openRate}%
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground/40">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {clickRate !== null ? (
                            <span className={`text-sm font-bold tabular-nums ${clickRate >= 5 ? 'text-purple-500' : 'text-muted-foreground'}`}>
                              {clickRate}%
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground/40">—</span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Campaigns list */}
      {viewMode === 'lista' && (
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b">
          <h3 className="font-semibold text-sm">Todas as campanhas</h3>
          {totalCount > 0 && (
            <span className="text-xs text-muted-foreground">
              {totalCount} campanha{totalCount !== 1 ? 's' : ''}
            </span>
          )}
        </div>

        {isLoading ? (
          <div className="p-10 text-center">
            <div className="w-7 h-7 border-2 border-brand-blue border-t-transparent rounded-full animate-spin mx-auto" />
          </div>
        ) : campaigns.length === 0 && page === 0 ? (
          <div className="p-14 text-center">
            <div className="w-14 h-14 rounded-2xl bg-brand-blue/10 flex items-center justify-center mx-auto mb-3">
              <MegaphoneSimple size={26} className="text-brand-blue" />
            </div>
            <p className="font-semibold">Nenhuma campanha ainda</p>
            <p className="text-sm text-muted-foreground mt-1 mb-4">
              Crie sua primeira campanha de email ou WhatsApp
            </p>
            <Button onClick={() => { setPrefill(undefined); setShowCreate(true) }}>
              <Plus size={15} weight="bold" />
              Nova campanha
            </Button>
          </div>
        ) : (
          <>
            {/* Mobile: card list */}
            <div className="md:hidden divide-y">
              {campaigns.map(c => {
                const sc = statusConfig[c.status]
                const mobileCreator = c.created_by ? (teamMembers.find(m => m.id === c.created_by) ?? null) : null
                const mobileStarter = c.started_by ? (teamMembers.find(m => m.id === c.started_by) ?? null) : null
                return (
                  <Link
                    key={c.id}
                    to={`/campaigns/${c.id}`}
                    className="flex items-start gap-3 px-4 py-3.5 hover:bg-zinc-50 dark:hover:bg-zinc-800/50 transition-colors"
                  >
                    <div className={`w-2 h-2 rounded-full mt-1.5 flex-shrink-0 ${sc.dot}`} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className="font-semibold text-sm break-words min-w-0">{c.name}</span>
                        <span className={`text-xs font-medium flex-shrink-0 ${sc.text}`}>{sc.label}</span>
                      </div>
                      <div className="flex items-center gap-3 text-xs text-muted-foreground">
                        {c.campaign_type === 'sequence' ? (
                          <span className="flex items-center gap-1 text-purple-600 dark:text-purple-400">
                            <ArrowsClockwise size={11} weight="bold" /> Sequência
                          </span>
                        ) : c.channel === 'whatsapp' ? (
                          <span className="flex items-center gap-1">
                            <WhatsappLogo size={11} className="text-green-500" /> WhatsApp
                          </span>
                        ) : (
                          <span className="flex items-center gap-1">
                            <EnvelopeSimple size={11} className="text-brand-blue" /> Email
                          </span>
                        )}
                        {c.sent_count != null && c.sent_count > 0 && (
                          <span>{formatNumber(c.sent_count)} enviados</span>
                        )}
                      </div>
                      {(mobileCreator || mobileStarter) && (
                        <div className="flex items-center gap-2 mt-1 flex-wrap">
                          {mobileCreator && (
                            <MemberAvatar name={mobileCreator.name} avatarUrl={mobileCreator.avatar_url} size="xs" showName />
                          )}
                          {mobileStarter && mobileStarter.id !== mobileCreator?.id && (
                            <span className="flex items-center gap-1 text-[11px] text-muted-foreground/60">
                              <span>· disparada por</span>
                              <MemberAvatar name={mobileStarter.name} avatarUrl={mobileStarter.avatar_url} size="xs" showName />
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </Link>
                )
              })}
            </div>

            {/* Desktop: CampaignRow list */}
            <div className="hidden md:block divide-y">
              {campaigns.map(c => (
                <CampaignRow
                  key={c.id}
                  campaign={c}
                  createdByMember={c.created_by ? (teamMembers.find(m => m.id === c.created_by) ?? null) : null}
                  startedByMember={c.started_by ? (teamMembers.find(m => m.id === c.started_by) ?? null) : null}
                  isAdmin={isAdmin}
                  hasActiveFlow={campaignFlowIds.has(c.id)}
                  onDelete={() => confirm({
                    title: `Excluir "${c.name}"?`,
                    description: 'Esta ação não pode ser desfeita. Todos os destinatários e logs serão removidos.',
                    confirmLabel: 'Excluir',
                    onConfirm: () => deleteMutation.mutate(c.id),
                  })}
                  onSend={() => sendMutation.mutate(c)}
                  onResume={() => resumeMutation.mutate(c)}
                  onPause={() => pauseMutation.mutate(c)}
                  onDuplicate={() => handleDuplicate(c)}
                  onEdit={() => handleEdit(c)}
                  sending={sendingIds.has(c.id)}
                  pausing={pausingIds.has(c.id)}
                />
              ))}
            </div>
            {/* end hidden md:block */}

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="flex items-center justify-between px-5 py-3 border-t">
                <span className="text-xs text-muted-foreground">
                  Página {page + 1} de {totalPages}
                </span>
                <div className="flex items-center gap-1">
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 w-8 p-0"
                    disabled={page === 0}
                    onClick={() => setPage(p => Math.max(0, p - 1))}
                  >
                    <CaretLeft size={13} />
                  </Button>
                  {Array.from({ length: totalPages }, (_, i) => i)
                    .filter(i => Math.abs(i - page) <= 2)
                    .map(i => (
                      <Button
                        key={i}
                        variant={i === page ? 'default' : 'outline'}
                        size="sm"
                        className="h-8 w-8 p-0 text-xs"
                        onClick={() => setPage(i)}
                      >
                        {i + 1}
                      </Button>
                    ))}
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 w-8 p-0"
                    disabled={page >= totalPages - 1}
                    onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
                  >
                    <CaretRight size={13} />
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
      )}

      {showCreate && (
        <CampaignCreateModal
          prefill={prefill}
          onClose={handleCloseCreate}
          onSuccess={() => {
            invalidateCampaigns(qc)
            handleCloseCreate()
          }}
        />
      )}
    </div>
  )
}

const CampaignRow = memo(function CampaignRow({
  campaign: c,
  createdByMember,
  startedByMember,
  isAdmin,
  hasActiveFlow,
  onDelete,
  onSend,
  onResume,
  onPause,
  onDuplicate,
  onEdit,
  sending,
  pausing,
}: {
  campaign: DbCampaign
  createdByMember?: DbOrgMember | null
  startedByMember?: DbOrgMember | null
  isAdmin?: boolean
  hasActiveFlow?: boolean
  onDelete: () => void
  onSend: () => void
  onResume: () => void
  onPause: () => void
  onDuplicate: () => void
  onEdit: () => void
  sending: boolean
  pausing: boolean
}) {
  const s = statusConfig[c.status]
  const isEmail = c.channel === 'email'
  const canEdit = c.status === 'rascunho' || c.status === 'pausada' || c.status === 'agendada' || c.status === 'enviando' || c.status === 'erro'
  const isCompleted = c.status === 'concluida'
  const completionRate = c.total_recipients > 0
    ? Math.round(((c.sent_count + c.failed_count) / c.total_recipients) * 100)
    : null
  const deliveryRate = c.sent_count + c.failed_count > 0
    ? Math.round((c.sent_count / (c.sent_count + c.failed_count)) * 100)
    : null
  const displayRate = isCompleted ? deliveryRate : completionRate
  const rateLabel = isCompleted ? 'entrega' : 'progresso'

  return (
    <div className="flex items-center gap-4 px-5 py-4 hover:bg-muted/20 transition-colors group">
      {/* Channel icon */}
      <div className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${
        c.campaign_type === 'sequence'
          ? 'bg-purple-100 dark:bg-purple-950/40'
          : isEmail ? 'bg-brand-blue/10' : 'bg-green-100 dark:bg-green-950/40'
      }`}>
        {c.campaign_type === 'sequence'
          ? <ArrowsClockwise size={18} className="text-purple-600 dark:text-purple-400" weight="bold" />
          : isEmail
            ? <EnvelopeSimple size={18} className="text-brand-blue" weight="fill" />
            : <WhatsappLogo size={18} className="text-green-600" weight="fill" />
        }
      </div>

      {/* Info */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <p className="font-semibold text-sm break-words">{c.name}</p>
          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold ${s.bg} ${s.text}`}>
            <span className={`w-1.5 h-1.5 rounded-full ${s.dot}`} />
            {s.label}
          </span>
          <span className="text-[10px] text-muted-foreground/60 px-1.5 py-0.5 bg-muted/50 rounded-full">
            {isEmail ? 'Email' : 'WhatsApp'}
          </span>
          {hasActiveFlow && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-violet-100 dark:bg-violet-950/40 text-violet-700 dark:text-violet-400">
              🔗 Fluxo ativo
            </span>
          )}
          {c.campaign_type === 'sequence' ? (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-purple-100 dark:bg-purple-950/40 text-purple-700 dark:text-purple-400">
              <ArrowsClockwise size={9} weight="bold" />
              Sequência
            </span>
          ) : c.campaign_type === 'marketing' ? (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-brand-blue/10 text-brand-blue">
              <MegaphoneSimple size={9} weight="fill" />
              Marketing
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-brand-cyan/10 text-brand-cyan">
              <FunnelSimple size={9} weight="fill" />
              Prospecção
            </span>
          )}
        </div>

        <div className="flex items-center gap-4 mt-1.5 flex-wrap">
          {/* Criada por X */}
          {createdByMember && (
            <span className="flex items-center gap-1 text-[11px] text-muted-foreground/70">
              <MemberAvatar
                name={createdByMember.name}
                avatarUrl={createdByMember.avatar_url}
                size="xs"
                showName
              />
            </span>
          )}
          {/* Disparada por Y (só exibe se diferente de quem criou) */}
          {startedByMember && startedByMember.id !== createdByMember?.id && (
            <span className="flex items-center gap-1 text-[11px] text-muted-foreground/70">
              <span className="text-muted-foreground/40">·</span>
              <span>disparada por</span>
              <MemberAvatar
                name={startedByMember.name}
                avatarUrl={startedByMember.avatar_url}
                size="xs"
                showName
              />
            </span>
          )}
          <span className="text-xs text-muted-foreground flex items-center gap-1">
            <Users size={11} />
            {c.total_recipients} dest.
          </span>
          {c.sent_count > 0 && (
            <span className="text-xs text-green-600 flex items-center gap-1">
              <CheckCircle size={11} />
              {c.sent_count} enviados
            </span>
          )}
          {c.failed_count > 0 && (
            <span className="text-xs text-red-500 flex items-center gap-1">
              <XCircle size={11} />
              {c.failed_count} falhas
            </span>
          )}
          {c.scheduled_at && c.status === 'agendada' && (
            <span className="text-xs text-muted-foreground flex items-center gap-1">
              <Clock size={11} />
              {new Date(c.scheduled_at).toLocaleString('pt-BR')}
            </span>
          )}
          {c.status === 'enviando' && c.next_batch_at && (new Date(c.next_batch_at).getTime() - Date.now()) > 45 * 60 * 1000 && (
            <span className="text-xs text-blue-500 dark:text-blue-400 flex items-center gap-1">
              <Clock size={11} />
              Dispara{' '}
              {new Date(c.next_batch_at).toLocaleString('pt-BR', {
                timeZone: 'America/Sao_Paulo',
                weekday: 'short',
                day: 'numeric',
                month: 'short',
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
          )}
        </div>

        {/* Progress / delivery bar */}
        {displayRate !== null && (
          <div className="flex items-center gap-2 mt-2">
            <div className="flex-1 max-w-32 h-1 bg-muted rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full ${isCompleted ? (displayRate === 100 ? 'bg-green-500' : displayRate > 50 ? 'bg-brand-cyan' : 'bg-amber-400') : 'bg-brand-blue/60'}`}
                style={{ width: `${displayRate}%` }}
              />
            </div>
            <span className="text-[10px] text-muted-foreground tabular-nums">{displayRate}% <span className="opacity-60">{rateLabel}</span></span>
          </div>
        )}
      </div>

      {/* Navigate arrow — always visible */}
      <Link to={`/campaigns/${c.id}`} className="flex-shrink-0" aria-label={`Ver detalhes de ${c.name}`}>
        <Button variant="ghost" size="sm" className="h-8 w-8 p-0 text-muted-foreground" tabIndex={-1} aria-hidden="true">
          <ArrowRight size={14} />
        </Button>
      </Link>

      {/* Hover actions */}
      <div className="flex items-center gap-1 flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
        {isAdmin && c.status === 'enviando' && (
          <Button
            variant="outline"
            size="sm"
            className="h-8 text-xs gap-1"
            onClick={onPause}
            disabled={pausing}
          >
            {pausing
              ? <><span className="w-3 h-3 border-2 border-foreground/20 border-t-foreground/60 rounded-full animate-spin" /> Pausando...</>
              : <><Pause size={12} weight="fill" /> Pausar</>
            }
          </Button>
        )}
        {isAdmin && c.status === 'pausada' && (
          <Button
            size="sm"
            className="h-8 text-xs gap-1 bg-green-600 hover:bg-green-700 text-white"
            onClick={onResume}
            disabled={sending}
          >
            {sending
              ? <><span className="w-3 h-3 border-2 border-white/40 border-t-white rounded-full animate-spin" /> Retomando...</>
              : <><Play size={12} weight="fill" /> Retomar</>
            }
          </Button>
        )}
        {(c.status === 'rascunho' || c.status === 'erro') && (
          <Button
            size="sm"
            className="h-8 text-xs gap-1"
            onClick={onSend}
            disabled={sending}
          >
            {sending
              ? <><span className="w-3 h-3 border-2 border-white/40 border-t-white rounded-full animate-spin" /> Enviando...</>
              : <><PaperPlaneTilt size={12} /> Enviar</>
            }
          </Button>
        )}
        {canEdit && (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 w-8 p-0 text-muted-foreground hover:text-brand-blue"
            title="Editar campanha"
            onClick={onEdit}
          >
            <PencilSimple size={14} />
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="h-8 w-8 p-0 text-muted-foreground hover:text-brand-blue"
          title="Duplicar campanha"
          onClick={onDuplicate}
        >
          <CopySimple size={14} />
        </Button>
        {isAdmin && (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 w-8 p-0 text-muted-foreground hover:text-destructive"
            title="Excluir campanha"
            onClick={onDelete}
          >
            <Trash size={14} />
          </Button>
        )}
      </div>
    </div>
  )
})
