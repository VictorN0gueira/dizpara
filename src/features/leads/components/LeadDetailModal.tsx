import { useState, useEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  X, Phone, EnvelopeSimple, Globe, MapPin, Star, Tag,
  WhatsappLogo, PencilSimple, CircleNotch,
  CaretRight, MegaphoneSimple, FloppyDisk, CalendarBlank,
  UserPlus, UsersThree, CheckCircle,
  Eye, CursorClick, GoogleLogo, FileCsv, Code,
  ProhibitInset, ArrowCounterClockwise,
  FileText, Buildings, IdentificationCard, Sparkle, Prohibit, Robot,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { invalidateLeads, invalidateSmartLists } from '@/shared/lib/invalidate'
import { isBrazilianMobile, toWaNumber } from '@/shared/lib/phone'
import { safeHttpUrl } from '@/shared/lib/safeUrl'
import { rdapLookup, pickAutoApply, type FoundEmail } from '@/shared/lib/rdap'
import { Button } from '@/shared/ui/button'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import { GroupIcon } from '@/features/leads/LeadGroups'
import { AiNoteCard } from './AiNoteCard'
import { LeadSiteEnrichment } from './LeadSiteEnrichment'
import { LeadScoreBadge } from './LeadScoreBadge'
import { MemberAvatar } from '@/shared/ui/MemberAvatar'
import { CustomSelect } from '@/shared/ui/custom-select'
import { scoreTier, TIER_META, factorLabel, factorEmoji } from '@/shared/lib/leadScoring'
import { canUseAiQualify } from '@/shared/lib/planFeatures'
import { useOrg } from '@/app/providers/OrgContext'
import { useAuth } from '@/app/providers/AuthContext'
import { useTeamMembers } from '@/shared/hooks/useTeamMembers'
import { useLeadWhatsappIdentity } from '@/shared/hooks/useLeadWhatsappIdentity'
import { AI_TAG_META } from '@/features/pipeline/components/LeadCardParts'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/shared/ui/dialog'
import type { DbLead } from '@/shared/types/database'
import { getStatusConfig, type PipelineStageLookup } from '@/shared/lib/leadStatusConfig'

const RECIPIENT_STATUS: Record<string, { label: string; cls: string }> = {
  pendente: { label: 'Pendente', cls: 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400' },
  enviado:  { label: 'Enviado',  cls: 'bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-400' },
  falhou:   { label: 'Falhou',   cls: 'bg-red-100 text-destructive dark:bg-red-950/40' },
  abriu:    { label: 'Abriu',    cls: 'bg-brand-blue/15 text-brand-blue' },
  clicou:   { label: 'Clicou',   cls: 'bg-brand-cyan/15 text-brand-cyan' },
}

interface CampaignRow {
  status: string
  created_at: string
  sent_at: string | null
  campaigns: { id: string; name: string; channel: string } | null
}
interface GroupRow {
  added_at: string
  lead_groups: { id: string; name: string; color: string; icon: string } | null
}

interface TimelineEvent {
  id: string
  date: Date
  iconEl: React.ReactNode
  iconBg: string
  title: string
  subtitle?: string
}

// Ícone animado da IA — blob com o gradiente da marca (mesmo bg-gradient-brand
// do tailwind.config.ts) morfando de forma continuamente, com um brilho
// (sparkle) girando no centro pra deixar claro que é IA mesmo em tamanho
// pequeno. Aprovado via brainstorming visual em 2026-07-27.
function AiNotesIcon({ size = 30 }: { size?: number }) {
  const sparkleSize = Math.round(size * 0.46)
  return (
    <div style={{ width: size, height: size, position: 'relative', flexShrink: 0 }}>
      <div
        style={{
          position: 'absolute',
          width: size,
          height: size,
          background: 'linear-gradient(135deg, #0A0A93 0%, #008BFE 50%, #09C0E0 100%)',
          filter: 'drop-shadow(0 0 8px rgba(0,139,254,0.55))',
          animation: 'ai-blob-morph 4s ease-in-out infinite, ai-blob-pulse 2.4s ease-in-out infinite',
        }}
      />
      <svg
        width={sparkleSize}
        height={sparkleSize}
        viewBox="0 0 24 24"
        fill="none"
        style={{
          position: 'relative',
          zIndex: 2,
          margin: (size - sparkleSize) / 2,
          animation: 'ai-sparkle-twinkle 2.4s ease-in-out infinite',
        }}
      >
        <path d="M12 2 L14 9 L21 11 L14 13 L12 20 L10 13 L3 11 L10 9 Z" fill="white" />
      </svg>
      <style>{`
        @keyframes ai-blob-morph {
          0%, 100% { border-radius: 42% 58% 65% 35% / 45% 45% 55% 55%; }
          25% { border-radius: 60% 40% 40% 60% / 60% 40% 60% 40%; }
          50% { border-radius: 35% 65% 55% 45% / 55% 45% 35% 65%; }
          75% { border-radius: 55% 45% 35% 65% / 40% 60% 40% 60%; }
        }
        @keyframes ai-blob-pulse { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.1); } }
        @keyframes ai-sparkle-twinkle {
          0%, 100% { opacity: .85; transform: scale(1) rotate(0deg); }
          50% { opacity: 1; transform: scale(1.15) rotate(8deg); }
        }
      `}</style>
    </div>
  )
}

function Section({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <p className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">
        {title}{count !== undefined && <span className="ml-1 text-muted-foreground/60">({count})</span>}
      </p>
      {children}
    </div>
  )
}

export function LeadDetailModal({ lead, stages, onClose, onEdit }: {
  lead: DbLead
  /** Estágios ativos da org (migration 546) -- resolve o label real de um
   * estágio customizado em getStatusConfig; sem isso cai no slug cru. */
  stages?: PipelineStageLookup[]
  onClose: () => void
  onEdit: () => void
}) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { isAdmin, org } = useOrg()
  const { user } = useAuth()
  const { data: teamMembers = [] } = useTeamMembers()

  // Fase 9 da auditoria: lead.is_favorite é uma coluna morta desde a migration
  // 152 (favoritos moveram pra lead_favorites, per-usuário). O modal pode abrir
  // com um `lead` vindo do Pipeline/outras telas que nunca atualizam essa
  // coluna — a fonte real é este mesmo cache que o toggle abaixo já usa.
  const { data: userFavData } = useQuery<{ leadId: string; createdAt: string }[]>({
    queryKey: ['user-lead-favorites', user?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('lead_favorites')
        .select('lead_id, created_at')
        .order('created_at', { ascending: false })
      if (error) throw error
      return ((data as { lead_id: string; created_at: string }[] | null) ?? []).map(r => ({ leadId: r.lead_id, createdAt: r.created_at }))
    },
    staleTime: 30_000,
    enabled: !!user?.id,
  })
  const isFavorited = userFavData?.some(f => f.leadId === lead.id) ?? false
  const [localAssignedTo, setLocalAssignedTo] = useState<string | null>(lead.assigned_to ?? null)
  const [imgFailed, setImgFailed] = useState(false)
  const initial = lead.name.trim().charAt(0).toUpperCase()

  // Sincroniza localAssignedTo quando o lead muda (abre modal diferente) ou
  // quando assigned_to é atualizado via realtime por outro usuário
  useEffect(() => { setLocalAssignedTo(lead.assigned_to ?? null) }, [lead.id, lead.assigned_to])
  const st = getStatusConfig(lead.status, stages)

  // Notas (bonus migration 039): editavel inline, salva no blur ou via botao.
  const [notes, setNotes] = useState(lead.notes ?? '')
  const [notesDirty, setNotesDirty] = useState(false)
  // Troca de lead: sempre resincroniza (abrindo um lead diferente).
  useEffect(() => { setNotes(lead.notes ?? ''); setNotesDirty(false) }, [lead.id])
  // Fase 26.11: NÃO resincroniza quando só lead.notes muda com o modal aberto
  // no MESMO lead (ex.: uma automação grava em leads.notes via Realtime
  // enquanto o usuário está digitando) — isso apagava o texto sendo digitado
  // antes de salvar. Só ressincroniza se o campo ainda não foi tocado.
  useEffect(() => { if (!notesDirty) setNotes(lead.notes ?? '') }, [lead.notes, notesDirty])

  const notesRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = notesRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [notes])

  // Fecha no Escape
  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [onClose])

  const saveNotesMutation = useMutation({
    mutationFn: async () => {
      const trimmed = notes.trim()
      const { error } = await supabase
        .from('leads')
        .update({ notes: trimmed || null })
        .eq('id', lead.id)
      if (error) throw error
    },
    onSuccess: () => {
      setNotesDirty(false)
      toast.success('Nota salva')
      invalidateLeads(qc)
      invalidateSmartLists(qc)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // Toggle favorito direto no modal (mesmo RPC do card).
  // Otimismo + invalidacao com predicate (mesmo padrao do toggle do card —
  // evita o bug de queries com shape diferente serem atacadas pelo updater).
  const isLeadsListQueryKey = (key: readonly unknown[]) =>
    Array.isArray(key) && key[0] === 'leads' && key.length > 2

  const toggleFavMutation = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc('toggle_lead_favorite', { p_lead_id: lead.id })
      if (error) throw error
      return data as boolean
    },
    onMutate: async () => {
      // A lista deriva is_favorite do cache ['user-lead-favorites'] via userFavSet.
      // Atualizar só o cache ['leads'] não afeta o que o useMemo renderiza.
      // Espelhamos exatamente o que o toggleFavMutation de Leads.tsx faz.
      await qc.cancelQueries({ queryKey: ['user-lead-favorites', user?.id] })

      const prevFavs = qc.getQueryData<{ leadId: string; createdAt: string }[]>(['user-lead-favorites', user?.id]) ?? []
      const wasFav = prevFavs.some(f => f.leadId === lead.id)

      if (wasFav) {
        qc.setQueryData(['user-lead-favorites', user?.id], prevFavs.filter(f => f.leadId !== lead.id))
      } else {
        qc.setQueryData(['user-lead-favorites', user?.id], [{ leadId: lead.id, createdAt: new Date().toISOString() }, ...prevFavs])
      }

      return { prevFavs }
    },
    onSuccess: (newState) => {
      toast.success(newState ? 'Adicionado aos favoritos' : 'Removido dos favoritos')
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prevFavs !== undefined) {
        qc.setQueryData(['user-lead-favorites', user?.id], ctx.prevFavs)
      }
      toast.error('Erro ao atualizar favorito')
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['user-lead-favorites', user?.id] })
      qc.invalidateQueries({ predicate: q => isLeadsListQueryKey(q.queryKey) })
      qc.invalidateQueries({ queryKey: ['dashboard-top-favorites'] })
    },
  })

  // Se o lead veio de um formulário, buscar o nome do formulário para exibir
  const formId = lead.source === 'form' && lead.source_id
    ? (lead.source_id.match(/^form_([0-9a-f-]{36})_/) ?? [])[1] ?? null
    : null

  const { data: captureFormTitle } = useQuery<string | null>({
    queryKey: ['capture-form-title', formId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('capture_forms')
        .select('title')
        .eq('id', formId!)
        .maybeSingle()
      if (error) throw error
      return (data as { title: string } | null)?.title ?? null
    },
    enabled: !!formId,
    staleTime: 5 * 60_000,
  })

  const { confirm, dialog: reactivateConfirmDialog } = useAlertDialog()

  const resubscribeMutation = useMutation({
    mutationFn: async (channel: 'email' | 'whatsapp') => {
      // unsubscribed_at/unsubscribed_reason são colunas compartilhadas pelos dois
      // canais (migration 044). Só zeramos o rastro de opt-out quando o OUTRO
      // canal também não estiver mais bloqueado — senão perdemos a prova
      // documental do opt-out ainda ativo no outro canal.
      const otherChannelStillBlocked = channel === 'email' ? lead.unsubscribed_whatsapp : lead.unsubscribed_email
      const update = channel === 'email'
        ? {
            unsubscribed_email: false,
            ...(otherChannelStillBlocked ? {} : { unsubscribed_at: null, unsubscribed_reason: null }),
          }
        : {
            unsubscribed_whatsapp: false,
            ...(otherChannelStillBlocked ? {} : { unsubscribed_at: null, unsubscribed_reason: null }),
          }
      const { error } = await supabase.from('leads').update(update).eq('id', lead.id)
      if (error) throw error
    },
    onSuccess: (_d, channel) => {
      toast.success(`Lead reativado para ${channel === 'email' ? 'e-mail' : 'WhatsApp'}`)
      invalidateLeads(qc)
      invalidateSmartLists(qc)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // ── CNPJ Enrichment ───────────────────────────────────────────────────────
  const [enrichingCnpj, setEnrichingCnpj] = useState(false)

  async function handleEnrichCnpj() {
    if (!lead.cnpj) return
    setEnrichingCnpj(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/enrich-lead-cnpj`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${session?.access_token ?? ''}`,
            'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
          },
          body: JSON.stringify({ lead_id: lead.id, cnpj: lead.cnpj }),
        },
      )
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? 'Erro ao consultar CNPJ')
      toast.success('Dados da empresa atualizados!')
      invalidateLeads(qc)
      invalidateSmartLists(qc)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao consultar CNPJ')
    } finally {
      setEnrichingCnpj(false)
    }
  }

  // ── Ações individuais (Fase 4 do plano) — mesma capacidade das ações em
  // massa de Leads.tsx, mas pra 1 lead só, chamada de dentro do card, sem
  // precisar selecionar e abrir a barra de ações em massa pra um lead único.
  const [findingEmail, setFindingEmail] = useState(false)
  const [emailCandidates, setEmailCandidates] = useState<FoundEmail[] | null>(null)

  async function handleFindEmail() {
    if (!lead.website || lead.email) return
    setFindingEmail(true)
    try {
      const result = await rdapLookup(lead.website)
      if (!result.supported || result.emails.length === 0) {
        toast.info(result.reason ?? 'Nenhum e-mail encontrado pra este domínio.')
        return
      }
      const auto = pickAutoApply(result.emails)
      if (auto) {
        const { error } = await supabase.from('leads').update({ email: auto.address, email_source: 'rdap' }).eq('id', lead.id).is('email', null)
        if (error) throw error
        toast.success(`E-mail encontrado: ${auto.address}`)
        invalidateLeads(qc)
      } else {
        setEmailCandidates(result.emails)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao buscar e-mail')
    } finally {
      setFindingEmail(false)
    }
  }

  async function applyEmailCandidate(address: string) {
    const { error } = await supabase.from('leads').update({ email: address, email_source: 'rdap' }).eq('id', lead.id).is('email', null)
    setEmailCandidates(null)
    if (error) { toast.error('Erro ao aplicar e-mail'); return }
    toast.success(`E-mail aplicado: ${address}`)
    invalidateLeads(qc)
  }

  const { data: connectedWaInstance } = useQuery<{ id: string } | null>({
    queryKey: ['lead-connected-wa-instance', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase.from('whatsapp_instances').select('id').eq('org_id', org!.id).eq('status', 'connected').limit(1).maybeSingle()
      if (error) throw error
      return data as { id: string } | null
    },
    enabled: !!org?.id,
    staleTime: 30_000,
  })
  const [validatingWa, setValidatingWa] = useState(false)

  async function handleValidateWhatsapp() {
    if (!lead.phone) return
    if (!connectedWaInstance) { toast.error('Nenhuma instância de WhatsApp conectada. Conecte em Conexões.'); return }
    setValidatingWa(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/validate-whatsapp-numbers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token ?? ''}` },
        body: JSON.stringify({ instance_id: connectedWaInstance.id, lead_ids: [lead.id] }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok || json?.error === 'validation_unavailable') {
        toast.error(json?.error ? 'Validação de WhatsApp indisponível no momento.' : 'Erro ao validar WhatsApp')
        return
      }
      toast.success((json?.valid ?? 0) > 0 ? 'WhatsApp válido!' : 'Sem WhatsApp ativo neste número.')
      invalidateLeads(qc)
    } catch {
      toast.error('Erro ao validar WhatsApp')
    } finally {
      setValidatingWa(false)
    }
  }

  interface AiQuota { count: number; limit: number; plan: string; resets_in: number }
  const [qualifyOneConfirm, setQualifyOneConfirm] = useState<AiQuota | null>(null)
  const [qualifyingOne, setQualifyingOne] = useState(false)

  async function openQualifyOneConfirm() {
    const { data, error } = await supabase.rpc('get_my_ai_quota' as never)
    if (error || !data) { toast.error('Não foi possível verificar a cota de IA.'); return }
    setQualifyOneConfirm(data as AiQuota)
  }

  async function runQualifyOne() {
    setQualifyOneConfirm(null)
    setQualifyingOne(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/qualify-leads-manual`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token ?? ''}` },
        body: JSON.stringify({ lead_ids: [lead.id] }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(json?.error ?? 'Erro ao qualificar lead'); return }
      // Achado urgente (2026-08-03): quando a cota é recusada (org sem a
      // feature no plano, ou cota semanal esgotada), o backend interrompe o
      // loop ANTES de processar qualquer lead — `results` vem vazio. O código
      // antigo tratava `result` undefined como "perfil neutro", mostrando um
      // toast de sucesso falso pra uma ação que na verdade não rodou.
      if (json.quota_exhausted) {
        if (json.quota_error_reason === 'plan_not_allowed') {
          toast.error('Seu plano não inclui qualificação por IA — atualize o plano para usar esse recurso.')
        } else {
          toast.error('Cota semanal de IA esgotada — esta ação não foi executada.')
        }
        return
      }
      const result = json.results?.[0]
      if (result?.error === 'dados_insuficientes') {
        toast.info('Este lead não tem dado suficiente pra classificar — cota não foi consumida.')
      } else if (result?.tag) {
        toast.success('Lead classificado — veja a tag e a nota adicionadas.')
        invalidateLeads(qc)
      } else {
        toast.info('Perfil ficou neutro — sem sinal forte o bastante pra taguear.')
      }
    } catch {
      toast.error('Erro ao qualificar lead')
    } finally {
      setQualifyingOne(false)
    }
  }

  const { data: campaigns = [], isLoading: loadingCampaigns } = useQuery<CampaignRow[]>({
    queryKey: ['lead-campaigns', lead.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaign_recipients')
        .select('status, created_at, sent_at, campaigns(id, name, channel)')
        .eq('lead_id', lead.id)
        .order('created_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as unknown as CampaignRow[]
    },
    staleTime: 5 * 60_000,
  })

  // Fase 2.4 — thread read-only de respostas de WhatsApp. Só leitura: não há
  // campo de digitação aqui de propósito (responder é sempre fora, via
  // wa.me), pra não transformar o DizPara em um chat.
  interface WhatsAppMessageRow {
    id: string
    direction: 'inbound' | 'outbound'
    body: string
    sent_at: string
  }
  // Fase 26.11: histórico travado em 20 mensagens sem paginação nem
  // contagem podia esconder a mensagem de STOP original de leads com
  // muita conversa. waMessagesLimit cresce sob demanda ("Carregar mais").
  const [waMessagesLimit, setWaMessagesLimit] = useState(20)
  useEffect(() => { setWaMessagesLimit(20) }, [lead.id])
  // BSUID: contato que ocultou o telefone (usuário com username) não tem `lead.phone`,
  // mas tem identidade -- o histórico da conversa e o @username aparecem por ela.
  const { data: waIdentity } = useLeadWhatsappIdentity(lead.id)
  const hasWaConversation = !!lead.phone || !!waIdentity?.hasIdentity
  const { data: waMessages = [], isLoading: loadingWaMessages } = useQuery<WhatsAppMessageRow[]>({
    queryKey: ['lead-whatsapp-messages', lead.id, waMessagesLimit],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('whatsapp_messages')
        .select('id, direction, body, sent_at')
        .eq('lead_id', lead.id)
        .order('sent_at', { ascending: false })
        .limit(waMessagesLimit)
      if (error) throw error
      return (data ?? []) as WhatsAppMessageRow[]
    },
    enabled: hasWaConversation,
    staleTime: 60_000,
  })

  // Confirma o sinal de pausa/sinalização como opt-out de verdade, ou descarta
  // como engano — os dois lados do "revisar" que a detecção determinística
  // (Fase 2.4) não decide sozinha.
  const resolveContactSignalMutation = useMutation({
    mutationFn: async (action: 'confirm' | 'dismiss') => {
      const update = action === 'confirm'
        ? {
            unsubscribed_whatsapp: true,
            unsubscribed_at: new Date().toISOString(),
            unsubscribed_reason: 'opt_out' as const,
            contact_pause_at: null, contact_pause_reason: null,
            contact_flag_at: null, contact_flag_reason: null,
          }
        : {
            contact_pause_at: null, contact_pause_reason: null,
            contact_flag_at: null, contact_flag_reason: null,
          }
      const { error } = await supabase.from('leads').update(update).eq('id', lead.id)
      if (error) throw error
    },
    onSuccess: (_d, action) => {
      toast.success(action === 'confirm' ? 'Opt-out confirmado.' : 'Sinalização descartada.')
      invalidateLeads(qc)
      invalidateSmartLists(qc)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const { data: groups = [], isLoading: loadingGroups } = useQuery<GroupRow[]>({
    queryKey: ['lead-groups-of', lead.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('lead_group_members')
        .select('added_at, lead_groups(id, name, color, icon)')
        .eq('lead_id', lead.id)
        .order('added_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as unknown as GroupRow[]
    },
    staleTime: 5 * 60_000,
  })

  // ── Linha do Tempo: todos os eventos com timestamp real ──────────────────
  const timeline = useMemo<TimelineEvent[]>(() => {
    const events: TimelineEvent[] = []

    // Criação do lead
    const sourceIcon = lead.source === 'google_maps'
      ? <GoogleLogo size={10} weight="fill" />
      : lead.source === 'csv'
        ? <FileCsv size={10} weight="fill" />
        : lead.source === 'form'
          ? <FileText size={10} weight="fill" />
          : lead.source === 'api'
            ? <Code size={10} weight="fill" />
            : <UserPlus size={10} weight="fill" />
    const sourceLabel = lead.source === 'google_maps' ? 'Via Google Maps'
      : lead.source === 'csv' ? 'Importado via CSV'
      : lead.source === 'api' ? 'Criado via API'
      : lead.source === 'form'
        ? captureFormTitle ? `Via formulário: ${captureFormTitle}` : 'Via formulário de captura'
        : 'Cadastrado manualmente'
    events.push({
      id: 'created',
      date: new Date(lead.created_at),
      iconEl: sourceIcon,
      iconBg: 'bg-brand-blue/15 text-brand-blue',
      title: 'Lead criado',
      subtitle: sourceLabel,
    })

    // Favorito
    if (lead.favorited_at) {
      events.push({
        id: 'fav',
        date: new Date(lead.favorited_at),
        iconEl: <Star size={10} weight="fill" />,
        iconBg: 'bg-amber-100 text-amber-500 dark:bg-amber-950/40 dark:text-amber-400',
        title: 'Marcado como favorito',
      })
    }

    // Campanhas: adição + envio
    for (const c of campaigns) {
      if (!c.campaigns) continue
      const isEmail = c.campaigns.channel === 'email'
      const campIcon = isEmail
        ? <EnvelopeSimple size={10} weight="fill" />
        : <WhatsappLogo size={10} weight="fill" />
      const campBg = isEmail
        ? 'bg-brand-blue/15 text-brand-blue'
        : 'bg-green-100 text-green-600 dark:bg-green-950/40 dark:text-green-400'

      events.push({
        id: `c-add-${c.campaigns.id}`,
        date: new Date(c.created_at),
        iconEl: campIcon,
        iconBg: campBg,
        title: `Adicionado à campanha`,
        subtitle: c.campaigns.name,
      })

      if (c.sent_at) {
        const statusLabel = c.status === 'abriu' ? 'Abriu o e-mail'
          : c.status === 'clicou' ? 'Clicou no link'
          : 'Mensagem enviada'
        const statusIcon = c.status === 'abriu'
          ? <Eye size={10} weight="fill" />
          : c.status === 'clicou'
            ? <CursorClick size={10} weight="fill" />
            : <CheckCircle size={10} weight="fill" />
        const statusBg = c.status === 'abriu'
          ? 'bg-cyan-100 text-brand-cyan dark:bg-cyan-950/40'
          : c.status === 'clicou'
            ? 'bg-purple-100 text-purple-600 dark:bg-purple-950/40 dark:text-purple-400'
            : 'bg-green-100 text-green-600 dark:bg-green-950/40 dark:text-green-400'
        events.push({
          id: `c-sent-${c.campaigns.id}`,
          date: new Date(c.sent_at),
          iconEl: statusIcon,
          iconBg: statusBg,
          title: statusLabel,
          subtitle: c.campaigns.name,
        })
      }
    }

    // Grupos
    for (const g of groups) {
      if (!g.lead_groups || !g.added_at) continue
      events.push({
        id: `g-${g.lead_groups.id}`,
        date: new Date(g.added_at),
        iconEl: <UsersThree size={10} weight="fill" />,
        iconBg: 'bg-muted text-muted-foreground',
        title: 'Adicionado ao grupo',
        subtitle: g.lead_groups.name,
      })
    }

    return events.sort((a, b) => b.date.getTime() - a.date.getTime())
  }, [lead, campaigns, groups])

  function go(path: string) { onClose(); navigate(path) }

  const contactRows: { icon: React.ReactNode; value: string; href?: string; waHref?: string; waValid?: boolean | null }[] = []
  if (lead.phone) contactRows.push({
    icon: <Phone size={14} />,
    value: lead.phone,
    href: `tel:${lead.phone}`,
    waHref: isBrazilianMobile(lead.phone) ? `https://wa.me/${toWaNumber(lead.phone)}` : undefined,
    waValid: lead.whatsapp_valid,
  })
  // @username do WhatsApp (só exibição: fora de CSV, API e webhooks -- decisão A5 do spec BSUID).
  if (waIdentity?.username) contactRows.push({ icon: <WhatsappLogo size={14} />, value: `@${waIdentity.username}` })
  if (lead.email) contactRows.push({ icon: <EnvelopeSimple size={14} />, value: lead.email, href: `mailto:${lead.email}` })
  // `website` é gravável por qualquer membro da org (RLS de leads) e o React 18 não bloqueia `javascript:` em href, então só http(s) vira link;
  // o resto aparece como texto puro. Mesma regra do `media_url` da campanha (safeUrl.ts).
  if (lead.website) contactRows.push({ icon: <Globe size={14} />, value: lead.website.replace(/^https?:\/\//, ''), href: safeHttpUrl(lead.website) ?? undefined })
  if (lead.address) contactRows.push({ icon: <MapPin size={14} />, value: lead.address })

  return createPortal(
    <>
    {reactivateConfirmDialog}
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-[calc(100%-2rem)] max-w-lg max-h-[90dvh] bg-card rounded-3xl shadow-2xl flex flex-col overflow-hidden animate-scale-in">

        {/* Hero */}
        <div className="flex-shrink-0 relative">
          <div className="h-24" style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }} />
          <button
            onClick={onClose}
            className="absolute top-4 right-4 p-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white transition-colors"
          >
            <X size={16} />
          </button>
          <div className="px-6 pb-4 -mt-12">
            <div className="w-24 h-24 rounded-2xl overflow-hidden ring-4 ring-card bg-muted shadow-lg">
              {lead.photo_url && !imgFailed ? (
                <img
                  src={lead.photo_url}
                  alt={lead.name}
                  loading="lazy"
                  className="w-full h-full object-cover"
                  onError={() => setImgFailed(true)}
                />
              ) : (
                <div className={`w-full h-full flex items-center justify-center text-3xl font-bold ${st.bg} ${st.text}`}>
                  {initial}
                </div>
              )}
            </div>
            <div className="flex items-start justify-between gap-3 mt-3">
              <div className="min-w-0">
                <h3 className="text-lg font-bold leading-tight truncate">{lead.name}</h3>
                <div className="flex items-center gap-2 mt-1 flex-wrap">
                  {lead.category && <span className="text-sm text-muted-foreground capitalize">{lead.category}</span>}
                  {lead.rating != null && (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-600">
                      <Star size={11} weight="fill" className="text-amber-400" />
                      {lead.rating.toFixed(1)}
                      {lead.review_count != null && ` (${lead.review_count})`}
                    </span>
                  )}
                  {lead.source === 'manual' && (
                    <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground font-medium">manual</span>
                  )}
                  {lead.business_status === 'CLOSED_PERMANENTLY' && (
                    <span
                      title="Google Maps marca este estabelecimento como fechado permanentemente"
                      className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md bg-red-100 dark:bg-red-950/40 text-red-600 dark:text-red-400 font-medium"
                    >
                      <Prohibit size={10} /> Fechado permanentemente
                    </span>
                  )}
                </div>
              </div>
              <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold flex-shrink-0 ${st.bg} ${st.text}`}>
                <span className={`w-1.5 h-1.5 rounded-full ${st.dot}`} />
                {st.label}
              </span>
            </div>
          </div>
        </div>

        {/* Conteúdo */}
        {/* min-h-0 é obrigatório aqui: um filho flex-1 sem isso não encolhe
            abaixo da altura do próprio conteúdo (default min-height: auto do
            flexbox), então o overflow-y-auto nunca era acionado de verdade e
            o card inteiro esticava pra caber tudo em vez de rolar por dentro. */}
        <div className="flex-1 min-h-0 overflow-y-auto px-6 pb-5 space-y-5">

          {/* Ações individuais (Fase 4 do plano) — mesmas ações disponíveis
              em massa na lista de Leads, aqui pra 1 lead só. */}
          {(lead.status !== 'descartado') && (
            <div className="flex flex-wrap gap-1.5">
              {!lead.email && lead.website && (
                <Button variant="outline" size="sm" className="h-7 text-xs" disabled={findingEmail} onClick={handleFindEmail}>
                  {findingEmail ? <CircleNotch size={13} className="animate-spin" /> : <EnvelopeSimple size={13} />}
                  {findingEmail ? 'Buscando…' : 'Buscar e-mail'}
                </Button>
              )}
              {lead.phone && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  disabled={validatingWa || !connectedWaInstance}
                  onClick={handleValidateWhatsapp}
                  title={connectedWaInstance ? 'Verifica se o número tem WhatsApp ativo' : 'Nenhuma instância de WhatsApp conectada'}
                >
                  {validatingWa ? <CircleNotch size={13} className="animate-spin" /> : <WhatsappLogo size={13} weight="fill" />}
                  {validatingWa ? 'Validando…' : 'Validar WhatsApp'}
                </Button>
              )}
              {org && canUseAiQualify(org.plan) && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  disabled={qualifyingOne}
                  onClick={openQualifyOneConfirm}
                  title="Qualifica o perfil deste lead por IA — consome cota semanal"
                >
                  {qualifyingOne ? <CircleNotch size={13} className="animate-spin" /> : <Robot size={13} weight="fill" />}
                  {qualifyingOne ? 'Qualificando…' : 'Qualificar por IA'}
                </Button>
              )}
            </div>
          )}

          {/* Score */}
          <Section title="Score do lead">
            {(() => {
              const tier = scoreTier(lead.lead_score)
              const meta = TIER_META[tier]
              const score = lead.lead_score
              const factors = lead.score_factors ?? []
              return (
                <div className={`rounded-xl border ${meta.border} ${meta.bg} p-3`}>
                  <div className="flex items-center gap-3">
                    <LeadScoreBadge score={score} size="lg" showLabel />
                    {score != null && (
                      <div className="flex-1 min-w-0">
                        <div className="h-2 bg-black/5 dark:bg-white/10 rounded-full overflow-hidden">
                          <div
                            className={`h-full ${meta.bar} rounded-full transition-all`}
                            style={{ width: `${score}%` }}
                          />
                        </div>
                        {lead.score_updated_at && (
                          <p className="text-[10px] text-muted-foreground/70 mt-1">
                            Atualizado em {new Date(lead.score_updated_at).toLocaleString('pt-BR')}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                  {factors.length > 0 && (
                    <div className="mt-3 pt-3 border-t border-black/5 dark:border-white/10 space-y-1">
                      {factors.map((f, i) => (
                        <div key={`${f.factor}-${i}`} className="flex items-center gap-2 text-xs">
                          <span aria-hidden="true">{factorEmoji(f.factor)}</span>
                          <span className="flex-1 text-foreground/80">
                            {factorLabel(f.factor)}
                            {f.count != null && f.count > 1 && (
                              <span className="text-muted-foreground"> ×{f.count}</span>
                            )}
                          </span>
                          <span className={`font-bold tabular-nums ${f.delta >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive'}`}>
                            {f.delta >= 0 ? '+' : ''}{f.delta}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  {score == null && (
                    <p className="text-xs text-muted-foreground mt-2">
                      Score ainda não calculado. Salve uma edição do lead ou recalcule em Configurações.
                    </p>
                  )}
                </div>
              )
            })()}
          </Section>

          {/* Atribuição */}
          {(localAssignedTo || lead.created_by || isAdmin || user?.id) && (
            <Section title="Atribuição">
              <div className="rounded-xl border bg-muted/20 p-3 space-y-2.5">
                {/* Adicionado por */}
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-muted-foreground w-24 flex-shrink-0">Adicionado por</span>
                  {lead.created_by ? (() => {
                    const creator = teamMembers.find(m => m.id === lead.created_by)
                    return creator
                      ? <MemberAvatar name={creator.name} avatarUrl={creator.avatar_url} size="xs" showName />
                      : <span className="text-muted-foreground italic">Membro removido</span>
                  })() : (
                    <span className="text-muted-foreground italic">—</span>
                  )}
                </div>

                {/* Atribuído a */}
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-muted-foreground w-24 flex-shrink-0">Atribuído a</span>
                  {localAssignedTo ? (() => {
                    const assignee = teamMembers.find(m => m.id === localAssignedTo)
                    return assignee
                      ? <MemberAvatar name={assignee.name} avatarUrl={assignee.avatar_url} size="xs" showName />
                      : <span className="text-muted-foreground italic">Membro removido</span>
                  })() : (
                    <span className="text-muted-foreground italic">Não atribuído</span>
                  )}
                </div>

                {/* Botão "Atribuir a mim":
                    • Admin: mostra sempre que o lead não é seu
                    • Membro: só mostra quando lead está sem dono (trigger bloqueia o resto) */}
                {user?.id && localAssignedTo !== user.id && (isAdmin || localAssignedTo === null) && (
                  <div className="pt-0.5">
                    <button
                      onClick={async () => {
                        if (!user?.id) return
                        setLocalAssignedTo(user.id)
                        const { error } = await supabase.from('leads').update({ assigned_to: user.id }).eq('id', lead.id)
                        if (error) {
                          setLocalAssignedTo(lead.assigned_to ?? null)
                          toast.error('Não foi possível atribuir o lead.')
                          return
                        }
                        invalidateLeads(qc)
                      }}
                      className="text-[11px] font-medium text-brand-navy dark:text-brand-blue border border-brand-navy/30 dark:border-brand-blue/30 rounded-lg px-2.5 py-1 hover:bg-brand-navy/5 transition-colors"
                    >
                      Atribuir a mim
                    </button>
                  </div>
                )}

                {/* Dropdown para atribuir a qualquer membro — admin only */}
                {isAdmin && teamMembers.length > 0 && (
                  <div className="pt-0.5">
                    <p className="text-[10px] text-muted-foreground mb-1">Atribuir para:</p>
                    <CustomSelect
                      value={localAssignedTo ?? 'none'}
                      onValueChange={async (val) => {
                        const newVal = val === 'none' ? null : val
                        setLocalAssignedTo(newVal)
                        const { error } = await supabase.from('leads').update({ assigned_to: newVal }).eq('id', lead.id)
                        if (error) {
                          setLocalAssignedTo(lead.assigned_to ?? null)
                          toast.error('Erro ao atribuir lead.')
                          return
                        }
                        invalidateLeads(qc)
                      }}
                      size="sm"
                      placeholder="Selecionar membro..."
                      options={[
                        { value: 'none', label: 'Sem atribuição' },
                        ...teamMembers.map(m => ({ value: m.id, label: m.name || m.email })),
                      ]}
                    />
                  </div>
                )}
              </div>
            </Section>
          )}

          {/* Contato */}
          <Section title="Contato">
            {contactRows.length === 0 ? (
              <p className="text-xs text-muted-foreground/60 italic">Nenhuma informação de contato</p>
            ) : (
              <div className="space-y-1.5">
                {contactRows.map((r) => (
                  <div key={r.href ?? r.value} className="flex items-center gap-2.5 text-sm">
                    <span className="text-muted-foreground flex-shrink-0">{r.icon}</span>
                    {r.href ? (
                      <a
                        href={r.href}
                        target={r.href.startsWith('http') ? '_blank' : undefined}
                        rel="noopener noreferrer"
                        className="text-foreground hover:text-brand-blue transition-colors truncate"
                      >
                        {r.value}
                      </a>
                    ) : (
                      <span className="text-foreground truncate">{r.value}</span>
                    )}
                    {r.waValid === false && (
                      <span
                        title="Validado sem WhatsApp ativo (Fase 4.1 — Validar WhatsApp)"
                        className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md bg-red-100 dark:bg-red-950/40 text-red-600 dark:text-red-400 font-medium"
                      >
                        <WhatsappLogo size={10} /> Sem WhatsApp
                      </span>
                    )}
                    {r.waHref && (
                      <a
                        href={r.waHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ml-auto flex-shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#25D366]/10 hover:bg-[#25D366]/20 border border-[#25D366]/30 text-[#25D366] text-[11px] font-semibold transition-colors"
                        title="Abrir no WhatsApp"
                      >
                        <WhatsappLogo size={13} weight="fill" />
                        Chamar
                      </a>
                    )}
                  </div>
                ))}
                {(lead.city || lead.state) && (
                  <div className="flex items-center gap-2.5 text-sm">
                    <span className="text-muted-foreground flex-shrink-0"><MapPin size={14} /></span>
                    <span className="text-foreground">
                      {[lead.city, lead.state].filter(Boolean).join(' · ')}
                    </span>
                  </div>
                )}
              </div>
            )}
            {lead.email && lead.email_source === 'rdap' && (
              <p className="text-[10px] text-muted-foreground/70 italic flex items-center gap-1 mt-1">
                <Globe size={9} /> Email obtido automaticamente do domínio
              </p>
            )}
            {/* Enriquecimento pelo site do lead (migrations 605–607): redes sociais achadas, origem do e-mail e o botão de pedir leitura */}
            <LeadSiteEnrichment key={lead.id} lead={lead} />
          </Section>

          {/* Origem: formulário de captura */}
          {lead.source === 'form' && (
            <div className="flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-brand-blue/5 border border-brand-blue/15">
              <div className="w-7 h-7 rounded-lg bg-brand-blue/10 flex items-center justify-center flex-shrink-0">
                <FileText size={14} className="text-brand-blue" weight="fill" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[11px] font-semibold text-brand-blue leading-tight">Lead capturado via formulário</p>
                <p className="text-[11px] text-muted-foreground truncate">
                  {captureFormTitle ?? (formId ? 'Carregando…' : 'Formulário de captura')}
                </p>
              </div>
            </div>
          )}

          {/* Tags — tags de IA (AI_TAG_META) ganham rótulo amigável + badge
              violeta, mesma camada compartilhada do Pipeline/lista, em vez de
              mostrar a string crua da tag. */}
          {lead.tags && lead.tags.length > 0 && (
            <Section title="Tags">
              <div className="flex flex-wrap gap-1.5">
                {lead.tags.map(tag => (
                  tag in AI_TAG_META ? (
                    <span
                      key={tag}
                      title={AI_TAG_META[tag]}
                      className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-violet-100 dark:bg-violet-950/40 text-violet-700 dark:text-violet-400 font-medium"
                    >
                      <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-violet-100 dark:bg-violet-950/50 shrink-0">
                        <Robot size={10} weight="fill" className="text-violet-600 dark:text-violet-400" />
                      </span>{' '}
                      {AI_TAG_META[tag]}
                    </span>
                  ) : (
                    <span key={tag} className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-brand-cyan/10 text-brand-cyan font-medium">
                      <Tag size={9} weight="fill" /> {tag}
                    </span>
                  )
                ))}
              </div>
            </Section>
          )}

          {/* Dados da Empresa (CNPJ Enrichment) */}
          {(lead.cnpj || lead.company_name) && (
            <Section title="Empresa">
              <div className="rounded-xl border bg-muted/20 p-3 space-y-2">
                {lead.company_name && (
                  <div className="flex items-start gap-2.5">
                    <Buildings size={14} className="text-muted-foreground flex-shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-foreground leading-snug">{lead.company_name}</p>
                      {lead.company_size && (
                        <p className="text-[11px] text-muted-foreground">{lead.company_size}</p>
                      )}
                    </div>
                  </div>
                )}
                {lead.cnpj && (
                  <div className="flex items-center gap-2.5">
                    <IdentificationCard size={14} className="text-muted-foreground flex-shrink-0" />
                    <span className="text-xs text-foreground font-mono">{lead.cnpj}</span>
                  </div>
                )}
                {lead.company_cnae && (
                  <div className="flex items-start gap-2.5">
                    <span className="text-[10px] font-bold text-muted-foreground flex-shrink-0 mt-0.5 uppercase tracking-wide">CNAE</span>
                    <span className="text-xs text-foreground">{lead.company_cnae}</span>
                  </div>
                )}
                {(lead.company_state || lead.company_status || lead.company_tax_regime) && (
                  <div className="flex items-center gap-2 flex-wrap">
                    {lead.company_state && (
                      <span className="text-[11px] px-2 py-0.5 rounded-md bg-muted text-muted-foreground font-medium">{lead.company_state}</span>
                    )}
                    {lead.company_status && (
                      <span className={`text-[11px] px-2 py-0.5 rounded-md font-medium ${
                        lead.company_status.toLowerCase().includes('ativa')
                          ? 'bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-400'
                          : 'bg-muted text-muted-foreground'
                      }`}>
                        {lead.company_status}
                      </span>
                    )}
                    {lead.company_tax_regime && (
                      <span className="text-[11px] px-2 py-0.5 rounded-md bg-muted text-muted-foreground font-medium">{lead.company_tax_regime}</span>
                    )}
                  </div>
                )}
                {lead.company_legal_nature && (
                  <p className="text-[11px] text-muted-foreground">{lead.company_legal_nature}</p>
                )}
                {lead.company_founded_at && (
                  <p className="text-[11px] text-muted-foreground">
                    Fundada em {new Date(lead.company_founded_at + 'T00:00:00').toLocaleDateString('pt-BR')}
                    {(() => {
                      const years = Math.floor((Date.now() - new Date(lead.company_founded_at + 'T00:00:00').getTime()) / (365.25 * 24 * 60 * 60 * 1000))
                      return years > 0 ? ` (${years} ano${years !== 1 ? 's' : ''})` : ''
                    })()}
                  </p>
                )}
                {lead.company_capital_social != null && (
                  <p className="text-[11px] text-muted-foreground">
                    Capital social: {lead.company_capital_social.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                  </p>
                )}
                {lead.cnpj && (
                  <button
                    onClick={handleEnrichCnpj}
                    disabled={enrichingCnpj}
                    className="flex items-center gap-1.5 text-[11px] font-semibold text-brand-blue hover:text-brand-blue/80 transition-colors disabled:opacity-50 mt-1"
                  >
                    {enrichingCnpj
                      ? <><CircleNotch size={11} className="animate-spin" /> Consultando Receita Federal...</>
                      : <><Sparkle size={11} weight="fill" /> Atualizar dados via CNPJ</>}
                  </button>
                )}
              </div>
            </Section>
          )}

          {/* Anotações da IA — separadas das notas pessoais (migration 310,
              redesenhadas em 2026-09-02 pra qualificação estruturada, ver
              docs/superpowers/specs/2026-09-02-ai-notes-redesign-design.md).
              Só-leitura: é o registro do que a IA concluiu, não editável pelo
              usuário. Some da tela quando não há conteúdo. */}
          {lead.ai_notes && lead.ai_notes.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <AiNotesIcon size={22} />
                <p className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">
                  Anotações da IA
                </p>
                <span
                  className="text-[9px] font-bold px-1.5 py-0.5 rounded-full text-white"
                  style={{ background: 'linear-gradient(135deg, #0A0A93 0%, #008BFE 50%, #09C0E0 100%)' }}
                >
                  IA
                </span>
              </div>
              <div className="space-y-1.5">
                {[...lead.ai_notes].reverse().map((entry, i) => (
                  <AiNoteCard key={`${entry.data}-${i}`} entry={entry} defaultExpanded={i === 0} />
                ))}
              </div>
            </div>
          )}

          {/* Favorito + Notas pessoais (migration 039) */}
          <Section title="Notas pessoais">
            <div className="space-y-2">
              <textarea
                ref={notesRef}
                value={notes}
                onChange={(e) => { setNotes(e.target.value); setNotesDirty(true) }}
                onBlur={() => { if (notesDirty) saveNotesMutation.mutate() }}
                placeholder="Anote o que for relevante sobre este lead (ex: reunião 15/05, gostou da proposta, prefere ligar de tarde…)"
                maxLength={2000}
                style={{ minHeight: '72px', overflow: 'hidden' }}
                className="w-full text-sm px-3 py-2 rounded-lg border bg-background resize-none focus:outline-none focus:ring-2 focus:ring-brand-blue/40 focus:border-brand-blue/40 transition-all"
              />
              <div className="flex items-center justify-between gap-2">
                <button
                  onClick={() => toggleFavMutation.mutate()}
                  disabled={toggleFavMutation.isPending}
                  className={`text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                    isFavorited
                      ? 'text-amber-500 hover:text-amber-600'
                      : 'text-muted-foreground hover:text-amber-500'
                  }`}
                >
                  <Star size={13} weight={isFavorited ? 'fill' : 'regular'} />
                  {isFavorited ? 'Favorito' : 'Marcar como favorito'}
                </button>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] text-muted-foreground/60">
                    {notes.length}/2000
                  </span>
                  {notesDirty && (
                    <Button
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => saveNotesMutation.mutate()}
                      disabled={saveNotesMutation.isPending}
                    >
                      {saveNotesMutation.isPending
                        ? <CircleNotch size={12} className="animate-spin" />
                        : <FloppyDisk size={12} />}
                      Salvar
                    </Button>
                  )}
                </div>
              </div>
            </div>
          </Section>

          {/* Opt-out / Blacklist (LGPD) */}
          {(lead.unsubscribed_email || lead.unsubscribed_whatsapp) && (
            <Section title="Opt-out / LGPD">
              <div className="space-y-2">
                {lead.unsubscribed_email && (
                  <div className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-destructive/8 border border-destructive/20">
                    <div className="flex items-center gap-2 min-w-0">
                      <ProhibitInset size={14} className="text-destructive flex-shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-destructive">E-mail bloqueado</p>
                        <p className="text-[10px] text-muted-foreground">
                          {lead.unsubscribed_reason === 'hard_bounce' ? 'Bounce permanente' : lead.unsubscribed_reason === 'opt_out' ? 'Opt-out manual' : lead.unsubscribed_reason ?? 'Descadastrado'}
                          {lead.unsubscribed_at && ` · ${new Date(lead.unsubscribed_at).toLocaleDateString('pt-BR')}`}
                        </p>
                      </div>
                    </div>
                    <button
                      onClick={() => confirm({
                        title: 'Reativar para e-mail?',
                        description: 'Este lead voltará a receber campanhas e automações por esse canal.',
                        confirmLabel: 'Reativar',
                        variant: 'default',
                        onConfirm: () => resubscribeMutation.mutate('email'),
                      })}
                      disabled={resubscribeMutation.isPending}
                      className="flex items-center gap-1 text-[11px] font-semibold text-brand-blue hover:underline flex-shrink-0"
                    >
                      <ArrowCounterClockwise size={10} /> Reativar
                    </button>
                  </div>
                )}
                {lead.unsubscribed_whatsapp && (
                  <div className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-destructive/8 border border-destructive/20">
                    <div className="flex items-center gap-2 min-w-0">
                      <ProhibitInset size={14} className="text-destructive flex-shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-destructive">WhatsApp bloqueado</p>
                        <p className="text-[10px] text-muted-foreground">
                          {lead.unsubscribed_reason === 'opt_out' ? 'Enviou mensagem de STOP' : lead.unsubscribed_reason ?? 'Descadastrado'}
                          {lead.unsubscribed_at && ` · ${new Date(lead.unsubscribed_at).toLocaleDateString('pt-BR')}`}
                        </p>
                      </div>
                    </div>
                    <button
                      onClick={() => confirm({
                        title: 'Reativar para WhatsApp?',
                        description: 'Este lead voltará a receber campanhas e automações por esse canal.',
                        confirmLabel: 'Reativar',
                        variant: 'default',
                        onConfirm: () => resubscribeMutation.mutate('whatsapp'),
                      })}
                      disabled={resubscribeMutation.isPending}
                      className="flex items-center gap-1 text-[11px] font-semibold text-brand-blue hover:underline flex-shrink-0"
                    >
                      <ArrowCounterClockwise size={10} /> Reativar
                    </button>
                  </div>
                )}
              </div>
            </Section>
          )}

          {/* Sinal de pedido de parada (Fase 2.4) — detecção determinística,
              distinta do opt-out definitivo acima. Pausa (alta confiança) já
              bloqueia o envio de WhatsApp; sinalização (média confiança) só
              avisa. As duas saídas são reais: confirmar vira opt-out de
              verdade, "foi engano" limpa e volta ao normal. */}
          {(lead.contact_pause_at || lead.contact_flag_at) && (
            <Section title={lead.contact_pause_at ? 'Envio pausado — revisar' : 'Sinalizado para revisão'}>
              <div className={`p-2.5 rounded-xl border space-y-2 ${
                lead.contact_pause_at
                  ? 'bg-amber-500/10 border-amber-500/30'
                  : 'bg-muted/40 border-border'
              }`}>
                <p className="text-xs font-semibold">
                  {lead.contact_pause_at
                    ? 'Uma mensagem recebida parece pedir pra parar de enviar.'
                    : 'Uma mensagem recebida parece negativa — vale conferir.'}
                </p>
                <p className="text-[10px] text-muted-foreground">
                  {lead.contact_pause_at ? lead.contact_pause_reason : lead.contact_flag_reason}
                  {(lead.contact_pause_at ?? lead.contact_flag_at) &&
                    ` · ${new Date((lead.contact_pause_at ?? lead.contact_flag_at)!).toLocaleString('pt-BR')}`}
                </p>
                <div className="flex items-center gap-3">
                  <button
                    onClick={() => resolveContactSignalMutation.mutate('confirm')}
                    disabled={resolveContactSignalMutation.isPending}
                    className="text-[11px] font-semibold text-destructive hover:underline"
                  >
                    Confirmar opt-out
                  </button>
                  <button
                    onClick={() => resolveContactSignalMutation.mutate('dismiss')}
                    disabled={resolveContactSignalMutation.isPending}
                    className="text-[11px] font-semibold text-brand-blue hover:underline"
                  >
                    Foi engano
                  </button>
                </div>
              </div>
            </Section>
          )}

          {/* Respostas de WhatsApp (Fase 2.4) — read-only de propósito, sem
              campo de digitação: responder é sempre fora, via wa.me, pra não
              virar chat dentro do sistema. */}
          {hasWaConversation && (
            <Section title="Respostas de WhatsApp">
              <div className="space-y-2">
                {lead.phone && isBrazilianMobile(lead.phone) && !lead.unsubscribed_whatsapp && (
                  <a
                    href={`https://wa.me/${toWaNumber(lead.phone)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-center gap-1.5 text-xs font-semibold text-green-700 dark:text-green-400 bg-green-100 dark:bg-green-950/40 rounded-xl py-2 hover:bg-green-200 dark:hover:bg-green-900/50 transition-colors"
                  >
                    <WhatsappLogo size={14} weight="fill" /> Responder no WhatsApp
                  </a>
                )}
                {loadingWaMessages ? (
                  <div className="flex justify-center py-3"><CircleNotch size={16} className="animate-spin text-muted-foreground/40" /></div>
                ) : waMessages.length === 0 ? (
                  <p className="text-xs text-muted-foreground/60 text-center py-2">Nenhuma mensagem registrada ainda.</p>
                ) : (
                  <>
                    <div className="max-h-48 overflow-y-auto space-y-1.5 rounded-xl border p-2 bg-muted/20">
                      {[...waMessages].reverse().map(m => (
                        <div
                          key={m.id}
                          className={`text-xs rounded-lg px-2.5 py-1.5 max-w-[85%] ${
                            m.direction === 'inbound'
                              ? 'bg-background border mr-auto'
                              : 'bg-brand-blue/10 text-brand-navy dark:text-blue-300 ml-auto'
                          }`}
                        >
                          <p className="whitespace-pre-wrap break-words">{m.body}</p>
                          <p className="text-[9px] text-muted-foreground/60 mt-0.5">
                            {new Date(m.sent_at).toLocaleString('pt-BR')}
                          </p>
                        </div>
                      ))}
                    </div>
                    {waMessages.length >= waMessagesLimit && (
                      <button
                        type="button"
                        onClick={() => setWaMessagesLimit(l => l + 20)}
                        className="w-full text-[11px] text-muted-foreground hover:text-foreground text-center py-1"
                      >
                        Carregar mensagens mais antigas
                      </button>
                    )}
                  </>
                )}
              </div>
            </Section>
          )}

          {/* Botao agendar mensagem individual — atalho pra criar campanha de 1 destinatario */}
          {(lead.email || lead.phone) && (
            <button
              onClick={() => {
                onClose()
                navigate(`/campaigns?prefill_lead=${lead.id}`)
              }}
              className="w-full flex items-center gap-3 p-3 rounded-xl border-2 border-dashed border-brand-blue/30 bg-brand-blue/5 hover:bg-brand-blue/10 hover:border-brand-blue/50 transition-all group text-left"
            >
              <div className="w-9 h-9 rounded-lg bg-brand-blue/10 flex items-center justify-center flex-shrink-0">
                <CalendarBlank size={16} weight="fill" className="text-brand-blue" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-foreground">Agendar mensagem individual</p>
                <p className="text-[11px] text-muted-foreground">Promoção, follow-up ou mensagem especial só pra este contato</p>
              </div>
              <CaretRight size={14} className="text-brand-blue group-hover:translate-x-0.5 transition-transform" />
            </button>
          )}

          {/* Campanhas */}
          <Section title="Campanhas" count={campaigns.length}>
            {loadingCampaigns ? (
              <div className="py-3 flex justify-center"><CircleNotch size={18} className="animate-spin text-muted-foreground/40" /></div>
            ) : campaigns.length === 0 ? (
              <p className="text-xs text-muted-foreground/60 italic">Este lead ainda não foi incluído em nenhuma campanha</p>
            ) : (
              <div className="space-y-1.5">
                {campaigns.map((c) => {
                  const camp = c.campaigns
                  if (!camp) return null
                  const rs = RECIPIENT_STATUS[c.status] ?? { label: c.status, cls: 'bg-muted text-muted-foreground' }
                  return (
                    <button
                      key={`${camp.id}-${c.created_at}`}
                      onClick={() => go(`/campaigns/${camp.id}`)}
                      className="w-full flex items-center gap-2.5 p-2.5 rounded-xl border bg-muted/20 hover:bg-muted/50 transition-colors text-left"
                    >
                      <div className="w-7 h-7 rounded-lg bg-card border flex items-center justify-center flex-shrink-0">
                        {camp.channel === 'whatsapp'
                          ? <WhatsappLogo size={13} className="text-green-500" weight="fill" />
                          : <EnvelopeSimple size={13} className="text-brand-blue" weight="fill" />}
                      </div>
                      <span className="flex-1 min-w-0 text-sm font-medium truncate">{camp.name}</span>
                      <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full flex-shrink-0 ${rs.cls}`}>
                        {rs.label}
                      </span>
                      <CaretRight size={12} className="text-muted-foreground/40 flex-shrink-0" />
                    </button>
                  )
                })}
              </div>
            )}
          </Section>

          {/* Linha do Tempo */}
          <Section title="Histórico de atividade" count={timeline.length}>
            {timeline.length === 0 ? (
              <p className="text-xs text-muted-foreground/60 italic">Nenhuma atividade registrada</p>
            ) : (
              <div className="relative pl-5">
                {/* Linha vertical */}
                <div className="absolute left-[7px] top-2 bottom-2 w-px bg-border/60" />
                <div className="space-y-3">
                  {timeline.map((ev, idx) => (
                    <div key={ev.id} className={`relative flex items-start gap-2.5 ${idx === 0 ? '' : ''}`}>
                      {/* Dot no eixo */}
                      <div className={`absolute -left-5 w-[15px] h-[15px] rounded-full flex items-center justify-center flex-shrink-0 mt-0.5 ${ev.iconBg}`}>
                        {ev.iconEl}
                      </div>
                      <div className="flex-1 min-w-0 pb-1">
                        <p className="text-[12px] font-medium leading-tight">{ev.title}</p>
                        {ev.subtitle && (
                          <p className="text-[11px] text-muted-foreground truncate">{ev.subtitle}</p>
                        )}
                        <p className="text-[10px] text-muted-foreground/60 mt-0.5">
                          {ev.date.toLocaleString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </Section>

          {/* Grupos */}
          <Section title="Grupos" count={groups.length}>
            {loadingGroups ? (
              <div className="py-3 flex justify-center"><CircleNotch size={18} className="animate-spin text-muted-foreground/40" /></div>
            ) : groups.length === 0 ? (
              <p className="text-xs text-muted-foreground/60 italic">Este lead não pertence a nenhum grupo</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {groups.map((g) => {
                  const grp = g.lead_groups
                  if (!grp) return null
                  return (
                    <button
                      key={`${grp.id}-${g.added_at}`}
                      onClick={() => go(`/groups/${grp.id}`)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-xs font-medium transition-transform hover:scale-105"
                      style={{ background: `${grp.color}15`, color: grp.color, borderColor: `${grp.color}40` }}
                    >
                      <GroupIcon name={grp.icon} size={13} style={{ color: grp.color }} />
                      {grp.name}
                    </button>
                  )
                })}
              </div>
            )}
          </Section>
        </div>

        {/* Footer */}
        <div className="flex-shrink-0 border-t px-6 py-4 flex justify-between items-center">
          <p className="text-[11px] text-muted-foreground flex items-center gap-1">
            {lead.source === 'form'
              ? <FileText size={11} />
              : lead.source === 'google_maps'
                ? <GoogleLogo size={11} />
                : lead.source === 'csv'
                  ? <FileCsv size={11} />
                  : lead.source === 'api'
                    ? <Code size={11} />
                    : <MegaphoneSimple size={11} />}
            {lead.source === 'google_maps' ? 'Capturado via Google Maps'
              : lead.source === 'csv' ? 'Importado via CSV'
              : lead.source === 'api' ? 'Criado via API'
              : lead.source === 'form'
                ? (captureFormTitle ? `Formulário: ${captureFormTitle}` : 'Formulário de captura')
                : 'Cadastrado manualmente'}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>Fechar</Button>
            <Button onClick={onEdit} className="btn-shimmer">
              <PencilSimple size={14} className="mr-1" /> Editar
            </Button>
          </div>
        </div>
      </div>
    </div>

    {/* Picker de e-mail ambíguo (Fase 4.1 — mesmo padrão da lista de Leads) */}
    {emailCandidates && (
      <Dialog open onOpenChange={v => !v && setEmailCandidates(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Mais de um e-mail encontrado</DialogTitle>
          </DialogHeader>
          <div className="space-y-1.5">
            {emailCandidates.map(c => (
              <button
                key={c.address}
                onClick={() => applyEmailCandidate(c.address)}
                className="w-full text-left text-sm px-3 py-2 rounded-lg border hover:bg-muted transition-colors flex items-center justify-between gap-2"
              >
                <span className="truncate">{c.address}</span>
                <span className="text-[10px] text-muted-foreground shrink-0">{c.role}</span>
              </button>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEmailCandidates(null)}>Fechar sem aplicar</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )}

    {/* Confirmação de qualificação por IA — mesmo texto/regra da ação em massa:
        mostra o consumo antes do clique, nunca move o status do pipeline. */}
    {qualifyOneConfirm && (
      <Dialog open onOpenChange={v => !v && setQualifyOneConfirm(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Robot size={16} className="text-violet-600" weight="fill" />
              Qualificar este lead por IA
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-2 text-sm">
            <p>
              Cota semanal (plano <strong>{qualifyOneConfirm.plan}</strong>): <strong>{qualifyOneConfirm.count}</strong> de{' '}
              <strong>{qualifyOneConfirm.limit}</strong> qualificações já usadas — renova em{' '}
              <strong>{qualifyOneConfirm.resets_in} dia{qualifyOneConfirm.resets_in !== 1 ? 's' : ''}</strong>.
            </p>
            <p className="text-xs text-muted-foreground">
              Só adiciona uma tag e uma nota explicando a análise — nunca move o status do pipeline. Se o lead
              não tiver dado suficiente (avaliação, notas ou histórico de WhatsApp), a cota não é consumida.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setQualifyOneConfirm(null)}>Cancelar</Button>
            <Button onClick={runQualifyOne}>Confirmar e qualificar</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )}
    </>,
    document.body,
  )
}
