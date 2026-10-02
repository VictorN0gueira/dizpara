import { useState, useEffect, useMemo, lazy, Suspense } from 'react'
import { useParams, Link } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  EnvelopeSimple,
  WhatsappLogo,
  Users,
  CheckCircle,
  XCircle,
  Clock,
  ArrowClockwise,
  WarningCircle,
  MagnifyingGlass,
  FileText,
  VideoCamera,
  DownloadSimple,
  ShieldCheck,
  Hourglass,
  Pause,
  Play,
  ArrowCounterClockwise,
  Moon,
  Prohibit,
  Eye,
  CursorClick,
  Shuffle,
  Trophy,
  SimCard,
  PencilSimple,
  Plus,
  Trash,
  CaretDown,
  CaretUp,
  Tag,
  Printer,
  ChatsCircle,
  CalendarX,
  CurrencyCircleDollar,
  ShieldWarning,
  CreditCard,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { invalidateCampaigns } from '@/shared/lib/invalidate'
import { formatBRL } from '@/shared/lib/currency'
import { useOrg } from '@/app/providers/OrgContext'
import { Button } from '@/shared/ui/button'
import { Badge } from '@/shared/ui/badge'
import { Progress } from '@/shared/ui/progress'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import { getErrorMeta, TONE_CLASSES } from '@/shared/lib/recipientErrorMeta'
import { campaignStatusConfig as statusConfig, recipientStatusConfig } from '@/shared/lib/campaignStatusMeta'
import { getWarmupState, MATURE_DAILY_CAP } from '@/shared/lib/warmup'
import { buildReplyCurveData, computeAvgReplyTimeHours } from '@/shared/lib/replyCurve'
import { buildTagPerformance } from '@/shared/lib/tagPerformance'
import { downloadRecipientsCsv } from '@/shared/lib/exportCampaignRecipients'
import { CampaignTimeline } from '@/features/campaigns/components/CampaignTimeline'
import { CampaignSummaryCard } from '@/features/campaigns/components/CampaignSummaryCard'
import { toast } from 'sonner'

const BatchSentChart = lazy(() => import('@/shared/components/charts/LazyCampaignCharts').then(m => ({ default: m.BatchSentChart })))
const EmailFunnelChart = lazy(() => import('@/shared/components/charts/LazyCampaignCharts').then(m => ({ default: m.EmailFunnelChart })))
const ErrorBreakdownChart = lazy(() => import('@/shared/components/charts/LazyCampaignCharts').then(m => ({ default: m.ErrorBreakdownChart })))
const ReplyCurveChart = lazy(() => import('@/shared/components/charts/LazyCampaignCharts').then(m => ({ default: m.ReplyCurveChart })))

import { PERMANENT_ERROR_KINDS, NOT_SAFE_FOR_BULK_RETRY_KINDS } from '@/shared/lib/retryEligibility'
import { resolvePrice } from '@/shared/lib/whatsappConversationPrice'
import { extractTemplateBodyText, extractTemplateExampleValues, resolveTemplatePreviewText } from '@/shared/lib/whatsappTemplatePreview'
import { parseTemplateComponents } from '@/shared/lib/whatsappTemplate/parse'
import { interpolateVars } from '@/shared/lib/messageVars'
import { PhoneFrame } from '@/features/campaigns/components/preview/PhoneFrame'
import { MessagePreview } from '@/features/campaigns/components/preview/MessagePreview'
import { fromPlainText, fromTemplate } from '@/features/campaigns/components/preview/previewAdapters'
import { useTemplateMediaPreviewUrls } from '@/features/campaigns/components/preview/useTemplateMediaPreviewUrls'
import type { DbCampaign, DbCampaignRecipient, RecipientErrorKind, DbCampaignStep, DbCampaignInstanceConfig, InstanceConfigStatus, InstanceLimitAction, DbCampaignEvent, DbWhatsappGroup, DbWhatsAppTemplate, DbWhatsAppConversationPrice } from '@/shared/types/database'

interface RecipientWithLead extends DbCampaignRecipient {
  leads: { name: string; email: string | null; phone: string | null; tags: string[] | null } | null
}

type FilterTab = 'todos' | 'falhou' | 'enviado' | 'pendente'

// Cores copiadas de WhatsAppTemplates.tsx:33-49 (STATUS_CONFIG/CATEGORY_CONFIG,
// não exportados de lá) -- só os campos usados no bloco de template desta tela.
const TEMPLATE_STATUS_COLOR: Record<string, { bg: string; text: string }> = {
  draft: { bg: 'bg-muted/50', text: 'text-muted-foreground' },
  pending: { bg: 'bg-amber-50 dark:bg-amber-950/30', text: 'text-amber-700 dark:text-amber-400' },
  approved: { bg: 'bg-green-50 dark:bg-green-950/30', text: 'text-green-700 dark:text-green-400' },
  rejected: { bg: 'bg-red-50 dark:bg-red-950/30', text: 'text-red-700 dark:text-red-400' },
  paused: { bg: 'bg-amber-50 dark:bg-amber-950/30', text: 'text-amber-700 dark:text-amber-400' },
  disabled: { bg: 'bg-red-50 dark:bg-red-950/30', text: 'text-red-700 dark:text-red-400' },
}

const TEMPLATE_STATUS_LABEL: Record<string, string> = {
  draft: 'Rascunho',
  pending: 'Em análise',
  approved: 'Aprovado',
  rejected: 'Rejeitado',
  paused: 'Pausado',
  disabled: 'Desativado',
}

// SERVICE incluído aqui (Task 3, Bloco 5) além dos 3 valores de
// WhatsAppTemplateCategory -- whatsapp_official_usage_log.category é
// WhatsAppUsageCategory (= WhatsAppTemplateCategory | 'SERVICE'), então o
// breakdown de custo por categoria pode conter uma linha SERVICE (texto
// livre dentro da janela de 24h, sempre gratuita) que nunca aparece no
// bloco de template (esse só lista a categoria do próprio template).
const TEMPLATE_CATEGORY_COLOR: Record<string, { bg: string; text: string }> = {
  MARKETING: { bg: 'bg-purple-500/10', text: 'text-purple-700 dark:text-purple-400' },
  UTILITY: { bg: 'bg-blue-500/10', text: 'text-blue-700 dark:text-blue-400' },
  AUTHENTICATION: { bg: 'bg-amber-500/10', text: 'text-amber-700 dark:text-amber-400' },
  SERVICE: { bg: 'bg-slate-500/10', text: 'text-slate-700 dark:text-slate-400' },
}

const TEMPLATE_CATEGORY_LABEL: Record<string, string> = {
  MARKETING: 'Marketing',
  UTILITY: 'Utilidade',
  AUTHENTICATION: 'Autenticação',
  SERVICE: 'Atendimento (gratuita)',
}

export default function CampaignDetailPage() {
  const { id } = useParams<{ id: string }>()
  const { org, isAdmin } = useOrg()
  const qc = useQueryClient()
  const [filter, setFilter] = useState<FilterTab>('todos')
  const [search, setSearch] = useState('')
  const [errorKindFilter, setErrorKindFilter] = useState<string>('todos')
  const [expandedRecipientId, setExpandedRecipientId] = useState<string | null>(null)

  const { data: campaign, isLoading: loadingCampaign, error: campaignError } = useQuery<DbCampaign>({
    queryKey: ['campaign', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaigns')
        .select('*')
        .eq('id', id!)
        .single()
      if (error) throw error
      return data as DbCampaign
    },
    enabled: !!id && !!org?.id,
  })

  // Instância de WhatsApp da campanha — pra exibir aviso de aquecimento (warm-up)
  // ── Estado de edição de distribuição multi-instância ──────────────────────
  const [editingSplit, setEditingSplit] = useState(false)
  const [editEntries, setEditEntries] = useState<Array<{ id: string; instance_id: string; split_pct: number }>>([])
  const [editLimitAction, setEditLimitAction] = useState<InstanceLimitAction>('wait')
  const [savingSplit, setSavingSplit] = useState(false)

  // Fechar editor de split quando a campanha sair de 'pausada' (ex: usuário clica Retomar).
  // Usar effect separado do canal Realtime para evitar stale closure no handler.
  useEffect(() => {
    if (campaign?.status !== 'pausada') {
      setEditingSplit(false)
    }
  }, [campaign?.status])

  // Fase 2, Bloco 5 (Task 2): `provider` foi adicionado ao select pra exibir
  // o badge "API Meta" no header. Limitação de escopo: esta query só cobre
  // campanha SIMPLES (campaign.whatsapp_instance_id) -- sequência/split
  // multi-instância usam `instanceConfigs`/`recipients[].whatsapp_instance_id`,
  // então o badge de provider, nesta task, só aparece pra campanha simples
  // com instância Meta. Não persegue cobertura de sequência/split aqui
  // (mesma decisão de escopo já tomada em partes do Bloco 4).
  const { data: waInstance } = useQuery<{ connected_at: string | null; provider: string | null } | null>({
    queryKey: ['campaign-wa-instance', id],
    queryFn: async () => {
      if (!campaign?.whatsapp_instance_id) return null
      const { data } = await supabase
        .from('whatsapp_instances')
        .select('connected_at, provider')
        .eq('id', campaign.whatsapp_instance_id)
        .maybeSingle()
      return data as { connected_at: string | null; provider: string | null } | null
    },
    enabled: !!campaign?.whatsapp_instance_id && campaign?.channel === 'whatsapp',
  })

  // Fase 2, Bloco 5 (Task 2): template aprovado vinculado à campanha (bloco de
  // exibição no corpo da página). Mesma limitação de escopo do badge de
  // provider acima -- só campanha SIMPLES (campaign.whatsapp_template_id).
  // Sequência tem whatsapp_template_id por-step (campaign_steps, migration
  // 525) e não é coberta aqui.
  const { data: linkedTemplate } = useQuery<DbWhatsAppTemplate | null>({
    queryKey: ['campaign-template', campaign?.whatsapp_template_id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('whatsapp_templates')
        .select('*')
        .eq('id', campaign!.whatsapp_template_id!)
        .maybeSingle()
      if (error) throw error
      return data as DbWhatsAppTemplate | null
    },
    enabled: !!campaign?.whatsapp_template_id,
  })

  const { data: instanceConfigs } = useQuery<DbCampaignInstanceConfig[]>({
    queryKey: ['campaign-instance-configs', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaign_instance_configs')
        .select('*, whatsapp_instances(id, instance_name, phone_number)')
        .eq('campaign_id', id!)
        .is('step_id', null)
        .order('sort_order', { ascending: true })
      if (error) throw error
      return (data ?? []) as DbCampaignInstanceConfig[]
    },
    enabled: !!id && !!campaign && campaign.channel === 'whatsapp' && campaign.campaign_type !== 'sequence',
    refetchInterval: campaign?.status === 'enviando' ? 15_000 : false,
  })

  // Instâncias disponíveis para o seletor de edição de split — só carrega quando abrindo o editor.
  // Fase 26.10: precisa trazer TODAS as instâncias (não só 'connected') pra
  // que o chip atualmente atribuído — se estiver desconectado — sempre tenha
  // um <option> correspondente no <select>. Sem isso, o select ficava sem
  // nenhuma option com o value atual e o navegador renderizava a primeira
  // option da lista (outra conexão qualquer), fazendo o usuário achar que o
  // split já apontava pra ela — e salvar sem querer com o chip caído.
  const { data: availableInstances } = useQuery<Array<{ id: string; instance_name: string; phone_number: string | null; status: string }>>({
    queryKey: ['available-instances-for-split', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('whatsapp_instances')
        .select('id, instance_name, phone_number, status')
        .eq('org_id', org!.id)
        .order('instance_name', { ascending: true })
      if (error) throw error
      return (data ?? []) as Array<{ id: string; instance_name: string; phone_number: string | null; status: string }>
    },
    enabled: editingSplit,
  })
  // Só instâncias conectadas podem ser oferecidas como NOVA escolha (troca ou
  // "adicionar conexão") — a instância atual de um chip pode ser exibida
  // mesmo desconectada, mas nunca é seguro direcionar tráfego novo pra uma.
  const connectedInstances = (availableInstances ?? []).filter(i => i.status === 'connected')

  const { data: recipients, isLoading: loadingRecipients } = useQuery<RecipientWithLead[]>({
    queryKey: ['campaign-recipients', id],
    queryFn: async () => {
      // Limita a 3000 para evitar travamento do browser em campanhas grandes.
      // Para auditar uma campanha Pro (1300 leads), use a exportação CSV.
      const { data, error } = await supabase
        .from('campaign_recipients')
        .select('*, leads(name, email, phone, tags)')
        .eq('campaign_id', id!)
        .order('created_at', { ascending: true })
        .limit(3000)
      if (error) throw error
      return (data ?? []) as unknown as RecipientWithLead[]
    },
    enabled: !!id,
    // Polling de fallback a cada 30s caso o Realtime caia; desativa quando concluída
    refetchInterval: campaign?.status === 'enviando' ? 30_000 : false,
  })

  // Detalhes de catálogo dos grupos (participantes, foto, "só admins postam") —
  // não vem no select de campaign_recipients, precisa de join client-side com whatsapp_groups.
  const hasGroupRecipients = (recipients ?? []).some(r => r.recipient_type === 'wa_group')
  // Visibilidade do cooldown anti-ban — 'pulado' nunca aparece em
  // campaign_error_breakdown (que só conta 'falhou'), por isso precisa de
  // um card próprio pra não ficar invisível.
  // status 'pendente' (não mais 'pulado') desde a Fase 2.5 da auditoria — o
  // recipient é reagendado (retry_after = meia-noite BRT seguinte), não
  // descartado da campanha. error_kind continua marcando o motivo.
  const puladosPorCooldown = (recipients ?? []).filter(r => r.status === 'pendente' && r.error_kind === 'deduped_today')
  const [showPuladosDetail, setShowPuladosDetail] = useState(false)
  // Bloco 9 (Fase 3, Task 3): aba ativa do preview em modo 'combined' na
  // seção "Mensagem enviada" -- mesmo padrão de combinedPreviewTab em
  // CampaignCreateModal.tsx (Bloco 6b-2, Task 5).
  const [sentMessageTab, setSentMessageTab] = useState<'free' | 'template'>('free')
  const { data: campaignWaGroups } = useQuery<DbWhatsappGroup[]>({
    queryKey: ['campaign-recipients-wa-groups', campaign?.whatsapp_instance_id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('whatsapp_groups')
        .select('*')
        .eq('instance_id', campaign!.whatsapp_instance_id!)
      if (error) throw error
      return (data ?? []) as DbWhatsappGroup[]
    },
    enabled: !!campaign?.whatsapp_instance_id && hasGroupRecipients,
  })
  const waGroupByJid = useMemo(() => {
    const map = new Map<string, DbWhatsappGroup>()
    for (const g of campaignWaGroups ?? []) map.set(g.group_jid, g)
    return map
  }, [campaignWaGroups])

  // ── Sequence steps (only for sequence campaigns) ──────────────────────────
  const { data: sequenceSteps } = useQuery<DbCampaignStep[]>({
    queryKey: ['campaign-steps', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaign_steps')
        .select('*')
        .eq('campaign_id', id!)
        .order('step_order', { ascending: true })
      if (error) throw error
      return (data ?? []) as DbCampaignStep[]
    },
    enabled: !!id && campaign?.campaign_type === 'sequence',
  })

  // Campanhas conflitantes: mesma instância WhatsApp com status 'enviando'
  const { data: conflictingCampaigns } = useQuery<{ id: string; name: string }[]>({
    queryKey: ['campaign-conflicts', campaign?.id, campaign?.whatsapp_instance_id],
    queryFn: async () => {
      if (!campaign?.whatsapp_instance_id) return []
      const { data } = await supabase
        .from('campaigns')
        .select('id, name')
        .eq('whatsapp_instance_id', campaign.whatsapp_instance_id)
        .eq('status', 'enviando')
        .neq('id', campaign.id!)
        .limit(5)
      return data ?? []
    },
    enabled: !!campaign?.id &&
             !!campaign?.whatsapp_instance_id &&
             ['rascunho', 'agendada'].includes(campaign?.status ?? ''),
  })

  // ── Realtime: atualiza destinatários e contadores em tempo real ───────────
  useEffect(() => {
    if (!id) return

    const channel = supabase
      .channel(`campaign-detail-${id}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'campaign_recipients',
          filter: `campaign_id=eq.${id}`,
        },
        (payload) => {
          // Atualiza destinatário em tempo real — incluindo falhas que chegam
          // durante transição enviando→pausada (o canal não pode ser destruído
          // antes de registrar esses updates)
          qc.setQueryData<RecipientWithLead[]>(['campaign-recipients', id], (old) => {
            if (!old) return old
            return old.map(r =>
              r.id === payload.new.id ? { ...r, ...(payload.new as RecipientWithLead) } : r
            )
          })
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'campaigns',
          filter: `id=eq.${id}`,
        },
        (payload) => {
          qc.setQueryData<DbCampaign>(['campaign', id], (old) => {
            if (!old) return old
            return { ...old, ...(payload.new as DbCampaign) }
          })
          const newStatus = payload.new.status as string
          if (['concluida', 'pausada', 'erro'].includes(newStatus)) {
            qc.invalidateQueries({ queryKey: ['campaign', id] })
            qc.invalidateQueries({ queryKey: ['campaigns'] })
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'campaign_steps',
          filter: `campaign_id=eq.${id}`,
        },
        (payload) => {
          qc.setQueryData<DbCampaignStep[]>(['campaign-steps', id], (old) => {
            if (!old) return old
            return old.map(s =>
              s.id === payload.new.id ? { ...s, ...(payload.new as DbCampaignStep) } : s
            )
          })
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'campaign_recipients',
          filter: `campaign_id=eq.${id}`,
        },
        () => {
          // Novos recipients inseridos pelo advance-sequence — recarrega lista
          qc.invalidateQueries({ queryKey: ['campaign-recipients', id] })
        }
      )
      .on(
        // Achado 2026-09-04 (auditoria multi-chip): status por chip
        // (Ativa/Limite diário/Pausada/Erro) dependia só de polling de 15s
        // (e nenhum enquanto a campanha não está 'enviando') -- agora
        // qualquer mudança em um chip aparece imediatamente na tela.
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'campaign_instance_configs',
          filter: `campaign_id=eq.${id}`,
        },
        () => {
          qc.invalidateQueries({ queryKey: ['campaign-instance-configs', id] })
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'campaign_events',
          filter: `campaign_id=eq.${id}`,
        },
        (payload) => {
          qc.setQueryData<DbCampaignEvent[]>(['campaign-events', id], (old) =>
            old ? [payload.new as DbCampaignEvent, ...old] : old
          )
        }
      )
      .subscribe()

    return () => { supabase.removeChannel(channel) }
  }, [id, qc])  // sem campaign?.status — o canal fica ativo enquanto a página estiver aberta

  const dispatchMutation = useMutation({
    onMutate: () => {
      // Atualização otimista imediata: esconde o botão "Disparar" antes mesmo do fetch
      // para fechar a janela de duplo-clique (isPending volta a false quase imediatamente
      // pois o fetch é fire-and-forget).
      qc.setQueryData<DbCampaign>(['campaign', id], old => old ? { ...old, status: 'enviando' } : old)
    },
    mutationFn: async () => {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) throw new Error('Não autenticado')

      // Validação antes de disparar: campos obrigatórios por canal (sequências usam steps, não a campanha)
      if (campaign!.campaign_type !== 'sequence') {
        if (campaign!.channel === 'whatsapp' && !campaign!.whatsapp_instance_id) {
          throw new Error('Nenhuma instância do WhatsApp selecionada. Edite a campanha e selecione uma instância.')
        }
        if (campaign!.channel === 'email' && !campaign!.email_config_id) {
          throw new Error('Nenhuma configuração de email selecionada. Edite a campanha e configure o remetente.')
        }
      }

      const fn = campaign!.channel === 'email' ? 'send-email' : 'send-whatsapp'
      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL

      // Não aguarda o lote completo (levaria minutos) — mas trata a resposta
      // quando chegar, para não mostrar "sucesso" numa falha imediata (ex.:
      // 500/503 por secret de envio ausente/outage), que antes era silenciada.
      fetch(`${supabaseUrl}/functions/v1/${fn}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ campaign_id: id }),
      }).then(async res => {
        if (!res.ok) {
          console.error(`[CampaignDetail] disparo falhou (${res.status})`)
          const body = await res.json().catch(() => null) as { error?: string; limit?: number } | null
          const msg = body?.error === 'whatsapp_campaign_quota_exceeded'
            ? `Você atingiu o limite de ${body.limit} campanhas de WhatsApp deste ciclo. Faça upgrade de plano em Configurações → Cobrança para disparar mais.`
            : `Falha ao disparar a campanha (erro ${res.status}). Verifique a conexão de envio.`
          toast.error(msg)
          qc.invalidateQueries({ queryKey: ['campaign', id] })
        } else {
          // Visibilidade do cooldown anti-ban: `deduped` reflete só o que
          // ESTE disparo processou agora — campanhas grandes rodam em
          // lotes, então este número pode não ser o total final. O card de
          // "pulados por cooldown" na tela da campanha reflete o estado
          // atual do banco (via Realtime) — mais completo que este toast,
          // mas não é uma fonte 100% exaustiva: a tabela de destinatários
          // que o alimenta é limitada a 3000 linhas (ver comentário da
          // query `recipients` abaixo), então campanhas maiores que isso
          // podem subcontar aqui também.
          const body = await res.json().catch(() => null) as { deduped?: number } | null
          if (body?.deduped && body.deduped > 0) {
            toast.warning(
              `Campanha disparada — mas ${body.deduped} lead${body.deduped > 1 ? 's' : ''} já ${body.deduped > 1 ? 'tinham' : 'tinha'} sido contatado${body.deduped > 1 ? 's' : ''} hoje e ${body.deduped > 1 ? 'foram pulados' : 'foi pulado'}. Veja detalhes na campanha.`,
              { duration: 6000 },
            )
          }
          qc.invalidateQueries({ queryKey: ['campaign-recipients', id] })
        }
      }).catch(() => {
        toast.error('Não foi possível iniciar o disparo — verifique sua conexão.')
        qc.invalidateQueries({ queryKey: ['campaign', id] })
      })
    },
    onSuccess: () => {
      toast.success('Campanha disparada!')
      // NÃO chama invalidateCampaigns(qc) aqui — bug real encontrado em
      // produção (2026-07-27): o fetch que dispara o envio de verdade não é
      // aguardado (fire-and-forget, de propósito — o lote leva minutos), então
      // quando este onSuccess roda a Edge Function ainda nem autenticou,
      // muito menos gravou status='enviando' no banco. invalidateCampaigns
      // inclui a query ['campaign', id] — invalidá-la aqui refaz a leitura
      // ANTES da gravação real chegar (ler o banco de novo é sempre mais
      // rápido que a Edge Function processar), trazendo o 'rascunho' antigo
      // de volta e fazendo o botão "Disparar" reaparecer — o usuário clica de
      // novo, mesma corrida se repete, até uma leitura por acaso vir depois
      // da gravação real. A atualização otimista de onMutate já cobre a UI
      // imediata; a inscrição realtime em ['campaign', id] (mais acima nesta
      // tela) sincroniza o status verdadeiro assim que o UPDATE real chegar,
      // sem essa corrida. Só invalida as queries de LISTA (não a de detalhe).
      qc.invalidateQueries({ queryKey: ['campaigns'] })
      qc.invalidateQueries({ queryKey: ['campaigns-stats'] })
      qc.invalidateQueries({ queryKey: ['campaigns-recent'] })
      qc.invalidateQueries({ queryKey: ['campaigns-alltime-stats'] })
      qc.invalidateQueries({ queryKey: ['campaigns-calendar'] })
    },
    onError: (err: Error) => {
      // Reverter atualização otimista em caso de erro de validação
      qc.invalidateQueries({ queryKey: ['campaign', id] })
      toast.error(err.message)
    },
  })

  const { confirm, dialog: confirmDialog } = useAlertDialog()

  // ─── Pausar ────────────────────────────────────────────────────────────
  // RPC pause_campaign valida org_id via my_org_id() e só aceita 'enviando'/'agendada'.
  // A Edge Function send-* respeita 'pausada' cooperativamente — batches em
  // andamento podem terminar mas a próxima recursão é bloqueada.
  const pauseMutation = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc('pause_campaign', { p_id: id! })
      if (error) throw new Error(error.message)
      return data as string
    },
    onSuccess: () => {
      toast.success('Campanha pausada — os envios em andamento terminam, novos lotes ficam parados')
      invalidateCampaigns(qc)
    },
    onError: (err: Error) => toast.error(err.message),
  })

  // ─── Retomar ───────────────────────────────────────────────────────────
  // Muda status pra 'enviando' (RPC) e RE-DISPARA a Edge Function pra
  // processar os recipients que ainda estão 'pendente'.
  const resumeMutation = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('resume_campaign', { p_id: id! })
      if (error) throw new Error(error.message)
      // RPC alterou status para 'enviando' no banco e resetou os steps
      // 'running' de volta pra 'pending' -- pra sequência, sem passar
      // step_id o disparo só marca a campanha como 'enviando' e devolve,
      // esperando o cron advance-sequence-steps (30 min) pegar o step.
      // Busca o step pendente de menor ordem pra retomar imediatamente,
      // igual ao que a retomada automática (auto-resume-campaigns) já faz.
      let stepId: string | undefined
      if (campaign?.campaign_type === 'sequence') {
        const { data: nextStep } = await supabase
          .from('campaign_steps')
          .select('id')
          .eq('campaign_id', id!)
          .eq('status', 'pending')
          .order('step_order', { ascending: true })
          .limit(1)
          .maybeSingle()
        stepId = nextStep?.id
      }
      const { data: { session } } = await supabase.auth.getSession()
      if (session) {
        const fn = campaign!.channel === 'email' ? 'send-email' : 'send-whatsapp'
        const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
        fetch(`${supabaseUrl}/functions/v1/${fn}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${session.access_token}`,
          },
          body: JSON.stringify(stepId ? { campaign_id: id, step_id: stepId } : { campaign_id: id }),
        }).then(res => {
          if (!res.ok) {
            console.error(`[CampaignDetail] retomada falhou (${res.status})`)
            toast.error(`Falha ao retomar o envio (erro ${res.status}). Verifique a conexão de envio.`)
            qc.invalidateQueries({ queryKey: ['campaign', id] })
          }
        }).catch(() => {
          toast.error('Não foi possível retomar o envio — verifique sua conexão.')
          qc.invalidateQueries({ queryKey: ['campaign', id] })
        })
      }
    },
    onSuccess: () => {
      toast.success('Campanha retomada — continuando de onde parou')
      // Atualização otimista: a RPC já mudou o status — reflete na UI imediatamente
      qc.setQueryData<DbCampaign>(['campaign', id], old => old ? { ...old, status: 'enviando', pause_reason: null } : old)
      invalidateCampaigns(qc)
    },
    onError: (err: Error) => toast.error(err.message),
  })

  // ─── Reiniciar ─────────────────────────────────────────────────────────
  // RPC restart_campaign reseta TODOS os recipients pra 'pendente', zera
  // contadores e timestamps. Status volta pra 'rascunho' — usuário aperta
  // "Disparar" depois pra iniciar de novo.
  const restartMutation = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc('restart_campaign', { p_id: id! })
      if (error) throw new Error(error.message)
      return data as number
    },
    onSuccess: (resetCount) => {
      toast.success(`Campanha reiniciada — ${resetCount} destinatário${resetCount !== 1 ? 's' : ''} resetado${resetCount !== 1 ? 's' : ''}. Aperte "Disparar" pra começar.`)
      invalidateCampaigns(qc)
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const retryFailedMutation = useMutation({
    mutationFn: async () => {
      // Fase 26.8: a verificação de "há algo pra retentar" tinha que ser feita
      // no array local (capado em 3000, ver allRecipientsLoaded) — em
      // campanhas grandes isso bloqueava o reenvio com "Nenhum destinatário
      // com falha retentável" mesmo havendo falhas retentáveis reais fora da
      // janela carregada. Agora o UPDATE server-side é a única fonte de
      // verdade: processa TODOS os falhou retentáveis (não só os 3000
      // visíveis) e usamos .select('id') pra saber quantas linhas ele
      // realmente afetou.
      // error_kind IS NULL = erro desconhecido/temporário → retentável.
      // Não zera error_kind (perderia o diagnóstico do que falhou antes) nem
      // deixa retry_count/retry_after antigos — o retry manual é uma chance
      // nova, não deve herdar contagem/backoff de tentativas automáticas passadas.
      const excludedList = Array.from(NOT_SAFE_FOR_BULK_RETRY_KINDS).join(',')
      // Achado 2026-09-04 (auditoria multi-chip): sem zerar whatsapp_instance_id,
      // um recipient que falhou apontando pra um chip já removido da distribuição
      // ficava órfão pra sempre -- nenhum chip nunca mais o reivindica. Em
      // campanhas single-instância esta coluna já é sempre null, então o reset
      // é inofensivo; em multi-instância força assign_recipients_to_instances a
      // redistribuir entre os chips atualmente configurados.
      const { data: updated, error } = await supabase
        .from('campaign_recipients')
        .update({ status: 'pendente', error_msg: null, retry_count: 0, retry_after: null, whatsapp_instance_id: null })
        .eq('campaign_id', id!)
        .eq('status', 'falhou')
        .or(`error_kind.is.null,error_kind.not.in.(${excludedList})`)
        .select('id')
      if (error) throw new Error(error.message)
      if (!updated || updated.length === 0) throw new Error('Nenhum destinatário com falha retentável')

      // Só volta para rascunho se a campanha não está enviando ativamente.
      // Se estiver 'enviando', a edge function já está rodando e vai pegar os
      // recipients recém-resetados para pendente na próxima iteração.
      if (campaign?.status !== 'enviando') {
        await supabase.from('campaigns').update({ status: 'rascunho' }).eq('id', id!)
      }

      // Fire-and-forget: inicia envio sem aguardar o lote completo
      const { data: { session } } = await supabase.auth.getSession()
      if (session) {
        const fn = campaign!.channel === 'email' ? 'send-email' : 'send-whatsapp'
        const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
        fetch(`${supabaseUrl}/functions/v1/${fn}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ campaign_id: id }),
        }).then(res => {
          if (!res.ok) {
            console.error(`[CampaignDetail] reenvio falhou (${res.status})`)
            toast.error(`Falha ao reenviar (erro ${res.status}). Verifique a conexão de envio.`)
            qc.invalidateQueries({ queryKey: ['campaign', id] })
          }
        }).catch(() => {
          toast.error('Não foi possível iniciar o reenvio — verifique sua conexão.')
          qc.invalidateQueries({ queryKey: ['campaign', id] })
        })
      }
    },
    onSuccess: () => {
      toast.success('Reenvio das falhas iniciado!')
      qc.setQueryData<DbCampaign>(['campaign', id], old => old ? { ...old, status: 'enviando' } : old)
      invalidateCampaigns(qc)
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const tagForReviewMutation = useMutation({
    mutationFn: async (leadIds: string[]) => {
      const { data, error } = await supabase.rpc('bulk_add_tags', {
        p_lead_ids: leadIds,
        p_tags: ['Revisar contato'],
      })
      if (error) throw error
      return data as number
    },
    onSuccess: (count) => {
      toast.success(`${count} lead${count !== 1 ? 's' : ''} marcado${count !== 1 ? 's' : ''} para revisão`)
    },
    onError: (err: Error) => {
      toast.error(err.message || 'Não foi possível marcar os leads para revisão')
    },
  })

  const isEmail = campaign?.channel === 'email'
  const isSequence = campaign?.campaign_type === 'sequence'
  const deliveryRate = campaign && campaign.sent_count + campaign.failed_count > 0
    ? Math.round((campaign.sent_count / (campaign.sent_count + campaign.failed_count)) * 100)
    : null

  // Métricas de engajamento (apenas email — requer tracking pixel ativo)
  // allRecipientsLoaded: se chegou no limite de 3000, pode haver recipients 'abriu'
  // não carregados — as taxas seriam subestimadas.
  const allRecipientsLoaded = (recipients?.length ?? 0) < 3000
  const openedCount  = isEmail ? (recipients?.filter(r => r.status === 'abriu' || r.status === 'clicou').length ?? 0) : 0
  const clickedCount = isEmail ? (recipients?.filter(r => r.status === 'clicou').length ?? 0) : 0
  const openRate  = isEmail && campaign.sent_count > 0 && allRecipientsLoaded ? Math.round((openedCount  / campaign.sent_count) * 100) : null
  const clickRate = isEmail && campaign.sent_count > 0 && allRecipientsLoaded ? Math.round((clickedCount / campaign.sent_count) * 100) : null

  const handleExportCsv = () => {
    try {
      downloadRecipientsCsv(recipients ?? [], campaign?.channel ?? 'whatsapp', id ?? '')

      // Fase 7.5 — rastro de quem exportou dado pessoal em massa (LGPD).
      supabase.rpc('log_export_event' as never, { p_event_type: 'campaign_recipients_exported', p_count: (recipients ?? []).length, p_metadata: { campaign_id: id } } as never)
        .then(({ error }) => { if (error) console.warn('[export] log_export_event falhou:', error.message) })

      if (!allRecipientsLoaded) {
        toast.warning('CSV exportado, mas esta campanha tem mais destinatários do que o limite de exibição — o arquivo pode estar incompleto.')
      } else {
        toast.success('CSV exportado com sucesso.')
      }
    } catch (err) {
      toast.error('Erro ao exportar CSV: ' + (err instanceof Error ? err.message : String(err)))
    }
  }

  const isMultiInstance = (instanceConfigs?.length ?? 0) > 0

  // ── A/B variant stats ─────────────────────────────────────────────────────
  const hasVariants = (campaign?.body_variants?.length ?? 0) > 1
  const abWinner = campaign?.ab_winner_variant as number | null | undefined
  const variantStats = hasVariants ? (() => {
    const stats: Record<number, { sent: number; opened: number; clicked: number }> = {}
    for (const r of recipients ?? []) {
      if (r.variant_index == null) continue
      const vi = r.variant_index
      if (!stats[vi]) stats[vi] = { sent: 0, opened: 0, clicked: 0 }
      if (r.status === 'enviado' || r.status === 'abriu' || r.status === 'clicou') stats[vi].sent++
      if (r.status === 'abriu' || r.status === 'clicou') stats[vi].opened++
      if (r.status === 'clicou') stats[vi].clicked++
    }
    return stats
  })() : null

  // ── Progresso e ETA ───────────────────────────────────────────────────────
  const processed = (campaign?.sent_count ?? 0) + (campaign?.failed_count ?? 0)
  const total = campaign?.total_recipients ?? 0
  const pending = Math.max(0, total - processed)
  const progressPct = total > 0 ? Math.round((processed / total) * 100) : 0
  // Segundos por mensagem baseado na velocidade configurada (v2: 4-30 min).
  // muito_lento faltava aqui — caía no fallback `?? 600` (10 min), mostrando um
  // ETA ~3x mais otimista do que o real (30 min/msg) pra quem usa "Máx. Seguro".
  const ETA_PER_MSG: Record<string, number> = {
    muito_lento: 30 * 60,  // 30 min
    lento:       20 * 60,  // 20 min
    medio:       10 * 60,  // 10 min
    rapido:       4 * 60,  //  4 min
  }
  const etaSecondsPerMsg = campaign?.channel === 'email' ? 0.2 : (ETA_PER_MSG[campaign?.send_speed ?? 'medio'] ?? 600)
  const etaSeconds = Math.round(pending * etaSecondsPerMsg)

  // Contagem regressiva visual: sem isso, o "~10min restantes" fica travado
  // no mesmo número até a próxima atualização real (Realtime ou poll de
  // 30s), mesmo com o usuário olhando a tela o tempo todo. Este timer local
  // desce 1s por segundo pra dar sensação de tempo real; sempre que um dado
  // real chega (etaSeconds muda porque `pending` ou a velocidade mudou), o
  // primeiro efeito resincroniza o contador com o valor verdadeiro.
  const [liveEtaSeconds, setLiveEtaSeconds] = useState(etaSeconds)
  useEffect(() => {
    setLiveEtaSeconds(etaSeconds)
  }, [etaSeconds])
  useEffect(() => {
    if (campaign?.status !== 'enviando') return
    const interval = setInterval(() => {
      setLiveEtaSeconds(s => Math.max(0, s - 1))
    }, 1000)
    return () => clearInterval(interval)
  }, [campaign?.status])

  const etaHours = Math.floor(liveEtaSeconds / 3600)
  const etaMin = Math.floor((liveEtaSeconds % 3600) / 60)
  const etaText = etaHours > 0
    ? `~${etaHours}h${etaMin > 0 ? ` ${etaMin}min` : ''}`
    : etaMin > 0
      ? `~${etaMin}min`
      : `<1 min`

  // Para sequências, recipients raiz (step_id=null) são registros de controle,
  // não representam envios reais. A tabela exibe apenas recipients de step.
  const tableRecipients = isSequence
    ? (recipients ?? []).filter(r => r.step_id !== null)
    : (recipients ?? [])

  const filteredRecipients = tableRecipients.filter(r => {
    // 'processando' é estado interno temporário — exibe na aba 'pendente'.
    // Fase 26.11: 'abriu'/'clicou' são progressões de 'enviado' (tracking de
    // e-mail) — sem essa normalização a aba "Enviados" escondia todo lead
    // que abriu ou clicou, e a soma das abas nunca fechava com o card.
    const displayStatus = r.status === 'processando'
      ? 'pendente'
      : (r.status === 'abriu' || r.status === 'clicou')
        ? 'enviado'
        : r.status
    if (filter !== 'todos' && displayStatus !== filter) return false
    if (filter === 'falhou' && errorKindFilter !== 'todos' && (r.error_kind ?? 'unknown') !== errorKindFilter) return false
    if (search) {
      const q = search.toLowerCase()
      return (
        r.leads?.name?.toLowerCase().includes(q) ||
        r.leads?.email?.toLowerCase().includes(q) ||
        r.leads?.phone?.toLowerCase().includes(q) ||
        r.group_name?.toLowerCase().includes(q) ||
        false
      )
    }
    return true
  })

  const failedRecipients = recipients?.filter(r => r.status === 'falhou') ?? []
  const failedCount = failedRecipients.length
  const retryableFailedCount = failedRecipients.filter(r => r.error_kind == null || !NOT_SAFE_FOR_BULK_RETRY_KINDS.has(r.error_kind)).length
  const permanentFailedCount = failedCount - retryableFailedCount
  // Fase 26.8: acima de 3000 destinatários, failedRecipients vem do array
  // capado (allRecipientsLoaded=false) e pode não conter todas as falhas
  // reais — usamos campaign.failed_count (contador autoritativo do servidor)
  // pra nunca escondermos o botão de reenvio quando há falhas fora da janela
  // carregada. O número exato só é confiável quando tudo foi carregado.
  const showRetryButton = allRecipientsLoaded ? retryableFailedCount > 0 : (campaign?.failed_count ?? 0) > 0

  // Agrupa falhas por error_kind pra o banner mostrar contagens claras
  const failedByKind = failedRecipients.reduce<Record<string, number>>((acc, r) => {
    const k = (r.error_kind ?? 'unknown') as string
    acc[k] = (acc[k] ?? 0) + 1
    return acc
  }, {})
  const failedKindsSorted = Object.entries(failedByKind).sort((a, b) => b[1] - a[1])

  // ── Gráficos de observabilidade ───────────────────────────────────────────
  const { data: batchEvents } = useQuery<DbCampaignEvent[]>({
    queryKey: ['campaign-batch-events', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaign_events')
        .select('*')
        .eq('campaign_id', id!)
        .eq('event_type', 'batch_sent')
        .order('created_at', { ascending: true })
        .limit(100)
      if (error) throw error
      return (data ?? []) as DbCampaignEvent[]
    },
    enabled: !!id,
    refetchInterval: campaign?.status === 'enviando' ? 15_000 : false,
  })

  const { data: errorBreakdown } = useQuery<{ error_kind: string; count: number }[]>({
    queryKey: ['campaign-error-breakdown', id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('campaign_error_breakdown', { p_campaign_id: id! })
      if (error) throw error
      return (data ?? []) as { error_kind: string; count: number }[]
    },
    enabled: !!id && failedCount > 0,
  })

  // Fase 2, Bloco 5 (Task 3): custo real do canal oficial nesta campanha.
  // whatsapp_official_usage_log.campaign_id existe desde a migration 525 --
  // o comentário antigo desta query ("a tabela não tem campaign_id") ficou
  // desatualizado assim que essa coluna passou a existir. Tenta o vínculo
  // EXATO primeiro (com breakdown por categoria/billable); só cai na
  // aproximação por instância+período (comportamento antigo, preservado
  // abaixo como fallback) pra campanhas cujo usage_log é anterior a essa
  // migration, onde campaign_id nunca foi populado (não há como retroagir
  // dado histórico).
  //
  // Detecção de instância(s) usada(s) no fallback: cobre campanha simples
  // (whatsapp_instance_id), split multi-instância (instanceConfigs, já
  // carregado acima) e sequência (cada recipient carrega o
  // whatsapp_instance_id real usado pra ele, inclusive quando o step tem
  // split próprio) — união das três fontes, mesma lógica de antes.
  const { data: metaOfficialCost } = useQuery<{
    totalUsd: number
    breakdown: { category: string; count: number; costUsd: number; billableCostUsd: number }[]
    isApproximate: boolean
    hasAnyData: boolean
  } | null>({
    queryKey: [
      'campaign-meta-official-cost-v2',
      id,
      campaign?.whatsapp_instance_id,
      campaign?.started_at,
      campaign?.completed_at,
      campaign?.status,
      (instanceConfigs ?? []).map(c => c.instance_id).join(','),
      recipients?.length,
    ],
    queryFn: async () => {
      if (!campaign) return null

      // Tentativa 1: vínculo exato por campaign_id.
      const { data: exactRows, error: exactErr } = await supabase
        .from('whatsapp_official_usage_log')
        .select('category, billable, cost_usd')
        .eq('campaign_id', id!)
      if (exactErr) throw exactErr

      const buildResult = (rows: { category: string; billable: boolean; cost_usd: number }[], isApproximate: boolean) => {
        const byCategory = new Map<string, { count: number; costUsd: number; billableCostUsd: number }>()
        let totalUsd = 0
        for (const row of rows) {
          const cost = Number(row.cost_usd ?? 0)
          totalUsd += cost
          const entry = byCategory.get(row.category) ?? { count: 0, costUsd: 0, billableCostUsd: 0 }
          entry.count += 1
          entry.costUsd += cost
          if (row.billable) entry.billableCostUsd += cost
          byCategory.set(row.category, entry)
        }
        const breakdown = Array.from(byCategory.entries()).map(([category, v]) => ({ category, ...v }))
        // hasAnyData distingue "vínculo aproximado usado E encontrou linha
        // real" de "vínculo aproximado tentado mas zero linha em lugar
        // nenhum" -- correção pedida pelo coordenador (2026-09-22): antes,
        // isApproximate=true sozinho fazia o rótulo/rodapé de aproximação
        // aparecer mesmo pra campanhas SEM NENHUM dado (ex.: "Teste - 09",
        // pós-migration 525, só ainda sem evento de custo) -- texto
        // factualmente falso ("campanha anterior ao rastreamento exato").
        // A UI só deve mostrar o aviso de aproximação quando isApproximate
        // E hasAnyData forem true juntos; caso contrário mostra o estado
        // neutro "nenhum evento registrado ainda".
        return { totalUsd, breakdown, isApproximate, hasAnyData: rows.length > 0 }
      }

      if (exactRows && exactRows.length > 0) {
        return buildResult(exactRows, false)
      }

      // Fallback: aproximação antiga por instância+período (campanhas
      // anteriores à migration 525, sem campaign_id no usage_log histórico).
      // Sem started_at a campanha nunca começou a enviar de verdade — não
      // há período de envio pra somar custo, então nem vale consultar.
      if (!campaign.started_at) return null
      const candidateIds = new Set<string>()
      if (campaign.whatsapp_instance_id) candidateIds.add(campaign.whatsapp_instance_id)
      for (const cfg of instanceConfigs ?? []) candidateIds.add(cfg.instance_id)
      for (const r of recipients ?? []) if (r.whatsapp_instance_id) candidateIds.add(r.whatsapp_instance_id)
      if (candidateIds.size === 0) return null

      const { data: metaInstances, error: instErr } = await supabase
        .from('whatsapp_instances')
        .select('id')
        .eq('provider', 'meta_official')
        .in('id', Array.from(candidateIds))
      if (instErr) throw instErr
      const metaInstanceIds = (metaInstances ?? []).map(i => i.id)
      if (metaInstanceIds.length === 0) return null

      // Janela de envio: do início ao fim (ou "agora", se ainda enviando).
      const periodEnd = campaign.completed_at ?? new Date().toISOString()
      const { data: approxRows, error: approxErr } = await supabase
        .from('whatsapp_official_usage_log')
        .select('category, billable, cost_usd')
        .in('instance_id', metaInstanceIds)
        .gte('created_at', campaign.started_at)
        .lte('created_at', periodEnd)
      if (approxErr) throw approxErr
      // Instância Meta está envolvida (metaInstanceIds.length > 0 já
      // confirmado acima) mas ainda não há linha de uso registrada -- isso é
      // "custo zerado até agora", não "esta campanha não usa Meta". Correção
      // pedida pelo coordenador (2026-09-22): a versão anterior confundia os
      // dois casos e retornava null aqui, escondendo o painel inteiro pra
      // TODA campanha Meta enquanto whatsapp_official_usage_log estiver
      // vazio (situação real de produção hoje) -- pior que o comportamento
      // antigo, que mostrava "R$0,00" nesse caso. buildResult([], true) com
      // breakdown vazio mantém o painel visível com Realizado = R$0,00.
      return buildResult(approxRows ?? [], true)
    },
    enabled: !isEmail && !!campaign,
  })

  // Fase 2, Bloco 5 (Task 3): custo "previsto" a partir do template vinculado
  // (linkedTemplate, Task 2) e da tabela de preços por categoria -- mesmo
  // padrão de WhatsAppTemplates.tsx:79-87/CampaignCreateModal.tsx:668-677.
  // Só existe quando há template vinculado (campanha simples); sequência com
  // template por-step fica de fora, mesma limitação de escopo já aceita.
  const { data: conversationPrices } = useQuery<DbWhatsAppConversationPrice[]>({
    queryKey: ['whatsapp-conversation-prices'],
    queryFn: async () => {
      const { data, error } = await supabase.from('whatsapp_conversation_prices').select('*').eq('country', 'BR')
      if (error) throw error
      return data ?? []
    },
    enabled: !isEmail && !!campaign,
  })

  const predictedCostUsd = useMemo(() => {
    if (!linkedTemplate || !conversationPrices) return null
    const priceUsd = resolvePrice(linkedTemplate.category, conversationPrices)
    if (priceUsd === null) return null
    return (campaign?.total_recipients ?? 0) * priceUsd
  }, [linkedTemplate, conversationPrices, campaign?.total_recipients])

  // Bloco 9 (Fase 3, Task 3): preview real (módulo do Bloco 3, mesmo padrão
  // de CampaignCreateModal.tsx:2321-2352) no lugar do texto cru anterior.
  // previewLead usa o primeiro destinatário REAL já carregado (não um lead
  // de exemplo fixo como o wizard usa) -- mostra o que efetivamente foi
  // enviado a alguém de verdade nesta campanha específica; cai pra `null`
  // se ainda não há nenhum destinatário carregado (variáveis ficam literais
  // no texto, mesmo fallback que interpolateVars já usa pra grupo).
  const previewLead = recipients?.[0]?.leads ?? null

  // Achado real (2026-09-30): fromTemplate() cai no exampleHandle cru da
  // Meta quando nenhum override de URL é passado -- pra um template
  // aprovado, esse handle é um token opaco da Resumable Upload API, nunca
  // uma URL de imagem carregável, então o preview sempre mostrava ícone
  // quebrado nesta tela (só o editor tinha preview funcionando, com a
  // signed URL gerada na hora do upload). useTemplateMediaPreviewUrls
  // resolve os PATHS persistidos em media_assets de volta em signed URLs.
  const { headerUrl: templateHeaderUrl, cardsUrls: templateCardsUrls } = useTemplateMediaPreviewUrls(linkedTemplate?.media_assets)

  const templatePreviewMessage = useMemo(() => {
    if (!linkedTemplate) return null
    const parsed = parseTemplateComponents(linkedTemplate.components as unknown[])
    // Divergência do plano: fromTemplate() recebe um bodyOverride (string) já
    // resolvido, não bindings+lead crus -- resolveTemplatePreviewText() é o
    // mesmo utilitário que o wizard usa pro preview do próprio template
    // (valores de EXEMPLO aprovados pela Meta, não os bindings reais salvos
    // em campaign.template_bindings). Resolver os bindings reais por-lead
    // exigiria reimplementar a substituição de {{n}} aqui; usar o mesmo
    // caminho já testado do wizard é a opção de menor risco pra uma tela
    // de leitura.
    const bodyText = resolveTemplatePreviewText(
      extractTemplateBodyText(linkedTemplate.components),
      linkedTemplate.variable_map ?? [],
      extractTemplateExampleValues(linkedTemplate.components),
    )
    return fromTemplate(parsed, bodyText, templateHeaderUrl, templateCardsUrls)
  }, [linkedTemplate, templateHeaderUrl, templateCardsUrls])

  const freePreviewMessage = useMemo(() => {
    if (!campaign?.body_text && !campaign?.media_url) return null
    const resolvedBody = campaign?.body_text ? interpolateVars(campaign.body_text, previewLead, false, new Date()) : ''
    return fromPlainText(
      resolvedBody,
      campaign?.media_url && campaign?.media_type
        ? { url: campaign.media_url, type: campaign.media_type as 'image' | 'video' | 'document' | 'audio' }
        : undefined,
    )
  }, [campaign?.body_text, campaign?.media_url, campaign?.media_type, previewLead])

  // Bloco 9 (Fase 3, Task 4): breakdown "via template (pago) x via livre
  // (grátis)" -- message_variant já vem no select `*` de campaign_recipients
  // (Bloco 6a), nenhuma query nova necessária.
  const templateVariantCount = (recipients ?? []).filter(r => r.message_variant === 'template').length
  const freeVariantCount = (recipients ?? []).filter(r => r.message_variant === 'free').length
  const hasVariantData = templateVariantCount + freeVariantCount > 0

  // Custo por destinatário/resposta -- só faz sentido junto do custo real
  // (metaOfficialCost), exato ou aproximado. costPerRecipient usa
  // campaign.total_recipients (contagem real do banco, não afetada pelo
  // teto de 3000 do array local) como preferência, então não precisa do
  // guard allRecipientsLoaded. responseCount, por outro lado, é sempre
  // contado sobre o array `recipients` local (não existe total_replied no
  // banco) -- pra campanhas com 3000+ destinatários (allRecipientsLoaded
  // falso) isso subconta respostas e infla "custo por resposta"
  // silenciosamente. Mesmo guard que openRate/clickRate já usam
  // (linhas ~727-728) -- correção pedida pelo coordenador (2026-09-22).
  const responseCount = useMemo(() => (recipients ?? []).filter(r => r.replied_at !== null).length, [recipients])
  const recipientCount = campaign?.total_recipients ?? recipients?.length ?? 0
  const costPerRecipient = metaOfficialCost && recipientCount > 0 ? metaOfficialCost.totalUsd / recipientCount : null
  const costPerResponse = metaOfficialCost && allRecipientsLoaded && responseCount > 0 ? metaOfficialCost.totalUsd / responseCount : null

  // Fase 8 da feature de interativas — pré-requisito de lançamento: sem isto
  // não há como saber quem clicou, nem distinguir degradação (não é falha,
  // por isso separado de campaign_error_breakdown acima) de falha real.
  const { data: interactiveSummary } = useQuery<{ sent_count: number; degraded_count: number; clicked_count: number } | null>({
    queryKey: ['campaign-interactive-summary', id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('campaign_interactive_summary', { p_campaign_id: id! })
      if (error) throw error
      return (data?.[0] ?? null) as { sent_count: number; degraded_count: number; clicked_count: number } | null
    },
    enabled: !!id && !isEmail,
  })

  const { data: buttonBreakdown } = useQuery<{ button_label: string; declared_intent: string | null; count: number }[]>({
    queryKey: ['campaign-button-breakdown', id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('campaign_button_breakdown', { p_campaign_id: id! })
      if (error) throw error
      return (data ?? []) as { button_label: string; declared_intent: string | null; count: number }[]
    },
    enabled: !!id && !isEmail && (interactiveSummary?.clicked_count ?? 0) > 0,
  })

  const hasInteractiveData = !isEmail && (interactiveSummary?.sent_count ?? 0) > 0
  const clickThroughRate = hasInteractiveData && interactiveSummary!.sent_count > 0
    ? Math.round((interactiveSummary!.clicked_count / interactiveSummary!.sent_count) * 100)
    : null

  const batchChartData = (batchEvents ?? []).map(evt => ({
    time: new Date(evt.created_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
    sent: (evt.metadata as { sent?: number }).sent ?? 0,
    failed: (evt.metadata as { failed?: number }).failed ?? 0,
  }))

  const emailFunnelData = isEmail ? [
    { stage: 'Enviado', count: campaign?.sent_count ?? 0 },
    { stage: 'Aberto', count: campaign?.open_count ?? 0 },
    { stage: 'Clicado', count: campaign?.click_count ?? 0 },
  ] : []

  const errorBreakdownChartData = (errorBreakdown ?? []).map(row => {
    const meta = getErrorMeta(row.error_kind as RecipientErrorKind)
    const toneColorMap: Record<string, string> = { red: '#ef4444', orange: '#f97316', amber: '#f59e0b', zinc: '#71717a' }
    return { label: meta.label, count: row.count, color: toneColorMap[meta.tone] ?? '#71717a' }
  })

  const replyCurveData = useMemo(
    () => (!isEmail ? buildReplyCurveData(recipients ?? [], campaign?.started_at ?? null) : []),
    [isEmail, recipients, campaign?.started_at]
  )
  const avgReplyTimeHours = useMemo(
    () => (!isEmail ? computeAvgReplyTimeHours(recipients ?? []) : null),
    [isEmail, recipients]
  )
  const tagPerformance = useMemo(
    () => buildTagPerformance(recipients ?? [], campaign?.channel ?? 'whatsapp'),
    [recipients, campaign?.channel]
  )

  // ── Funções de edição de distribuição multi-instância ────────────────────

  const openEditSplit = () => {
    if (!instanceConfigs) return
    setEditEntries(instanceConfigs.map(cfg => ({
      id: cfg.id,
      instance_id: cfg.instance_id,
      split_pct: cfg.split_pct,
    })))
    // Usa o on_limit_action do primeiro chip como valor atual do toggle
    const firstAction = instanceConfigs[0]?.on_limit_action as InstanceLimitAction | undefined
    setEditLimitAction(firstAction ?? 'wait')
    setEditingSplit(true)
  }

  const saveSplit = async () => {
    if (!id) return
    // Fase 26.10: a validação de soma=100 sozinha deixa passar um chip com
    // 0% (ex.: [100, 0]) — a soma bate, mas o chip nunca recebe tráfego.
    if (editEntries.some(e => e.split_pct <= 0)) {
      toast.error('Todo chip precisa de pelo menos 1% de distribuição')
      return
    }
    const total = editEntries.reduce((sum, e) => sum + e.split_pct, 0)
    if (total !== 100) {
      toast.error(`A soma dos splits deve ser 100% (atual: ${total}%)`)
      return
    }
    if (editEntries.length < 2) {
      toast.error('São necessários pelo menos 2 chips para distribuição multi-instância')
      return
    }
    const hasDup = new Set(editEntries.map(e => e.instance_id)).size < editEntries.length
    if (hasDup) {
      toast.error('Não é possível selecionar a mesma conexão duas vezes')
      return
    }

    setSavingSplit(true)
    try {
      // RPC atômica (SECURITY DEFINER): DELETE + INSERT + reset NULL + assign em uma transação.
      // assign_recipients_to_instances é REVOKED de authenticated — não pode ser chamada
      // diretamente; update_campaign_instance_split a chama internamente como dono da função.
      const { error: rpcErr } = await supabase.rpc('update_campaign_instance_split', {
        p_campaign_id: id,
        p_entries: editEntries.map((e, idx) => ({
          instance_id: e.instance_id,
          split_pct: e.split_pct,
          sort_order: idx,
        })),
        p_on_limit_action: editLimitAction,
        p_step_id: null,
      })
      if (rpcErr) throw new Error(rpcErr.message)

      await qc.invalidateQueries({ queryKey: ['campaign-instance-configs', id] })
      await qc.invalidateQueries({ queryKey: ['campaign-recipients', id] })
      setEditingSplit(false)
      toast.success('Distribuição atualizada — leads pendentes redistribuídos')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao salvar distribuição')
    } finally {
      setSavingSplit(false)
    }
  }

  if (loadingCampaign) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-8 h-8 border-2 border-brand-blue border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }

  if (campaignError) {
    return (
      <div className="text-center py-20">
        <p className="text-muted-foreground">Erro ao carregar campanha.</p>
        <p className="text-sm text-destructive mt-1">{campaignError instanceof Error ? campaignError.message : 'Erro desconhecido'}</p>
        <Link to="/campaigns">
          <Button variant="outline" className="mt-4">Voltar para campanhas</Button>
        </Link>
      </div>
    )
  }

  if (!campaign) {
    return (
      <div className="text-center py-20">
        <p className="text-muted-foreground">Campanha não encontrada.</p>
        <Link to="/campaigns">
          <Button variant="outline" className="mt-4">Voltar</Button>
        </Link>
      </div>
    )
  }

  const s = statusConfig[campaign.status]
  const isWaitingForWorkHours =
    campaign.status === 'enviando' &&
    !!campaign.next_batch_at &&
    new Date(campaign.next_batch_at).getTime() - Date.now() > 45 * 60 * 1000

  return (
    <div className="space-y-6">
      {/* Cabeçalho só-de-impressão — nunca aparece na tela */}
      <div className="hidden print:block mb-4">
        <h1 className="text-xl font-bold">Relatório da campanha: {campaign.name}</h1>
        <p className="text-sm text-muted-foreground">
          {org?.name ? `${org.name} · ` : ''}Gerado em {new Date().toLocaleString('pt-BR')}
        </p>
      </div>

      <div className="print:hidden flex justify-end">
        <button
          type="button"
          onClick={() => window.print()}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-input rounded-xl bg-background hover:bg-muted transition-colors"
        >
          <Printer size={14} />
          Imprimir relatório
        </button>
      </div>

      {/* Back + header */}
      <div className="flex items-start gap-3">
        <Link to="/campaigns" className="print:hidden">
          <Button variant="ghost" size="sm" className="h-8 px-2 mt-0.5">
            <ArrowLeft size={15} />
          </Button>
        </Link>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-2xl font-bold truncate min-w-0" title={campaign.name}>{campaign.name}</h2>
            <Badge variant={s.variant}>{s.label}</Badge>
            <Badge variant="outline">{isSequence ? 'Sequência' : isEmail ? 'Email' : 'WhatsApp'}</Badge>
            {waInstance?.provider === 'meta_official' && (
              <Badge variant="outline" className="border-indigo-300 text-indigo-700 dark:border-indigo-700 dark:text-indigo-400">
                API Meta
              </Badge>
            )}
          </div>
          {campaign.subject && (
            <p className="text-sm text-muted-foreground mt-1">Assunto: {campaign.subject}</p>
          )}
          {campaign.schedule_id && (
            <Link
              to={`/campaigns/recorrencias/${campaign.schedule_id}`}
              className="inline-flex items-center gap-1 text-xs text-violet-600 dark:text-violet-400 hover:underline mt-2"
            >
              🔁 Ocorrência #{campaign.occurrence_number} de uma recorrência ↗
            </Link>
          )}
        </div>

        <div className="flex flex-col gap-3 flex-shrink-0 print:hidden">
          {/* Aviso: campanha conflitante usando a mesma conexão */}
          {conflictingCampaigns && conflictingCampaigns.length > 0 && (
            <div className="flex items-start gap-2 rounded-lg border border-yellow-200 dark:border-yellow-800/50 bg-yellow-50 dark:bg-yellow-950/30 px-4 py-3 text-sm text-yellow-800 dark:text-yellow-200">
              <WarningCircle className="mt-0.5 shrink-0" size={16} weight="fill" />
              <span>
                <strong>Atenção:</strong>{' '}
                {conflictingCampaigns.length === 1
                  ? `A campanha "${conflictingCampaigns[0].name}" já está enviando pelo mesmo número.`
                  : `${conflictingCampaigns.length} campanhas estão enviando pelo mesmo número.`}
                {' '}Leads em ambas podem receber mensagens duplicadas no mesmo dia.
              </span>
            </div>
          )}

          <div className="flex gap-2 flex-wrap">
            {/* Fase 26.9: reenviar falhas zera o backoff que protegia o chip
                (retry_count/retry_after) — mesmo nível de risco que Pausar/
                Reiniciar, então merece o mesmo gate de admin/owner e
                confirmação. */}
            {showRetryButton && !isSequence && isAdmin && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => confirm({
                  title: 'Reenviar destinatários com falha?',
                  description: 'Os destinatários com falha retentável voltam para "pendente" e são reprocessados. O contador de tentativas e o backoff automático são zerados.',
                  confirmLabel: 'Reenviar falhas',
                  onConfirm: () => retryFailedMutation.mutate(),
                })}
                disabled={retryFailedMutation.isPending}
              >
                <ArrowClockwise size={14} className={retryFailedMutation.isPending ? 'animate-spin' : ''} />
                Reenviar falhas{allRecipientsLoaded ? ` (${retryableFailedCount})` : ''}
              </Button>
            )}
          {permanentFailedCount > 0 && retryableFailedCount === 0 && allRecipientsLoaded && (
            <span className="text-xs text-muted-foreground flex items-center gap-1 px-2">
              <XCircle size={13} className="text-destructive" />
              {permanentFailedCount} falha{permanentFailedCount !== 1 ? 's' : ''} permanente{permanentFailedCount !== 1 ? 's' : ''} (sem reenvio)
            </span>
          )}

          {/* Pausar: visível enquanto envia ou agendada — apenas admin/owner.
              Fase 26.9: pause_campaign (RPC) sempre aceitou 'agendada', mas a
              UI só mostrava este botão para 'enviando' — uma campanha
              agendada não tinha NENHUMA ação disponível na tela, incluindo
              impedi-la de disparar no horário marcado. */}
          {isAdmin && ['enviando', 'agendada'].includes(campaign.status) && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => pauseMutation.mutate()}
              disabled={pauseMutation.isPending}
            >
              <Pause size={14} weight="fill" />
              Pausar
            </Button>
          )}

          {/* Retomar: visível quando pausada — apenas admin/owner */}
          {isAdmin && campaign.status === 'pausada' && (
            <Button
              size="sm"
              onClick={() => resumeMutation.mutate()}
              disabled={resumeMutation.isPending}
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              <Play size={14} weight="fill" />
              Retomar
            </Button>
          )}

          {/* Reiniciar: visível em estados não-rodando — apenas admin/owner */}
          {isAdmin && ['concluida', 'pausada', 'erro'].includes(campaign.status) && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => confirm({
                title: `Reiniciar campanha "${campaign.name}"?`,
                description: `Todos os ${campaign.total_recipients} destinatário${campaign.total_recipients !== 1 ? 's' : ''} voltam para "pendente" (incluindo os que já receberam). Contadores zerados, histórico de envios perdido. A campanha vira "rascunho" — aperte "Disparar" depois pra iniciar do zero.${campaign.channel === 'whatsapp' ? ' Disparar de novo consome mais uma vaga da cota de campanhas de WhatsApp do seu plano.' : ''} Esta ação é irreversível.`,
                confirmLabel: 'Reiniciar do zero',
                variant: 'destructive',
                onConfirm: () => restartMutation.mutate(),
              })}
              disabled={restartMutation.isPending}
              className="text-amber-700 dark:text-amber-400 border-amber-300 dark:border-amber-800 hover:bg-amber-50 dark:hover:bg-amber-950/30"
            >
              <ArrowCounterClockwise size={14} className={restartMutation.isPending ? 'animate-spin' : ''} />
              Reiniciar
            </Button>
          )}

          {/* Disparar: só pra status iniciais (rascunho/pausada já foi tratado acima como Retomar).
              Fase 26.3 (ALTO): Pausar/Retomar/Reiniciar já são "apenas admin/owner" (e a RPC
              pause_campaign reforça isso no backend, migration 144) — Disparar era a única
              ação deste grupo sem o mesmo gate, deixando um member iniciar uma campanha de
              milhares de destinatários sem ter, depois, nenhum botão pra pará-la. */}
          {isAdmin && campaign.status === 'rascunho' && (
            <Button
              size="sm"
              onClick={() => dispatchMutation.mutate()}
              disabled={dispatchMutation.isPending}
            >
              <ArrowClockwise size={14} className={dispatchMutation.isPending ? 'animate-spin' : ''} />
              Disparar
            </Button>
          )}
          </div>
        </div>
      </div>
      {confirmDialog}

      {/* Banner: motivo da pausa */}
      {campaign.status === 'pausada' && campaign.pause_reason === 'daily_limit' && (
        <div className="rounded-xl border border-blue-200 dark:border-blue-800/50 bg-blue-50 dark:bg-blue-950/30 p-4 flex items-start gap-3">
          <Moon size={20} className="text-blue-500 dark:text-blue-400 flex-shrink-0 mt-0.5" weight="fill" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-blue-800 dark:text-blue-300">
              Limite diário atingido — retoma automaticamente à meia-noite
            </p>
            <p className="text-xs text-blue-700/80 dark:text-blue-400/80 mt-1 leading-relaxed">
              O limite de envios diários configurado foi atingido. A campanha retoma automaticamente às 00:05 BRT do próximo dia.
              Para continuar agora, use <strong>"Retomar"</strong> — o envio continua de onde parou, sem reiniciar do início.
            </p>
          </div>
        </div>
      )}

      {campaign.status === 'pausada' && campaign.pause_reason === 'rate_limit' && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-800/50 bg-amber-50 dark:bg-amber-950/30 p-4 flex items-start gap-3">
          <Prohibit size={20} className="text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" weight="fill" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">
              Limite do provedor atingido
            </p>
            <p className="text-xs text-amber-700/80 dark:text-amber-400/80 mt-1 leading-relaxed">
              O provedor de {isEmail ? 'e-mail (SMTP)' : 'WhatsApp'} recusou novos envios. Aguarde a renovação do limite do provedor e use <strong>"Retomar"</strong>. A campanha continua de onde parou.
            </p>
          </div>
        </div>
      )}

      {campaign.status === 'pausada' && campaign.pause_reason === 'error' && (
        <div className="rounded-xl border border-red-200 dark:border-red-800/50 bg-red-50 dark:bg-red-950/30 p-4 flex items-start gap-3">
          <XCircle size={20} className="text-red-500 dark:text-red-400 flex-shrink-0 mt-0.5" weight="fill" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-red-800 dark:text-red-300">
              Campanha pausada por erros de envio
            </p>
            <p className="text-xs text-red-700/80 dark:text-red-400/80 mt-1 leading-relaxed">
              Um número elevado de falhas foi detectado e a campanha foi pausada automaticamente para evitar mais tentativas. Verifique os destinatários com falha, corrija o problema e use <strong>"Retomar"</strong> quando estiver pronto.
            </p>
          </div>
        </div>
      )}

      {campaign.status === 'pausada' && campaign.pause_reason === 'no_engagement' && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-800/50 bg-amber-50 dark:bg-amber-950/30 p-4 flex items-start gap-3">
          <WarningCircle size={20} className="text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" weight="fill" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">
              Campanha pausada — nenhuma resposta detectada
            </p>
            <p className="text-xs text-amber-700/80 dark:text-amber-400/80 mt-1 leading-relaxed">
              Um número alto de mensagens foi enviado sem nenhuma resposta dos destinatários — um sinal forte de restrição silenciosa (shadow-ban) pelo WhatsApp/Meta. Revise a mensagem e a lista de leads antes de usar <strong>"Retomar"</strong>.
            </p>
          </div>
        </div>
      )}

      {campaign.status === 'pausada' && campaign.pause_reason === 'quality_degraded' && (
        <div className="rounded-xl border border-red-200 dark:border-red-800/50 bg-red-50 dark:bg-red-950/30 p-4 flex items-start gap-3">
          <ShieldWarning size={20} className="text-red-500 dark:text-red-400 flex-shrink-0 mt-0.5" weight="fill" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-red-800 dark:text-red-300">
              Campanha pausada — qualidade do número caiu
            </p>
            <p className="text-xs text-red-700/80 dark:text-red-400/80 mt-1 leading-relaxed">
              A Meta classificou a qualidade deste número como crítica (RED). A campanha foi pausada preventivamente para evitar banimento. Revise a instância em Conexões antes de usar <strong>"Retomar"</strong>.
            </p>
          </div>
        </div>
      )}

      {campaign.status === 'pausada' && campaign.pause_reason === 'wa_disconnected' && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-800/50 bg-amber-50 dark:bg-amber-950/30 p-4 flex items-start gap-3">
          <WarningCircle size={20} className="text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" weight="fill" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">
              Campanha pausada — WhatsApp desconectado
            </p>
            <p className="text-xs text-amber-700/80 dark:text-amber-400/80 mt-1 leading-relaxed">
              A instância WhatsApp usada por esta campanha foi desconectada. Reconecte em Conexões e use <strong>"Retomar"</strong> quando estiver pronto.
            </p>
          </div>
        </div>
      )}

      {campaign.status === 'pausada' && campaign.pause_reason === 'org_suspended' && (
        <div className="rounded-xl border border-red-200 dark:border-red-800/50 bg-red-50 dark:bg-red-950/30 p-4 flex items-start gap-3">
          <XCircle size={20} className="text-red-500 dark:text-red-400 flex-shrink-0 mt-0.5" weight="fill" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-red-800 dark:text-red-300">
              Campanha pausada — organização suspensa
            </p>
            <p className="text-xs text-red-700/80 dark:text-red-400/80 mt-1 leading-relaxed">
              A organização foi suspensa administrativamente. Entre em contato com o suporte para mais informações.
            </p>
          </div>
        </div>
      )}

      {/* Bloco 9 (Fase 3): 3 pause_reason novos da Fase 3 -- template_pending
          (aprovação da Meta em andamento, retoma sozinha), template_unavailable
          (rejeitado/pausado/desativado, precisa de ação humana) e meta_billing
          (Task 1 deste bloco, WABA sem cartão configurado). Mesmo padrão
          visual dos banners acima (rounded-xl + ícone Phosphor weight="fill"). */}
      {campaign.status === 'pausada' && campaign.pause_reason === 'template_pending' && (
        <div className="rounded-xl border border-blue-200 dark:border-blue-800/50 bg-blue-50 dark:bg-blue-950/30 p-4 flex items-start gap-3">
          <Hourglass size={20} className="text-blue-500 dark:text-blue-400 flex-shrink-0 mt-0.5" weight="fill" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-blue-800 dark:text-blue-300">
              Aguardando aprovação do template pela Meta
            </p>
            <p className="text-xs text-blue-700/80 dark:text-blue-400/80 mt-1 leading-relaxed">
              {linkedTemplate && (
                <>O template <strong>{linkedTemplate.name}</strong> está{' '}
                <span className={TEMPLATE_STATUS_COLOR[linkedTemplate.status]?.text ?? ''}>
                  {TEMPLATE_STATUS_LABEL[linkedTemplate.status] ?? linkedTemplate.status}
                </span>. </>
              )}
              A campanha retoma sozinha assim que a Meta aprovar (pode levar de minutos a 24h) — nenhuma ação necessária.
            </p>
          </div>
        </div>
      )}

      {campaign.status === 'pausada' && campaign.pause_reason === 'template_unavailable' && (
        <div className="rounded-xl border border-red-200 dark:border-red-800/50 bg-red-50 dark:bg-red-950/30 p-4 flex items-start gap-3">
          <XCircle size={20} className="text-red-500 dark:text-red-400 flex-shrink-0 mt-0.5" weight="fill" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-red-800 dark:text-red-300">
              Template indisponível
            </p>
            <p className="text-xs text-red-700/80 dark:text-red-400/80 mt-1 leading-relaxed">
              {linkedTemplate && (
                <>O template <strong>{linkedTemplate.name}</strong> está{' '}
                <span className={TEMPLATE_STATUS_COLOR[linkedTemplate.status]?.text ?? ''}>
                  {TEMPLATE_STATUS_LABEL[linkedTemplate.status] ?? linkedTemplate.status}
                </span> pela Meta{linkedTemplate.rejection_reason ? ` (motivo: ${linkedTemplate.rejection_reason})` : ''}. </>
              )}
              Corrija ou conteste o template em "Templates do WhatsApp" e depois retome a campanha manualmente.
            </p>
            <Link to="/connections/templates" className="text-xs font-semibold text-red-800 dark:text-red-300 underline mt-2 inline-block">
              Ir para Templates do WhatsApp
            </Link>
          </div>
        </div>
      )}

      {campaign.status === 'pausada' && campaign.pause_reason === 'meta_billing' && (
        <div className="rounded-xl border border-red-200 dark:border-red-800/50 bg-red-50 dark:bg-red-950/30 p-4 flex items-start gap-3">
          <CreditCard size={20} className="text-red-500 dark:text-red-400 flex-shrink-0 mt-0.5" weight="fill" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-red-800 dark:text-red-300">
              Pagamento pendente na Meta
            </p>
            <p className="text-xs text-red-700/80 dark:text-red-400/80 mt-1 leading-relaxed">
              A WABA desta conexão não tem forma de pagamento configurada no WhatsApp Manager da Meta — os envios de template pago não funcionam até isso ser resolvido.
            </p>
            <a
              href="https://business.facebook.com/wa/manage/home/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-semibold text-red-800 dark:text-red-300 underline mt-2 inline-block"
            >
              Configurar pagamento no WhatsApp Manager
            </a>
          </div>
        </div>
      )}

      {isWaitingForWorkHours && (
        <div className="rounded-xl border border-blue-200 dark:border-blue-800/50 bg-blue-50 dark:bg-blue-950/30 p-4 flex items-start gap-3">
          <Hourglass size={20} className="text-blue-500 dark:text-blue-400 flex-shrink-0 mt-0.5" weight="fill" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-blue-800 dark:text-blue-300">
              Aguardando horário comercial
            </p>
            <p className="text-xs text-blue-700/80 dark:text-blue-400/80 mt-1 leading-relaxed">
              A campanha está na fila e vai disparar automaticamente em{' '}
              <strong>
                {new Date(campaign.next_batch_at!).toLocaleString('pt-BR', {
                  timeZone: 'America/Sao_Paulo',
                  weekday: 'long',
                  day: 'numeric',
                  month: 'long',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </strong>
              . Nenhuma ação necessária — os envios começam automaticamente no horário configurado.
            </p>
          </div>
        </div>
      )}

      {/* Stats */}
      <div className={`grid gap-4 ${isEmail ? 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-6' : `grid-cols-2 sm:grid-cols-4${hasInteractiveData ? ' lg:grid-cols-5' : ''}`}`}>
        {[
          { label: 'Destinatários', value: campaign.total_recipients, icon: Users, color: 'text-brand-blue', bg: 'bg-brand-blue/10' },
          { label: 'Enviados', value: campaign.sent_count, icon: CheckCircle, color: 'text-green-500', bg: 'bg-green-100 dark:bg-green-950/40' },
          { label: 'Falhas', value: campaign.failed_count, icon: XCircle, color: 'text-destructive', bg: 'bg-destructive/10' },
          { label: 'Taxa de entrega', value: deliveryRate !== null ? `${deliveryRate}%` : '—', icon: Clock, color: 'text-amber-500', bg: 'bg-amber-100 dark:bg-amber-950/40' },
          ...(isEmail ? [
            { label: 'Aberturas', value: openRate !== null ? `${openRate}%` : '—', icon: Eye, color: 'text-brand-cyan', bg: 'bg-cyan-100 dark:bg-cyan-950/40', sub: `${openedCount} leads` },
            { label: 'Cliques', value: clickRate !== null ? `${clickRate}%` : '—', icon: CursorClick, color: 'text-purple-500', bg: 'bg-purple-100 dark:bg-purple-950/40', sub: `${clickedCount} leads` },
          ] : []),
          // Fase 8 da feature de interativas — só aparece quando esta campanha
          // de fato enviou pelo menos uma mensagem interativa (reply/list).
          ...(hasInteractiveData ? [
            {
              label: 'Cliques em botão',
              value: clickThroughRate !== null ? `${clickThroughRate}%` : '—',
              icon: CursorClick, color: 'text-purple-500', bg: 'bg-purple-100 dark:bg-purple-950/40',
              sub: `${interactiveSummary!.clicked_count} de ${interactiveSummary!.sent_count} leads`
                + (interactiveSummary!.degraded_count > 0 ? ` · ${interactiveSummary!.degraded_count} entregues como texto` : ''),
            },
          ] : []),
        ].map(s => (
          <div key={s.label} className="bg-card border rounded-xl p-4 flex items-center gap-3">
            <div className={`w-9 h-9 rounded-lg ${s.bg} flex items-center justify-center flex-shrink-0`}>
              <s.icon size={17} className={s.color} weight="fill" />
            </div>
            <div>
              <p className="text-lg font-bold leading-tight">{s.value}</p>
              <p className="text-[11px] text-muted-foreground">{s.label}</p>
              {'sub' in s && s.sub && <p className="text-[10px] text-muted-foreground/60">{s.sub}</p>}
            </div>
          </div>
        ))}
      </div>

      {/* Custo do canal oficial da Meta (Fase 2, Bloco 5, Task 3) — aparece
          quando a campanha de fato usou alguma instância meta_official
          (metaOfficialCost não-nulo) OU quando há um "previsto" calculável
          a partir do template vinculado, mesmo antes de a campanha começar
          a enviar (correção de MEDIUM 1, 2026-09-22 — antes disso o bloco
          "Previsto" ficava escondido pra campanhas agendadas/rascunho, que
          é justamente quando essa informação é mais útil). Ver comentário
          da query `metaOfficialCost` acima pra entender quando cai no
          vínculo exato por campaign_id vs. na aproximação por
          instância+período (campanhas anteriores à migration 525). */}
      {(metaOfficialCost || predictedCostUsd !== null) && (
        <div className="bg-card border rounded-xl p-4 space-y-3">
          <div className="flex items-center gap-2">
            <CurrencyCircleDollar size={14} className="text-brand-blue" />
            <h3 className="text-sm font-semibold">Custo do canal oficial da Meta</h3>
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <p className="text-muted-foreground">Previsto</p>
              <p className="font-semibold text-foreground">{predictedCostUsd !== null ? formatBRL(predictedCostUsd) : '—'}</p>
            </div>
            <div>
              <p className="text-muted-foreground">
                Realizado{metaOfficialCost?.isApproximate && metaOfficialCost.hasAnyData ? ' (aproximado)' : ''}
              </p>
              <p className="font-semibold text-foreground">{metaOfficialCost ? formatBRL(metaOfficialCost.totalUsd) : '—'}</p>
            </div>
          </div>
          {metaOfficialCost && (
            <>
              {metaOfficialCost.breakdown.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-left text-muted-foreground border-b border-border/50">
                        <th className="py-1.5 pr-2 font-normal">Categoria</th>
                        <th className="py-1.5 pr-2 font-normal text-right">Mensagens</th>
                        <th className="py-1.5 pr-2 font-normal text-right">Custo</th>
                        <th className="py-1.5 font-normal text-right">Faturável</th>
                      </tr>
                    </thead>
                    <tbody>
                      {metaOfficialCost.breakdown.map(row => (
                        <tr key={row.category} className="border-b border-border/50">
                          <td className="py-1.5 pr-2">
                            <span className={`px-2 py-0.5 rounded-full font-semibold ${TEMPLATE_CATEGORY_COLOR[row.category]?.bg ?? 'bg-muted/50'} ${TEMPLATE_CATEGORY_COLOR[row.category]?.text ?? 'text-muted-foreground'}`}>
                              {TEMPLATE_CATEGORY_LABEL[row.category] ?? row.category}
                            </span>
                          </td>
                          <td className="py-1.5 pr-2 text-right tabular-nums">{row.count}</td>
                          <td className="py-1.5 pr-2 text-right tabular-nums">{formatBRL(row.costUsd)}</td>
                          <td className="py-1.5 text-right tabular-nums">{formatBRL(row.billableCostUsd)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                // Instância Meta envolvida, mas whatsapp_official_usage_log
                // ainda não tem nenhuma linha pra esta campanha/período --
                // estado legítimo de "zero até agora", não "sem instância
                // Meta" (esse caso já retorna null na query e nem chega a
                // renderizar este bloco). Mesmo estado de !hasAnyData usado
                // abaixo pra suprimir o rótulo/rodapé de aproximação.
                <p className="text-xs text-muted-foreground">Nenhum evento de custo registrado ainda para este canal.</p>
              )}
              <div className="grid grid-cols-2 gap-3 text-xs pt-1 border-t border-border/50">
                <div>
                  <p className="text-muted-foreground">Custo por destinatário</p>
                  <p className="font-semibold">{costPerRecipient !== null ? formatBRL(costPerRecipient) : '—'}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">Custo por resposta obtida</p>
                  <p className="font-semibold">{costPerResponse !== null ? formatBRL(costPerResponse) : '—'}</p>
                </div>
              </div>
              {/* Aviso de aproximação só quando o dado REALMENTE veio do
                  caminho aproximado com pelo menos 1 linha (hasAnyData) --
                  correção do HIGH de 2026-09-22: antes disso, isApproximate
                  sozinho já disparava esse texto mesmo com zero linha em
                  qualquer um dos 2 caminhos (exato ou aproximado), o que é
                  factualmente falso pra campanhas recentes (pós-migration
                  525) que só ainda não geraram nenhum evento de custo. */}
              {metaOfficialCost.isApproximate && metaOfficialCost.hasAnyData && (
                <p className="text-[11px] text-muted-foreground opacity-70">
                  Campanha anterior ao rastreamento exato por campanha — valor aproximado por instância + período de envio. Se a mesma instância foi usada por outra campanha no mesmo período, o custo dela também entra nesta soma.
                </p>
              )}
            </>
          )}
        </div>
      )}

      {/* Bloco 9 (Fase 3, Task 4): breakdown "via template (pago) x via
          livre (grátis)" -- message_variant já vem no select `*` de
          campaign_recipients (Bloco 6a), nenhuma query nova necessária.
          Mesma vizinhança lógica do card de custo Meta acima (os dois
          falam de custo/canal). */}
      {hasVariantData && (
        <div className="bg-card border rounded-xl p-4">
          <p className="text-sm font-semibold mb-3">Canal usado por destinatário</p>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <p className="text-2xl font-bold">{templateVariantCount}</p>
              <p className="text-xs text-muted-foreground">Via template (pago)</p>
            </div>
            <div>
              <p className="text-2xl font-bold">{freeVariantCount}</p>
              <p className="text-xs text-muted-foreground">Via mensagem livre (grátis)</p>
            </div>
          </div>
        </div>
      )}

      {/* Template vinculado (Fase 2, Bloco 5, Task 2) — só campanha SIMPLES
          (campaign.whatsapp_template_id). Sequência com template por-step
          fica de fora, mesma limitação de escopo já aceita no Bloco 4. */}
      {linkedTemplate && (
        <div className="bg-card border rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <FileText size={14} className="text-brand-blue" />
              <h3 className="text-sm font-semibold">Template: {linkedTemplate.name}</h3>
            </div>
            <Link to="/connections/templates" className="text-xs text-brand-blue hover:underline">
              Ver no estúdio de templates →
            </Link>
          </div>
          <div className="flex items-center gap-2 text-xs flex-wrap">
            <span className={`px-2 py-0.5 rounded-full font-semibold ${TEMPLATE_CATEGORY_COLOR[linkedTemplate.category]?.bg ?? 'bg-muted/50'} ${TEMPLATE_CATEGORY_COLOR[linkedTemplate.category]?.text ?? 'text-muted-foreground'}`}>
              {TEMPLATE_CATEGORY_LABEL[linkedTemplate.category] ?? linkedTemplate.category}
            </span>
            <span className="text-muted-foreground">{linkedTemplate.language}</span>
            <span className={`px-2 py-0.5 rounded-full font-semibold ${TEMPLATE_STATUS_COLOR[linkedTemplate.status]?.bg ?? 'bg-muted/50'} ${TEMPLATE_STATUS_COLOR[linkedTemplate.status]?.text ?? 'text-muted-foreground'}`}>
              {TEMPLATE_STATUS_LABEL[linkedTemplate.status] ?? linkedTemplate.status}
            </span>
          </div>
          {/* Bloco 9 (Fase 3, Task 3): preview real (PhoneFrame/MessagePreview,
              módulo do Bloco 3) no lugar do corpo cru com {{1}}/{{nome}} à
              mostra que existia aqui antes. */}
          {templatePreviewMessage && (
            <PhoneFrame>
              <MessagePreview message={templatePreviewMessage} />
            </PhoneFrame>
          )}
          {linkedTemplate.status === 'rejected' && linkedTemplate.rejection_reason && (
            <p className="text-xs text-red-600 dark:text-red-400">
              Motivo da rejeição: {linkedTemplate.rejection_reason}
            </p>
          )}
        </div>
      )}

      {/* Breakdown por botão (Fase 8 da feature de interativas) — de onde a
          intenção declarada aparece: "Confirmar (interessado) 41 · Cancelar
          (sem_interesse) 12". */}
      {buttonBreakdown && buttonBreakdown.length > 0 && (
        <div className="bg-card border rounded-xl p-4 space-y-2">
          <div className="flex items-center gap-2">
            <CursorClick size={14} className="text-purple-500" />
            <h3 className="text-sm font-semibold">Cliques por botão</h3>
          </div>
          <div className="flex flex-wrap gap-2">
            {buttonBreakdown.map(row => (
              <span
                key={`${row.button_label}-${row.declared_intent ?? 'none'}`}
                className="inline-flex items-center gap-1.5 text-xs bg-muted rounded-full px-3 py-1"
              >
                <span className="font-medium">{row.button_label}</span>
                <span className="text-muted-foreground">{row.count}</span>
                {row.declared_intent && (
                  <span className="text-[10px] text-purple-600 dark:text-purple-400">· {row.declared_intent}</span>
                )}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Visibilidade do cooldown anti-ban — nunca some silenciosamente: se
          houve pulado por já-contatado-hoje, o card aparece sempre, mesmo
          fora do card de erros (que não conta isso). */}
      {puladosPorCooldown.length > 0 && (
        <div className="bg-card border rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CalendarX size={14} className="text-amber-500" />
              <h3 className="text-sm font-semibold">
                {puladosPorCooldown.length} pulado{puladosPorCooldown.length > 1 ? 's' : ''} por cooldown
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setShowPuladosDetail(v => !v)}
              className="text-[11px] font-medium text-brand-blue hover:underline"
            >
              {showPuladosDetail ? 'Esconder' : 'Ver quem'}
            </button>
          </div>
          <p className="text-xs text-muted-foreground">
            Já {puladosPorCooldown.length > 1 ? 'foram' : 'foi'} contatado{puladosPorCooldown.length > 1 ? 's' : ''} hoje por outra campanha da empresa (o cooldown vale entre todas as conexões de WhatsApp, não só a mesma) — regra anti-ban, não é falha de envio.
          </p>
          {showPuladosDetail && (
            <div className="divide-y divide-border/60 pt-1">
              {puladosPorCooldown.map(r => (
                <div key={r.id} className="flex items-center justify-between py-1.5 text-xs">
                  <span className="font-medium truncate">{r.leads?.name ?? 'Lead removido'}</span>
                  <span className="text-muted-foreground flex-shrink-0 ml-2">Disponível a partir de amanhã</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <CampaignSummaryCard
        campaign={campaign}
        recipients={recipients ?? []}
        variantStats={variantStats}
        failedByKind={failedByKind}
        isAdmin={isAdmin}
      />

      {/* Conexões ativas — exibido apenas quando multi-instância está configurado */}
      {isMultiInstance && instanceConfigs && instanceConfigs.length > 0 && (
        <div className="bg-card border rounded-xl p-4 space-y-3">
          {/* Cabeçalho com botão de edição */}
          <div className="flex items-center gap-2">
            <SimCard size={14} className="text-brand-blue" />
            <h3 className="text-sm font-semibold">Conexões ativas</h3>
            <span className="text-[11px] text-muted-foreground ml-1">
              {instanceConfigs.length} chip{instanceConfigs.length !== 1 ? 's' : ''}
            </span>
            {/* Botão de editar distribuição — só disponível quando pausada e como admin */}
            {isAdmin && campaign.status === 'pausada' && !editingSplit && (
              <button
                onClick={openEditSplit}
                className="ml-auto flex items-center gap-1 text-[11px] font-medium text-brand-blue hover:text-brand-blue/80 transition-colors print:hidden"
              >
                <PencilSimple size={12} />
                Editar distribuição
              </button>
            )}
            {isAdmin && campaign.status === 'pausada' && editingSplit && (
              <span className="ml-auto text-[11px] font-medium text-amber-600 dark:text-amber-400">
                Modo edição
              </span>
            )}
          </div>

          {/* ── MODO DE EDIÇÃO ─────────────────────────────────────────────── */}
          {editingSplit ? (
            <div className="space-y-4 print:hidden">
              <p className="text-xs text-muted-foreground">
                Ajuste a distribuição de leads entre os chips. A soma deve ser exatamente 100%.
                Os leads ainda <strong>pendentes</strong> serão redistribuídos automaticamente.
              </p>

              {/* Lista de chips editáveis */}
              <div className="space-y-2">
                {editEntries.map((entry, idx) => {
                  const inst = availableInstances?.find(i => i.id === entry.instance_id)
                  const instDisconnected = !!inst && inst.status !== 'connected'
                  return (
                    <div key={idx} className="flex items-center gap-2 rounded-lg border bg-muted/30 p-2.5">
                      {/* Seletor de instância */}
                      <select
                        value={entry.instance_id}
                        onChange={e => setEditEntries(prev => prev.map((en, i) => i === idx ? { ...en, instance_id: e.target.value } : en))}
                        className={`flex-1 min-w-0 text-xs bg-transparent border rounded-md px-2 py-1.5 focus:outline-none focus:ring-1 focus:ring-brand-blue ${instDisconnected ? 'border-destructive text-destructive' : 'border-input'}`}
                      >
                        {inst && (
                          <option value={entry.instance_id}>
                            {inst.instance_name}{inst.phone_number ? ` (${inst.phone_number})` : ''}{instDisconnected ? ' — desconectado' : ''}
                          </option>
                        )}
                        {connectedInstances
                          .filter(i => i.id !== entry.instance_id && !editEntries.some((en, j) => j !== idx && en.instance_id === i.id))
                          .map(i => (
                            <option key={i.id} value={i.id}>
                              {i.instance_name}{i.phone_number ? ` (${i.phone_number})` : ''}
                            </option>
                          ))}
                      </select>

                      {/* Input numérico de % */}
                      <div className="flex items-center gap-1 shrink-0">
                        <input
                          type="number"
                          min={1}
                          max={99}
                          value={entry.split_pct}
                          onChange={e => setEditEntries(prev => prev.map((en, i) => i === idx ? { ...en, split_pct: Math.max(1, Math.min(99, Number(e.target.value) || 1)) } : en))}
                          className="w-14 text-xs text-center bg-transparent border border-input rounded-md px-1.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-brand-blue"
                        />
                        <span className="text-xs text-muted-foreground">%</span>
                      </div>

                      {/* Remover chip (mín. 2) */}
                      {editEntries.length > 2 && (
                        <button
                          onClick={() => setEditEntries(prev => prev.filter((_, i) => i !== idx))}
                          className="text-muted-foreground hover:text-destructive transition-colors p-1 shrink-0"
                        >
                          <Trash size={13} />
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>

              {/* Adicionar chip — só oferece instâncias conectadas (Fase 26.10) */}
              {connectedInstances.some(i => !editEntries.some(en => en.instance_id === i.id)) && (
                <button
                  onClick={() => {
                    const next = connectedInstances.find(i => !editEntries.some(en => en.instance_id === i.id))
                    if (!next) return
                    setEditEntries(prev => [...prev, { id: '', instance_id: next.id, split_pct: 1 }])
                  }}
                  className="flex items-center gap-1 text-[11px] text-brand-blue hover:text-brand-blue/80 transition-colors"
                >
                  <Plus size={12} />
                  Adicionar conexão
                </button>
              )}

              {/* Toggle on_limit_action */}
              <div className="flex items-center gap-3 pt-1 border-t">
                <span className="text-[11px] text-muted-foreground font-medium">Ao atingir limite diário:</span>
                <div className="flex rounded-md border overflow-hidden text-[11px] font-medium">
                  <button
                    onClick={() => setEditLimitAction('wait')}
                    className={`px-3 py-1.5 transition-colors ${editLimitAction === 'wait' ? 'bg-brand-blue text-white' : 'text-muted-foreground hover:bg-muted'}`}
                  >
                    Aguardar
                  </button>
                  <button
                    onClick={() => setEditLimitAction('redistribute')}
                    className={`px-3 py-1.5 transition-colors ${editLimitAction === 'redistribute' ? 'bg-brand-blue text-white' : 'text-muted-foreground hover:bg-muted'}`}
                  >
                    Redistribuir
                  </button>
                </div>
              </div>

              {/* Indicador de soma + botões */}
              <div className="flex items-center justify-between pt-1">
                <span className={`text-[11px] font-bold ${editEntries.reduce((s, e) => s + e.split_pct, 0) === 100 ? 'text-green-600 dark:text-green-400' : 'text-destructive'}`}>
                  Soma: {editEntries.reduce((s, e) => s + e.split_pct, 0)}%{editEntries.reduce((s, e) => s + e.split_pct, 0) !== 100 ? ' (deve ser 100%)' : ' ✓'}
                </span>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setEditingSplit(false)}
                    disabled={savingSplit}
                  >
                    Cancelar
                  </Button>
                  <Button
                    size="sm"
                    onClick={saveSplit}
                    disabled={savingSplit || editEntries.reduce((s, e) => s + e.split_pct, 0) !== 100}
                    className="bg-emerald-600 hover:bg-emerald-700 text-white"
                  >
                    {savingSplit ? <ArrowClockwise size={12} className="animate-spin" /> : null}
                    Salvar e redistribuir
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            /* ── MODO DE VISUALIZAÇÃO ──────────────────────────────────────── */
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {instanceConfigs.map(cfg => {
                const instName = cfg.whatsapp_instances?.instance_name ?? cfg.instance_id.slice(0, 8)
                const instPhone = cfg.whatsapp_instances?.phone_number
                const instRecipients = (recipients ?? []).filter(r => r.whatsapp_instance_id === cfg.instance_id)
                const instPending = instRecipients.filter(r => r.status === 'pendente' || r.status === 'processando').length
                const instSent = instRecipients.filter(r =>
                  r.status === 'enviado' || r.status === 'abriu' || r.status === 'clicou'
                ).length
                const instFailed = instRecipients.filter(r => r.status === 'falhou').length
                const instTotal = instPending + instSent + instFailed
                const sentPct = instTotal > 0 ? Math.round((instSent / instTotal) * 100) : 0

                const statusLabel: Record<InstanceConfigStatus, string> = {
                  active: 'Ativa',
                  paused_limit: 'Limite diário',
                  paused_user: 'Pausada',
                  paused_error: 'Erro',
                }
                const statusColor: Record<InstanceConfigStatus, string> = {
                  active: 'text-green-600 dark:text-green-400 bg-green-100 dark:bg-green-950/40',
                  paused_limit: 'text-blue-600 dark:text-blue-400 bg-blue-100 dark:bg-blue-950/40',
                  paused_user: 'text-amber-600 dark:text-amber-400 bg-amber-100 dark:bg-amber-950/40',
                  paused_error: 'text-red-600 dark:text-red-400 bg-red-100 dark:bg-red-950/40',
                }

                return (
                  <div key={cfg.id} className="rounded-xl border bg-muted/30 p-3.5 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold truncate">{instName}</p>
                        {instPhone && (
                          <p className="text-[11px] text-muted-foreground">{instPhone}</p>
                        )}
                      </div>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 ${statusColor[cfg.status]}`}>
                        {statusLabel[cfg.status]}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div>
                        <p className="text-sm font-bold text-muted-foreground">{instPending}</p>
                        <p className="text-[10px] text-muted-foreground">Pendentes</p>
                      </div>
                      <div>
                        <p className="text-sm font-bold text-green-600 dark:text-green-400">{instSent}</p>
                        <p className="text-[10px] text-muted-foreground">Enviados</p>
                      </div>
                      <div>
                        <p className="text-sm font-bold">{cfg.split_pct}%</p>
                        <p className="text-[10px] text-muted-foreground">Split</p>
                      </div>
                    </div>
                    {/* Barra de progresso da instância */}
                    {instTotal > 0 && (
                      <div className="space-y-1">
                        <div className="h-1.5 bg-muted rounded-full overflow-hidden">
                          <div
                            className="h-full bg-green-500 rounded-full transition-all"
                            style={{ width: `${sentPct}%` }}
                          />
                        </div>
                        <p className="text-[10px] text-muted-foreground text-right">{sentPct}% enviado</p>
                      </div>
                    )}
                    {instFailed > 0 && (
                      <p className="text-[10px] text-destructive">{instFailed} falha{instFailed !== 1 ? 's' : ''}</p>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* ── A/B Test variant breakdown ── */}
      {hasVariants && variantStats && Object.keys(variantStats).length > 0 && (
        <div className="bg-card border rounded-xl p-4 space-y-3">
          <div className="flex items-center gap-2 flex-wrap">
            <Shuffle size={14} className="text-brand-blue" />
            <h3 className="text-sm font-semibold">Resultado do Teste A/B</h3>
            {abWinner != null && (
              <span className="flex items-center gap-1 text-[11px] font-bold text-amber-600 bg-amber-100 dark:bg-amber-950/40 px-2 py-0.5 rounded-full border border-amber-200 dark:border-amber-800">
                <Trophy size={10} weight="fill" /> Vencedor: {String.fromCharCode(65 + abWinner)}
              </span>
            )}
            {campaign.ab_winner_selected_at ? (
              <span className="text-[10px] bg-green-500/15 text-green-600 dark:text-green-400 font-bold px-2 py-0.5 rounded-full">
                Selecionado automaticamente
              </span>
            ) : abWinner == null && (
              <span className="text-[10px] bg-purple-500/15 text-purple-600 dark:text-purple-400 font-medium px-2 py-0.5 rounded-full">
                Aguardando {campaign.ab_test_eval_hours ?? 24}h
              </span>
            )}
            {!allRecipientsLoaded && (
              <span className="text-[10px] bg-amber-500/15 text-amber-600 dark:text-amber-400 font-medium px-2 py-0.5 rounded-full">
                Campanha grande — números abaixo podem estar incompletos
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {(campaign.body_variants ?? []).map((v, vi) => {
              const s = variantStats[vi] ?? { sent: 0, opened: 0, clicked: 0 }
              const openPct = s.sent > 0 ? Math.round((s.opened / s.sent) * 100) : 0
              const isWinner = abWinner === vi
              return (
                <div
                  key={vi}
                  className={`rounded-xl p-3.5 border transition-all ${
                    isWinner
                      ? 'border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/20'
                      : 'border-border bg-muted/30'
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className={`text-xs font-bold px-2 py-0.5 rounded-lg ${
                      isWinner ? 'bg-amber-500 text-white' : 'bg-muted text-muted-foreground'
                    }`}>
                      Variante {String.fromCharCode(65 + vi)}
                    </span>
                    {isWinner && <Trophy size={13} className="text-amber-500" weight="fill" />}
                  </div>
                  <p className="text-[11px] text-muted-foreground line-clamp-2 mb-2 font-mono">
                    {v.body.slice(0, 60)}{v.body.length > 60 ? '…' : ''}
                  </p>
                  <div className="grid grid-cols-3 gap-1 text-center">
                    <div>
                      <p className="text-sm font-bold">{s.sent}</p>
                      <p className="text-[10px] text-muted-foreground">Enviados</p>
                    </div>
                    <div>
                      <p className={`text-sm font-bold ${isWinner ? 'text-amber-600' : ''}`}>{openPct}%</p>
                      <p className="text-[10px] text-muted-foreground">Abertura</p>
                    </div>
                    <div>
                      <p className="text-sm font-bold">{s.clicked}</p>
                      <p className="text-[10px] text-muted-foreground">Cliques</p>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
          {abWinner == null && (
            <p className="text-[11px] text-muted-foreground flex items-center gap-1.5">
              <Shuffle size={10} />
              {`Enviando variantes para ${campaign.ab_test_sample_pct ?? 20}% do público. Vencedor selecionado automaticamente após ${campaign.ab_test_eval_hours ?? 24}h.`}
            </p>
          )}
          {campaign.ab_winner_selected_at && (
            <p className="text-xs text-muted-foreground">
              Vencedor selecionado em {new Date(campaign.ab_winner_selected_at).toLocaleString('pt-BR')}
            </p>
          )}
        </div>
      )}

      {/* ── Sequence Steps Timeline ── */}
      {campaign.campaign_type === 'sequence' && sequenceSteps && sequenceSteps.length > 0 && (
        <div className="bg-card border rounded-xl p-4 space-y-4">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-purple-100 dark:bg-purple-950/40 flex items-center justify-center flex-shrink-0">
              <ArrowClockwise size={14} className="text-purple-600 dark:text-purple-400" weight="fill" />
            </div>
            <h3 className="text-sm font-semibold">Timeline da Sequência</h3>
            <span className="text-[11px] text-muted-foreground ml-auto">
              {sequenceSteps.filter(s => s.status === 'completed').length} de {sequenceSteps.length} passos concluídos
            </span>
          </div>

          <div className="relative">
            {/* Vertical connector line */}
            <div className="absolute left-3.5 top-4 bottom-4 w-px bg-border" />

            <div className="space-y-3">
              {sequenceSteps.map((seqStep, idx) => {
                const isEmail = seqStep.channel === 'email'
                const statusColors: Record<string, { bg: string; text: string; border: string }> = {
                  pending:   { bg: 'bg-muted', text: 'text-muted-foreground', border: 'border-border' },
                  running:   { bg: 'bg-brand-cyan/10', text: 'text-brand-cyan', border: 'border-brand-cyan/40' },
                  completed: { bg: 'bg-green-50 dark:bg-green-950/30', text: 'text-green-600', border: 'border-green-200 dark:border-green-800' },
                  skipped:   { bg: 'bg-muted/50', text: 'text-muted-foreground/60', border: 'border-border/50' },
                  error:     { bg: 'bg-red-50 dark:bg-red-950/20', text: 'text-destructive', border: 'border-destructive/30' },
                }
                const sc = statusColors[seqStep.status] ?? statusColors.pending
                const statusLabels: Record<string, string> = {
                  pending: 'Aguardando',
                  running: 'Enviando',
                  completed: 'Concluído',
                  skipped: 'Pulado',
                  error: 'Erro',
                }
                const conditionLabels: Record<string, string> = {
                  always: 'Sempre',
                  if_not_opened: 'Se não abriu',
                  if_not_clicked: 'Se não clicou',
                  if_not_replied: 'Se não respondeu',
                }
                // Bloco 9 (Fase 3, Task 3, Passo 5): etiqueta de modo por
                // passo -- sem preview completo (fora de escopo, ver
                // cabeçalho do plano), só o rótulo. null herdado = legado
                // (mesma inferência de DbCampaign.message_mode).
                const stepMode = seqStep.message_mode ?? (seqStep.whatsapp_template_id ? 'template' : 'free')
                const stepModeLabel = stepMode === 'template' ? 'Template' : stepMode === 'combined' ? 'Combinado' : 'Livre'

                return (
                  <div key={seqStep.id} className="flex items-start gap-3 pl-0">
                    {/* Step indicator dot */}
                    <div className={`relative z-10 w-7 h-7 rounded-full flex items-center justify-center flex-shrink-0 border-2 transition-all ${
                      seqStep.status === 'completed'
                        ? 'bg-green-500 border-green-500'
                        : seqStep.status === 'running'
                          ? 'bg-brand-cyan border-brand-cyan animate-pulse'
                          : seqStep.status === 'skipped'
                            ? 'bg-muted border-border'
                            : seqStep.status === 'error'
                              ? 'bg-destructive border-destructive'
                              : 'bg-background border-border'
                    }`}>
                      {seqStep.status === 'completed' ? (
                        <CheckCircle size={14} className="text-white" weight="fill" />
                      ) : seqStep.status === 'running' ? (
                        <div className="w-2.5 h-2.5 rounded-full bg-white animate-spin" style={{ borderTop: '2px solid transparent' }} />
                      ) : seqStep.status === 'skipped' ? (
                        <span className="text-[9px] font-bold text-muted-foreground">—</span>
                      ) : seqStep.status === 'error' ? (
                        <XCircle size={14} className="text-white" weight="fill" />
                      ) : (
                        <span className="text-[10px] font-bold text-muted-foreground">{idx + 1}</span>
                      )}
                    </div>

                    {/* Step card */}
                    <div className={`flex-1 rounded-xl border p-3 transition-all ${sc.bg} ${sc.border}`}>
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2">
                          <div className={`w-5 h-5 rounded-md flex items-center justify-center flex-shrink-0 ${isEmail ? 'bg-brand-blue/15' : 'bg-green-100 dark:bg-green-950/40'}`}>
                            {isEmail
                              ? <EnvelopeSimple size={11} className="text-brand-blue" weight="fill" />
                              : <WhatsappLogo size={11} className="text-green-600" weight="fill" />
                            }
                          </div>
                          <span className="text-xs font-semibold">
                            Passo {seqStep.step_order} · {isEmail ? 'Email' : 'WhatsApp'}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 flex-wrap">
                          {!isEmail && (
                            <span className="text-[10px] font-semibold text-muted-foreground bg-muted px-1.5 py-0.5 rounded-md">
                              {stepModeLabel}
                            </span>
                          )}
                          {idx > 0 && (
                            <span className="text-[10px] text-muted-foreground bg-muted px-1.5 py-0.5 rounded-md">
                              {conditionLabels[seqStep.delay_condition] ?? seqStep.delay_condition}
                              {seqStep.delay_hours > 0 && ` · ${seqStep.delay_hours}h`}
                            </span>
                          )}
                          {seqStep.retry_count > 0 && (
                            <span className="text-[10px] font-semibold text-amber-700 dark:text-amber-400 bg-amber-100 dark:bg-amber-950/40 px-1.5 py-0.5 rounded-md">
                              {seqStep.retry_count} tentativa{seqStep.retry_count !== 1 ? 's' : ''}
                            </span>
                          )}
                          <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-md ${sc.text}`}>
                            {statusLabels[seqStep.status] ?? seqStep.status}
                          </span>
                        </div>
                      </div>

                      {seqStep.body_text && (
                        <p className="text-[11px] text-muted-foreground mt-2 line-clamp-1 font-mono">
                          {seqStep.body_text.slice(0, 80)}{seqStep.body_text.length > 80 ? '…' : ''}
                        </p>
                      )}

                      {(seqStep.started_at || seqStep.completed_at) && (
                        <div className="flex gap-3 mt-2 text-[10px] text-muted-foreground/70">
                          {seqStep.started_at && (
                            <span>Iniciado: {new Date(seqStep.started_at).toLocaleString('pt-BR')}</span>
                          )}
                          {seqStep.completed_at && (
                            <span>Concluído: {new Date(seqStep.completed_at).toLocaleString('pt-BR')}</span>
                          )}
                        </div>
                      )}

                      {(seqStep.total_sent > 0 || seqStep.total_failed > 0) && (
                        <div className="flex gap-3 mt-1.5 text-[10px]">
                          {seqStep.total_sent > 0 && (
                            <span className="text-green-600 font-semibold">{seqStep.total_sent} enviados</span>
                          )}
                          {seqStep.total_failed > 0 && (
                            <span className="text-destructive font-semibold">{seqStep.total_failed} falhas</span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}

      <CampaignTimeline campaignId={id!} />

      {batchChartData.length > 0 && (
        <div className="bg-card border rounded-xl p-4">
          <h3 className="text-sm font-semibold mb-3">Enviados vs. falhas ao longo do tempo</h3>
          <Suspense fallback={<div className="h-[180px]" />}>
            <BatchSentChart data={batchChartData} />
          </Suspense>
        </div>
      )}

      {isEmail && emailFunnelData.some(d => d.count > 0) && (
        <div className="bg-card border rounded-xl p-4">
          <h3 className="text-sm font-semibold mb-3">Funil de e-mail</h3>
          <Suspense fallback={<div className="h-[160px]" />}>
            <EmailFunnelChart data={emailFunnelData} />
          </Suspense>
        </div>
      )}

      {errorBreakdownChartData.length > 0 && (
        <div className="bg-card border rounded-xl p-4">
          <h3 className="text-sm font-semibold mb-3">Falhas por tipo de erro</h3>
          <Suspense fallback={<div className="h-[120px]" />}>
            <ErrorBreakdownChart data={errorBreakdownChartData} />
          </Suspense>
        </div>
      )}

      {!isEmail && replyCurveData.length > 0 && (
        <div className="bg-card border rounded-xl p-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h3 className="text-sm font-semibold">Curva de respostas</h3>
            {avgReplyTimeHours !== null && (
              <span className="text-xs text-muted-foreground">
                Tempo médio até resposta: <strong className="text-foreground">{avgReplyTimeHours}h</strong>
              </span>
            )}
          </div>
          <Suspense fallback={<div className="h-[160px]" />}>
            <ReplyCurveChart data={replyCurveData} />
          </Suspense>
        </div>
      )}

      {/* ── Banner de progresso em tempo real (somente WhatsApp em andamento) ── */}
      {campaign.status === 'enviando' && !isEmail && (
        <div className="relative overflow-hidden rounded-2xl border border-green-200 dark:border-green-900/40 bg-gradient-to-r from-green-50 via-emerald-50 to-cyan-50 dark:from-green-950/20 dark:to-cyan-950/20 p-5">
          {/* Animated glow strip */}
          <div
            className="absolute top-0 left-0 h-0.5 bg-gradient-to-r from-green-400 to-cyan-400 transition-all duration-1000"
            style={{ width: `${progressPct}%` }}
          />

          <div className="flex items-start justify-between gap-4">
            <div className="flex-1 min-w-0">
              {/* Header */}
              <div className="flex items-center gap-2 mb-3">
                <div className="w-2 h-2 rounded-full bg-green-500 animate-pulse flex-shrink-0" />
                <p className="text-sm font-semibold text-foreground">Enviando em tempo real</p>
                <Badge variant="secondary" className="text-green-700 bg-green-100 border-green-200 dark:bg-green-900/30 dark:text-green-400 dark:border-green-800 text-[10px] px-1.5 py-0">
                  WhatsApp
                </Badge>
              </div>

              {/* Progress bar */}
              <div className="mb-3">
                <div className="flex justify-between text-xs text-muted-foreground mb-1.5">
                  <span className="font-medium">
                    {processed} de {total} processados
                  </span>
                  <span className="font-bold tabular-nums">{progressPct}%</span>
                </div>
                <Progress
                  value={progressPct}
                  className="h-2.5 [&>div]:bg-gradient-to-r [&>div]:from-green-500 [&>div]:to-cyan-400 [&>div]:transition-all [&>div]:duration-700"
                />
              </div>

              {/* Métricas */}
              <div className="flex flex-wrap items-center gap-4 text-xs">
                <span className="flex items-center gap-1.5 text-green-600 font-medium">
                  <CheckCircle size={12} weight="fill" />
                  {campaign.sent_count} enviados
                </span>
                {campaign.failed_count > 0 && (
                  <span className="flex items-center gap-1.5 text-destructive font-medium">
                    <XCircle size={12} weight="fill" />
                    {campaign.failed_count} falhas
                  </span>
                )}
                {pending > 0 && (
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <Hourglass size={12} />
                    {pending} restantes · {etaText}
                  </span>
                )}
              </div>
            </div>

            {/* Ícone direita */}
            <div className="w-12 h-12 rounded-2xl bg-green-100 dark:bg-green-900/30 flex items-center justify-center flex-shrink-0">
              <WhatsappLogo size={22} weight="fill" className="text-green-600" />
            </div>
          </div>

          {/* Rodapé informativo */}
          <div className="mt-3 pt-3 border-t border-green-200/60 dark:border-green-800/30 flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <ShieldCheck size={11} className="text-green-600 flex-shrink-0" />
            Delay anti-ban ativo ({
              campaign?.send_speed === 'muito_lento' ? '~30min'
              : campaign?.send_speed === 'lento' ? '~20min'
              : campaign?.send_speed === 'rapido' ? '~4min'
              : '~10min'
            } entre mensagens) · O envio continua mesmo que você navegue para outra página
          </div>
        </div>
      )}

      {/* Aviso de aquecimento — número de WhatsApp novo (não faz sentido numa campanha já concluída).
          Só se aplica ao canal Evolution/WhatsApp Web -- a API oficial da Meta não tem aquecimento
          gradual (usa o teto do messaging_limit_tier, ver Bloco 3 da Fase 2 do WhatsApp oficial). */}
      {!isEmail && waInstance && waInstance.provider !== 'meta_official' && campaign.status !== 'concluida' && (() => {
        const w = getWarmupState(waInstance.connected_at)
        if (!w.isWarmup) return null
        return (
          <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-4 flex items-start gap-3">
            <Hourglass size={20} className="text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" weight="fill" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">
                Número em aquecimento — dia {w.dayNumber} de 10
              </p>
              <p className="text-xs text-amber-700/80 dark:text-amber-400/80 mt-1 leading-relaxed">
                Este WhatsApp foi conectado há pouco tempo. Para reduzir o risco de banimento pela Meta,
                o sistema aplica limites progressivos de aquecimento:
              </p>
              <ul className="text-xs text-amber-700/80 dark:text-amber-400/80 mt-1.5 space-y-0.5 list-disc list-inside">
                <li>Dia 1: 15 msgs/dia · apenas lento</li>
                <li>Dia 2: 25 msgs/dia · apenas lento</li>
                <li>Dias 3–4: 50 msgs/dia · apenas lento</li>
                <li>Dias 5–6: 80 msgs/dia · até médio</li>
                <li>Dias 7–8: 150 msgs/dia · até médio</li>
                <li>Dias 9–10: 250 msgs/dia · até rápido</li>
                <li>Dia 11+: número maduro · até {MATURE_DAILY_CAP.toLocaleString('pt-BR')} msgs/dia</li>
              </ul>
              <p className="text-xs text-amber-700/80 dark:text-amber-400/80 mt-1.5 leading-relaxed">
                Hoje: <strong>{w.maxPerDay} mensagens/dia</strong>, velocidade máxima <strong>{w.maxSpeed}</strong>.
                Quando o limite do dia é atingido, a campanha pausa e continua automaticamente amanhã.
              </p>
            </div>
          </div>
        )
      })()}

      {/* Alerta crítico: instância de WhatsApp caiu durante o envio (cópia varia se a campanha já concluiu) */}
      {(failedByKind['instance_disconnected'] || failedByKind['instance_unauthorized']) && (
        <div className="rounded-xl border-2 border-red-400 dark:border-red-700 bg-red-50 dark:bg-red-950/40 p-4 flex items-start gap-3">
          <WarningCircle size={22} className="text-red-600 dark:text-red-400 flex-shrink-0 mt-0.5" weight="fill" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold text-red-700 dark:text-red-300">
              {campaign.status === 'concluida'
                ? 'WhatsApp ficou desconectado durante o envio'
                : 'WhatsApp desconectado — a campanha foi pausada automaticamente'}
            </p>
            <p className="text-xs text-red-700/80 dark:text-red-300/80 mt-1 leading-relaxed">
              O número parou de responder em algum momento do envio. As causas mais comuns:
            </p>
            <ul className="text-xs text-red-700/80 dark:text-red-300/80 mt-1.5 space-y-1 list-disc list-inside">
              <li><strong>Restrição de 24h da Meta</strong> — abra o WhatsApp no celular. Se aparecer "Sua conta está restringida no momento", aguarde o tempo da restrição.</li>
              <li><strong>Sessão caiu</strong> — reconecte o número em <Link to="/connections" className="underline font-semibold">Conexões</Link>.</li>
            </ul>
            {campaign.status !== 'concluida' && (
              <p className="text-xs text-red-700/80 dark:text-red-300/80 mt-2">
                Depois de resolver, use <strong>"Retomar"</strong> — a campanha continua de onde parou.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Failed errors callout — agrupado por motivo */}
      {failedCount > 0 && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 overflow-hidden">
          <div className="flex items-start gap-3 p-4 border-b border-destructive/20">
            <WarningCircle size={18} className="text-destructive flex-shrink-0 mt-0.5" weight="fill" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-destructive">
                {failedCount} envio{failedCount !== 1 ? 's' : ''} falharam — agrupados por motivo abaixo
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                Cada categoria tem uma dica de como resolver. Após corrigir, use "Reenviar falhas".
              </p>
            </div>
          </div>
          <div className="divide-y divide-destructive/15">
            {failedKindsSorted.map(([kind, count]) => {
              const meta = getErrorMeta(kind as RecipientErrorKind)
              const tone = TONE_CLASSES[meta.tone]
              const leadIds = failedRecipients
                .filter(r => r.error_kind === kind)
                .map(r => r.lead_id)
                .filter((id): id is string => id !== null)
              return (
                <div key={kind} className="flex items-start gap-3 px-4 py-3">
                  <div className={`w-8 h-8 rounded-lg ${tone.bg} ${tone.text} border ${tone.border} flex items-center justify-center flex-shrink-0`}>
                    <meta.Icon size={15} weight="fill" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className={`text-sm font-semibold ${tone.text}`}>{meta.fullLabel}</p>
                      <span className={`text-[11px] font-bold px-1.5 py-0.5 rounded-md ${tone.bg} ${tone.text} border ${tone.border}`}>
                        {count}×
                      </span>
                    </div>
                    {meta.actionHint && (
                      <p className="text-xs text-muted-foreground mt-0.5">{meta.actionHint}</p>
                    )}
                  </div>
                  {PERMANENT_ERROR_KINDS.has(kind as RecipientErrorKind) && leadIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => tagForReviewMutation.mutate(leadIds)}
                      disabled={tagForReviewMutation.isPending}
                      className="text-xs font-medium text-brand-blue hover:underline disabled:opacity-50 flex-shrink-0 whitespace-nowrap print:hidden"
                    >
                      Marcar {leadIds.length} lead{leadIds.length !== 1 ? 's' : ''} para revisão
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {tagPerformance.length > 0 && (
        <div className="rounded-xl border bg-card overflow-hidden">
          <div className="flex items-start gap-3 p-4 border-b">
            <Tag size={18} className="text-brand-blue flex-shrink-0 mt-0.5" weight="fill" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium">Desempenho por tag</p>
              <p className="text-xs text-muted-foreground mt-0.5">
                Taxa de entrega e engajamento dos destinatários, agrupados pela tag do lead.
              </p>
            </div>
          </div>
          <div className="divide-y">
            {tagPerformance.map(row => (
              <div key={row.tag} className="flex items-center gap-3 px-4 py-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-semibold">{row.tag}</span>
                    <span className="text-[11px] font-bold px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground">
                      {row.total}×
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {Math.round(row.deliveryRate * 100)}% entregues
                    {row.engagementRate !== null && (
                      <> · {Math.round(row.engagementRate * 100)}% {campaign?.channel === 'whatsapp' ? 'responderam' : 'abriram/clicaram'}</>
                    )}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Recipients table */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-5 pt-4 pb-3 border-b">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <h3 className="text-base font-semibold">Destinatários</h3>

            <div className="flex items-center gap-2 print:hidden">
              {/* Search */}
              <div className="relative">
                <MagnifyingGlass size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                <input
                  type="text"
                  placeholder="Buscar..."
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  className="pl-8 pr-3 py-1.5 text-sm border border-input rounded-xl bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 w-48"
                />
              </div>

              <button
                type="button"
                onClick={handleExportCsv}
                disabled={!recipients || recipients.length === 0}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-input rounded-xl bg-background hover:bg-muted transition-colors disabled:opacity-50 flex-shrink-0"
              >
                <DownloadSimple size={14} />
                Exportar CSV
              </button>
            </div>
          </div>

          {/* Filter tabs */}
          <div className="flex gap-1 mt-3 print:hidden">
            {(['todos', 'enviado', 'falhou', 'pendente'] as FilterTab[]).map(tab => (
              <button
                key={tab}
                onClick={() => setFilter(tab)}
                className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
                  filter === tab
                    ? 'bg-foreground text-background'
                    : 'text-muted-foreground hover:text-foreground hover:bg-muted'
                }`}
              >
                {tab === 'todos' ? 'Todos' : tab === 'enviado' ? 'Enviados' : tab === 'falhou' ? 'Falhas' : 'Pendentes'}
                {tab !== 'todos' && (
                  <span className="ml-1 opacity-60">
                    ({tableRecipients.filter(r =>
                      tab === 'pendente'
                        ? r.status === 'pendente' || r.status === 'processando'
                        : r.status === tab
                    ).length})
                  </span>
                )}
              </button>
            ))}
          </div>

          {filter === 'falhou' && failedKindsSorted.length > 1 && (
            <div className="mt-2">
              <select
                value={errorKindFilter}
                onChange={e => setErrorKindFilter(e.target.value)}
                className="text-xs border border-input rounded-lg px-2 py-1 bg-background"
              >
                <option value="todos">Todos os tipos de erro</option>
                {failedKindsSorted.map(([kind, count]) => (
                  <option key={kind} value={kind}>
                    {getErrorMeta(kind as RecipientErrorKind).label} ({count})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div>
          {loadingRecipients ? (
            <div className="p-8 text-center">
              <div className="w-6 h-6 border-2 border-brand-blue border-t-transparent rounded-full animate-spin mx-auto" />
            </div>
          ) : filteredRecipients.length === 0 ? (
            <div className="p-8 text-center text-sm text-muted-foreground">
              {search ? 'Nenhum resultado encontrado.' : 'Nenhum destinatário.'}
            </div>
          ) : (
            <div className="divide-y">
              {filteredRecipients.map(r => {
                const rs = recipientStatusConfig[r.status]
                const isExpanded = expandedRecipientId === r.id
                const groupInfo = r.recipient_type === 'wa_group' ? waGroupByJid.get(r.group_jid ?? '') : undefined
                const hasDetails = r.retry_count > 0 || !!r.attempted_at || !!r.claimed_at || !!r.retry_after || !!r.replied_at
                return (
                  <div key={r.id} className="px-5 py-3">
                    <div className="flex items-start gap-3">
                      {/* Channel icon (ou foto do grupo, quando disponível) */}
                      {r.recipient_type === 'wa_group' && groupInfo?.picture_url ? (
                        <img
                          src={groupInfo.picture_url}
                          alt=""
                          loading="lazy"
                          className="w-8 h-8 rounded-lg object-cover flex-shrink-0"
                        />
                      ) : (
                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${
                          r.recipient_type === 'wa_group' ? 'bg-purple-100 dark:bg-purple-950/40' : isEmail ? 'bg-brand-blue/10' : 'bg-green-100 dark:bg-green-950/40'
                        }`}>
                          {r.recipient_type === 'wa_group'
                            ? <ChatsCircle size={14} className="text-purple-600" />
                            : isEmail
                              ? <EnvelopeSimple size={14} className="text-brand-blue" />
                              : <WhatsappLogo size={14} className="text-green-600" />
                          }
                        </div>
                      )}

                      {/* Info */}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-medium truncate">
                            {r.recipient_type === 'wa_group' ? (r.group_name ?? 'Grupo sem nome') : (r.leads?.name ?? 'Lead desconhecido')}
                          </p>
                          <span className={`flex items-center gap-1 text-xs ${rs.color}`}>
                            {rs.icon} {rs.label}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground truncate">
                          {r.recipient_type === 'wa_group'
                            ? [
                                'Grupo de WhatsApp',
                                groupInfo?.participant_count != null ? `${groupInfo.participant_count} participantes` : null,
                                groupInfo?.is_announce ? 'só admins postam' : null,
                              ].filter(Boolean).join(' · ')
                            : isEmail ? (r.leads?.email ?? 'Sem email') : (r.leads?.phone ?? 'Sem telefone')}
                        </p>
                        {r.sent_at && (
                          <p className="text-[10px] text-muted-foreground mt-0.5">
                            Enviado em {new Date(r.sent_at).toLocaleString('pt-BR')}
                          </p>
                        )}
                        {r.status === 'falhou' && (
                          (() => {
                            const meta = getErrorMeta(r.error_kind as RecipientErrorKind)
                            const tone = TONE_CLASSES[meta.tone]
                            return (
                              <div className={`mt-1.5 px-2 py-1.5 rounded-md ${tone.bg} border ${tone.border} flex items-start gap-2`}>
                                <meta.Icon size={12} weight="fill" className={`${tone.text} flex-shrink-0 mt-0.5`} />
                                <div className="flex-1 min-w-0">
                                  <p className={`text-[11px] font-semibold ${tone.text}`}>{meta.label}</p>
                                  {r.error_msg && (
                                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                                      {r.error_msg}
                                    </p>
                                  )}
                                </div>
                              </div>
                            )
                          })()
                        )}
                      </div>

                      {/* Toggle de detalhes */}
                      <button
                        type="button"
                        onClick={() => setExpandedRecipientId(isExpanded ? null : r.id)}
                        aria-expanded={isExpanded}
                        aria-controls={`recipient-details-${r.id}`}
                        className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors flex-shrink-0 px-1.5 py-1 rounded-md hover:bg-muted print:hidden"
                      >
                        Detalhes {isExpanded ? <CaretUp size={12} /> : <CaretDown size={12} />}
                      </button>
                    </div>

                    <div id={`recipient-details-${r.id}`} className={`mt-2 ml-11 rounded-lg bg-muted/40 border px-3 py-2 space-y-1 ${isExpanded ? '' : 'hidden'}`}>
                      {!hasDetails ? (
                        <p className="text-[11px] text-muted-foreground">Nenhum detalhe adicional para este destinatário.</p>
                      ) : (
                        <>
                          <p className="text-[11px] text-muted-foreground">
                            Tentativas: <strong className="text-foreground">{r.retry_count}</strong>
                          </p>
                          {r.claimed_at && (
                            <p className="text-[11px] text-muted-foreground">
                              Em processamento desde: {new Date(r.claimed_at).toLocaleString('pt-BR')}
                            </p>
                          )}
                          {r.attempted_at && (
                            <p className="text-[11px] text-muted-foreground">
                              Última tentativa: {new Date(r.attempted_at).toLocaleString('pt-BR')}
                            </p>
                          )}
                          {r.retry_after && (
                            <p className="text-[11px] text-muted-foreground">
                              Próxima nova tentativa em: {new Date(r.retry_after).toLocaleString('pt-BR')}
                            </p>
                          )}
                          {r.replied_at && (
                            <p className="text-[11px] text-green-600 dark:text-green-400 font-medium">
                              Respondeu em: {new Date(r.replied_at).toLocaleString('pt-BR')}
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* Body + media preview.
          Achado real (HIGH, revisão do commit 1a9c9d5): campaign.body_text pode
          estar preenchido com texto obsoleto/pré-template mesmo quando a
          campanha tem whatsapp_template_id vinculado -- bug do wizard
          (CampaignCreateModal.tsx nunca zerava body_text ao entrar em modo
          template), corrigido na mesma revisão, mas campanhas já existentes em
          produção, criadas antes desse fix, podem ter as duas colunas
          preenchidas com textos DIFERENTES. Nesse caso o bloco "Template
          vinculado" acima já é a fonte de verdade do texto real enviado --
          mostrar body_text aqui também exibiria um segundo texto, diferente,
          como se ambos tivessem sido enviados. Mídia não é afetada pelo bug
          (pode coexistir com um template) e continua exibida normalmente. */}
      {(Boolean(campaign.media_url) || (freePreviewMessage && !campaign.whatsapp_template_id) || (campaign.message_mode === 'combined' && templatePreviewMessage)) && (
        <div className="bg-card border rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b">
            <h3 className="text-base font-semibold">Mensagem enviada</h3>
          </div>
          <div className="p-5 space-y-4">

            {/* Media preview */}
            {campaign.media_url && (() => {
              const url = campaign.media_url!
              const type = campaign.media_type ?? 'document'
              const filename = decodeURIComponent(url.split('/').pop()?.split('?')[0] ?? 'arquivo')

              if (type === 'image') {
                return (
                  <div className="rounded-xl overflow-hidden border bg-muted/20 inline-block max-w-sm">
                    <img
                      src={url}
                      alt="Mídia da campanha"
                      loading="lazy"
                      className="w-full object-cover max-h-72"
                    />
                    <div className="px-3 py-2 flex items-center justify-between border-t">
                      <span className="text-xs text-muted-foreground truncate max-w-[200px]">{filename}</span>
                      <a
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-1 text-xs text-brand-blue hover:underline font-medium flex-shrink-0 ml-2"
                      >
                        <DownloadSimple size={12} weight="bold" /> Baixar
                      </a>
                    </div>
                  </div>
                )
              }

              if (type === 'video') {
                return (
                  <div className="rounded-xl overflow-hidden border bg-black max-w-sm">
                    <video
                      src={url}
                      controls
                      className="w-full max-h-64 object-contain"
                    />
                    <div className="px-3 py-2 flex items-center justify-between bg-muted/20">
                      <div className="flex items-center gap-2 min-w-0">
                        <VideoCamera size={14} className="text-brand-blue flex-shrink-0" weight="fill" />
                        <span className="text-xs text-muted-foreground truncate">{filename}</span>
                      </div>
                      <a
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-1 text-xs text-brand-blue hover:underline font-medium flex-shrink-0 ml-2"
                      >
                        <DownloadSimple size={12} weight="bold" /> Baixar
                      </a>
                    </div>
                  </div>
                )
              }

              // document / pdf
              const ext = filename.split('.').pop()?.toUpperCase() ?? 'DOC'
              return (
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-3 px-4 py-3 rounded-xl border bg-muted/20 hover:bg-muted/40 transition-colors group max-w-sm w-full"
                >
                  <div className="w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0 bg-brand-blue/10">
                    <FileText size={20} className="text-brand-blue" weight="fill" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate group-hover:text-brand-blue transition-colors">
                      {filename}
                    </p>
                    <p className="text-[11px] text-muted-foreground">{ext} · Clique para abrir</p>
                  </div>
                  <DownloadSimple size={16} className="text-muted-foreground group-hover:text-brand-blue transition-colors flex-shrink-0" weight="bold" />
                </a>
              )
            })()}

            {/* Bloco 9 (Fase 3, Task 3): preview real no lugar do <pre> cru.
                Em modo 'combined' mostra abas Livre/Template (mesmo padrão de
                CampaignCreateModal.tsx:5114-5154, abas + PhoneFrame único
                alternando a mensagem exibida). Fora do modo combinado, o
                gate `!campaign.whatsapp_template_id` é o mesmo já usado antes
                deste bloco (achado HIGH, revisão do commit 1a9c9d5) --
                divergência do plano: não repete templatePreviewMessage aqui
                em modo 'template' puro, porque a seção "Template vinculado"
                logo acima (Task 3, Passo 3) já mostra esse mesmo preview;
                mostrar de novo aqui seria duplicar a mesma bolha na mesma
                página. */}
            {campaign.message_mode === 'combined' && templatePreviewMessage ? (
              <div>
                <div className="flex gap-1 p-1 bg-muted/30 rounded-lg w-fit mb-3">
                  <button
                    type="button"
                    onClick={() => setSentMessageTab('free')}
                    className={[
                      'py-1.5 px-3 rounded-md text-xs font-semibold transition-all',
                      sentMessageTab === 'free' ? 'bg-card shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground',
                    ].join(' ')}
                  >
                    Mensagem livre
                  </button>
                  <button
                    type="button"
                    onClick={() => setSentMessageTab('template')}
                    className={[
                      'py-1.5 px-3 rounded-md text-xs font-semibold transition-all',
                      sentMessageTab === 'template' ? 'bg-card shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground',
                    ].join(' ')}
                  >
                    Template
                  </button>
                </div>
                <PhoneFrame>
                  <MessagePreview message={sentMessageTab === 'template' ? templatePreviewMessage : (freePreviewMessage ?? templatePreviewMessage)} />
                </PhoneFrame>
              </div>
            ) : (
              freePreviewMessage && !campaign.whatsapp_template_id && (
                <PhoneFrame>
                  <MessagePreview message={freePreviewMessage} />
                </PhoneFrame>
              )
            )}
          </div>
        </div>
      )}
    </div>
  )
}
