import { useEffect, useState } from 'react'
import { useParams, Link } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft, Star, Users, CheckCircle, XCircle, Clock, Megaphone,
  Info, LinkSimple, Copy, CalendarBlank, Crown, CaretLeft, CaretRight,
  ChatsCircle,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { useOrg } from '@/app/providers/OrgContext'
import { Button } from '@/shared/ui/button'
import { Badge } from '@/shared/ui/badge'
import { getErrorMeta, TONE_CLASSES } from '@/shared/lib/recipientErrorMeta'
import { campaignStatusConfig, recipientStatusConfig } from '@/shared/lib/campaignStatusMeta'
import { GroupAvatar } from '@/features/whatsapp/components/GroupAvatar'
import { CampaignCreateModal } from '@/features/campaigns/components/CampaignCreateModal'
import { toast } from 'sonner'
import type {
  DbWhatsappGroup, DbCampaignRecipient, WhatsappGroupCampaignStats, CampaignStatus,
} from '@/shared/types/database'

const PAGE_SIZE = 10

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <p className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">{title}</p>
      {children}
    </div>
  )
}

interface RecipientWithCampaign extends DbCampaignRecipient {
  campaigns: { id: string; name: string; status: CampaignStatus } | null
}

export default function WhatsAppGroupDetailPage() {
  const { id } = useParams<{ id: string }>()
  const { org } = useOrg()
  const qc = useQueryClient()
  const [page, setPage] = useState(0)
  const [inviteUrl, setInviteUrl] = useState<string | null>(null)
  const [showCreate, setShowCreate] = useState(false)

  // Reseta a paginação ao trocar de grupo — o React Router não remonta este
  // componente só por causa da troca do param :id na mesma rota, então sem
  // isso a página de um grupo com muitas campanhas "vazaria" para outro.
  useEffect(() => { setPage(0) }, [id])

  const { data: group, isLoading: loadingGroup, error: groupError } = useQuery<DbWhatsappGroup>({
    queryKey: ['whatsapp-group', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('whatsapp_groups')
        .select('*')
        .eq('id', id!)
        .single()
      if (error) throw error
      return data as DbWhatsappGroup
    },
    enabled: !!id && !!org?.id,
  })

  // KPIs — vêm da RPC agregada por group_jid, nunca de campaign.sent_count
  // (que mistura leads + grupos). Mesma chave de query usada na lista
  // (Task 6), então navegar lista → detalhe reaproveita o cache.
  const { data: allStats = [] } = useQuery<WhatsappGroupCampaignStats[]>({
    queryKey: ['whatsapp-group-stats', group?.instance_id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('whatsapp_group_campaign_stats', {
        p_instance_id: group!.instance_id,
      })
      if (error) throw error
      return (data ?? []) as WhatsappGroupCampaignStats[]
    },
    enabled: !!group?.instance_id,
  })
  const stats = allStats.find(s => s.group_jid === group?.group_jid) ?? null

  const { data: campaignsData, isLoading: loadingCampaigns } = useQuery<{ rows: RecipientWithCampaign[]; count: number }>({
    queryKey: ['whatsapp-group-campaigns', group?.group_jid, page],
    queryFn: async () => {
      const from = page * PAGE_SIZE
      const to = from + PAGE_SIZE - 1
      // Achado 15.9: group_jid é um identificador GLOBAL do WhatsApp (não
      // por org) — filtrar só por ele dependia inteiramente da RLS de
      // campaign_recipients pra isolar orgs. Filtro explícito de org_id
      // aqui é defesa em profundidade, não a única barreira.
      const { data, error, count } = await supabase
        .from('campaign_recipients')
        .select('*, campaigns(id, name, status)', { count: 'exact' })
        .eq('org_id', org!.id)
        .eq('group_jid', group!.group_jid)
        .eq('recipient_type', 'wa_group')
        .order('sent_at', { ascending: false, nullsFirst: false })
        .range(from, to)
      if (error) throw error
      return { rows: (data ?? []) as unknown as RecipientWithCampaign[], count: count ?? 0 }
    },
    enabled: !!group?.group_jid && !!org?.id,
  })
  const recipientRows = campaignsData?.rows ?? []
  const totalCount = campaignsData?.count ?? 0
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))

  // Realtime: favorito/participantes/link de convite atualizados por outro
  // membro da equipe, e novos disparos de campanha pra este grupo específico.
  useEffect(() => {
    if (!id || !group?.group_jid) return
    const channel = supabase
      .channel(`whatsapp-group-detail-${id}`)
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'whatsapp_groups',
        filter: `id=eq.${id}`,
      }, (payload) => {
        const updated = payload.new as DbWhatsappGroup
        qc.setQueryData<DbWhatsappGroup>(['whatsapp-group', id], old =>
          old ? { ...old, ...updated } : old
        )
      })
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'campaign_recipients',
        filter: `group_jid=eq.${group.group_jid}`,
      }, () => {
        qc.invalidateQueries({ queryKey: ['whatsapp-group-campaigns', group.group_jid] })
        qc.invalidateQueries({ queryKey: ['whatsapp-group-stats', group.instance_id] })
      })
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'campaign_recipients',
        filter: `group_jid=eq.${group.group_jid}`,
      }, () => {
        qc.invalidateQueries({ queryKey: ['whatsapp-group-campaigns', group.group_jid] })
        qc.invalidateQueries({ queryKey: ['whatsapp-group-stats', group.instance_id] })
      })
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [id, group?.group_jid, group?.instance_id, qc])

  const favoriteMutation = useMutation({
    mutationFn: async () => {
      if (!group) return
      const { error } = await supabase
        .from('whatsapp_groups')
        .update({ is_favorite: !group.is_favorite })
        .eq('id', group.id)
      if (error) throw new Error(error.message)
    },
    onMutate: async () => {
      if (!group) return
      qc.setQueryData<DbWhatsappGroup>(['whatsapp-group', id], old =>
        old ? { ...old, is_favorite: !old.is_favorite } : old
      )
    },
    onError: (e: Error) => {
      toast.error(e.message)
      qc.invalidateQueries({ queryKey: ['whatsapp-group', id] })
    },
  })

  const inviteMutation = useMutation({
    mutationFn: async () => {
      if (!group) throw new Error('Grupo não carregado')
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) throw new Error('Não autenticado')

      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
      const response = await fetch(`${supabaseUrl}/functions/v1/fetch-whatsapp-group-invite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
        body: JSON.stringify({ group_id: group.id }),
      })
      const rawText = await response.text().catch(() => '')
      let parsed: { invite_url?: string; error?: string } = {}
      try { parsed = rawText ? JSON.parse(rawText) : {} } catch { /* resposta não-JSON */ }
      if (!response.ok) throw new Error(parsed.error ?? `Falha ao buscar link (HTTP ${response.status})`)
      return parsed
    },
    onSuccess: (data) => {
      if (data.error === 'invite_unavailable' || !data.invite_url) {
        toast.warning('Não foi possível gerar o link de convite — confirme se este chip é admin do grupo.')
        return
      }
      setInviteUrl(data.invite_url)
      qc.invalidateQueries({ queryKey: ['whatsapp-group', id] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const copyInviteUrl = (url: string) => {
    navigator.clipboard.writeText(url)
    toast.success('Link copiado.')
  }

  if (loadingGroup) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-40 bg-muted rounded animate-pulse" />
        <div className="h-28 bg-muted rounded-2xl animate-pulse" />
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {[...Array(4)].map((_, i) => <div key={i} className="h-20 bg-muted rounded-xl animate-pulse" />)}
        </div>
      </div>
    )
  }

  if (groupError || !group) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center">
        <h3 className="text-lg font-semibold text-foreground">Grupo não encontrado</h3>
        <p className="text-sm text-muted-foreground mt-2">O grupo pode ter sido removido ou você não tem acesso a ele.</p>
        <Link to="/whatsapp-groups">
          <Button variant="outline" className="mt-4">Voltar para grupos</Button>
        </Link>
      </div>
    )
  }

  const deliveryRate = stats && (stats.sent_count + stats.failed_count) > 0
    ? Math.round((stats.sent_count / (stats.sent_count + stats.failed_count)) * 100)
    : null

  const kpiTiles = [
    { label: 'Campanhas', value: stats?.campaign_count ?? 0, icon: ChatsCircle, color: 'text-brand-blue', bg: 'bg-brand-blue/10' },
    { label: 'Enviados', value: stats?.sent_count ?? 0, icon: CheckCircle, color: 'text-green-500', bg: 'bg-green-100 dark:bg-green-950/40' },
    { label: 'Falhas', value: stats?.failed_count ?? 0, icon: XCircle, color: 'text-destructive', bg: 'bg-destructive/10' },
    { label: 'Taxa de entrega', value: deliveryRate !== null ? `${deliveryRate}%` : '—', icon: Clock, color: 'text-amber-500', bg: 'bg-amber-100 dark:bg-amber-950/40' },
  ]

  const inviteUrlToShow = inviteUrl ?? (group.invite_code ? `https://chat.whatsapp.com/${group.invite_code}` : null)

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-2">
        <Link to="/whatsapp-groups">
          <Button variant="ghost" size="sm" className="h-8 px-2 mt-0.5">
            <ArrowLeft size={15} />
          </Button>
        </Link>
        <div className="flex-1 flex items-start justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3">
            <GroupAvatar url={group.picture_url} name={group.name} size="lg" />
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-2xl font-bold text-foreground">{group.name}</h2>
                {group.is_announce && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide px-2 py-1 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400">
                    <Megaphone size={11} weight="fill" /> Somente admins
                  </span>
                )}
                {group.is_restricted && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide px-2 py-1 rounded-full bg-zinc-500/10 text-zinc-600 dark:text-zinc-400">
                    Info restrita
                  </span>
                )}
              </div>
              {group.participant_count != null && (
                <p className="text-sm text-muted-foreground mt-1">
                  {group.participant_count} participante{group.participant_count !== 1 ? 's' : ''}
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              className="gap-2"
              onClick={() => favoriteMutation.mutate()}
              disabled={favoriteMutation.isPending}
            >
              <Star size={14} weight={group.is_favorite ? 'fill' : 'regular'} className={group.is_favorite ? 'text-amber-400' : ''} />
              {group.is_favorite ? 'Favorito' : 'Favoritar'}
            </Button>
            <Button size="sm" className="gap-2" onClick={() => setShowCreate(true)}>
              <ChatsCircle size={14} weight="bold" /> Disparar campanha
            </Button>
          </div>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {kpiTiles.map(s => (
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

      {/* Informações do grupo */}
      <div className="bg-card border rounded-2xl p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Info size={15} className="text-muted-foreground" />
          <h3 className="font-semibold text-foreground">Informações do grupo</h3>
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          {group.description && (
            <Section title="Descrição">
              <p className="text-sm text-foreground whitespace-pre-wrap">{group.description}</p>
            </Section>
          )}

          {group.group_created_at && (
            <Section title="Criado em">
              <p className="text-sm text-foreground flex items-center gap-1.5">
                <CalendarBlank size={14} className="text-muted-foreground" />
                {new Date(group.group_created_at).toLocaleDateString('pt-BR')}
              </p>
            </Section>
          )}

          {group.last_synced_at && (
            <Section title="Última sincronização">
              <p className="text-sm text-foreground flex items-center gap-1.5">
                <CalendarBlank size={14} className="text-muted-foreground" />
                {new Date(group.last_synced_at).toLocaleString('pt-BR')}
              </p>
            </Section>
          )}

          {group.admins.length > 0 && (
            <Section title={`Admins (${group.admins.length})`}>
              <div className="flex flex-col gap-1.5">
                {group.admins.map(a => (
                  <div key={a.jid} className="flex items-center gap-1.5 text-sm text-foreground">
                    {a.is_super_admin ? <Crown size={13} className="text-amber-500" weight="fill" /> : <Users size={13} className="text-muted-foreground" />}
                    <span className="truncate">{a.jid.replace('@s.whatsapp.net', '')}</span>
                  </div>
                ))}
              </div>
            </Section>
          )}

          <Section title="Link de convite">
            {inviteUrlToShow ? (
              <div className="flex items-center gap-2">
                <p className="text-sm text-foreground truncate flex-1">{inviteUrlToShow}</p>
                <Button variant="outline" size="sm" className="h-7 px-2 gap-1" onClick={() => copyInviteUrl(inviteUrlToShow)}>
                  <Copy size={13} /> Copiar
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 gap-1"
                  onClick={() => inviteMutation.mutate()}
                  disabled={inviteMutation.isPending}
                  title="Buscar o link atual direto no WhatsApp — útil se o link foi resetado por um admin do grupo"
                >
                  <LinkSimple size={13} /> {inviteMutation.isPending ? 'Buscando...' : 'Regenerar'}
                </Button>
              </div>
            ) : (
              <Button
                variant="outline"
                size="sm"
                className="gap-2"
                onClick={() => inviteMutation.mutate()}
                disabled={inviteMutation.isPending}
              >
                <LinkSimple size={13} />
                {inviteMutation.isPending ? 'Buscando...' : 'Gerar link de convite'}
              </Button>
            )}
          </Section>
        </div>
      </div>

      {/* Campanhas disparadas para este grupo */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="p-5 border-b">
          <h3 className="font-semibold text-foreground">Campanhas disparadas para este grupo</h3>
        </div>

        {loadingCampaigns ? (
          <div className="p-5 space-y-2">
            {[...Array(3)].map((_, i) => <div key={i} className="h-14 bg-muted rounded-lg animate-pulse" />)}
          </div>
        ) : recipientRows.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-14 text-center">
            <div className="w-16 h-16 rounded-2xl bg-muted flex items-center justify-center mb-3">
              <ChatsCircle size={30} className="text-muted-foreground/40" />
            </div>
            <h4 className="font-semibold text-foreground">Nenhuma campanha disparada ainda</h4>
            <p className="text-sm text-muted-foreground mt-1 max-w-sm">
              Quando você disparar uma campanha de WhatsApp para este grupo, o histórico aparece aqui.
            </p>
          </div>
        ) : (
          <div className="divide-y">
            {recipientRows.map(r => {
              const rStatus = recipientStatusConfig[r.status] ?? recipientStatusConfig.pendente
              const cStatus = r.campaigns ? campaignStatusConfig[r.campaigns.status] : null
              const errorMeta = r.status === 'falhou' ? getErrorMeta(r.error_kind) : null
              return (
                <div key={r.id} className="p-4 flex items-center gap-3 flex-wrap">
                  <div className="flex-1 min-w-0">
                    {r.campaigns ? (
                      <Link to={`/campaigns/${r.campaigns.id}`} className="font-medium text-foreground hover:text-brand-blue truncate block">
                        {r.campaigns.name}
                      </Link>
                    ) : (
                      <span className="font-medium text-muted-foreground">Campanha removida</span>
                    )}
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {r.sent_at ? new Date(r.sent_at).toLocaleString('pt-BR') : 'Ainda não enviado'}
                    </p>
                  </div>
                  {cStatus && <Badge variant={cStatus.variant} className="text-[10px]">{cStatus.label}</Badge>}
                  <span className={`inline-flex items-center gap-1 text-xs font-medium ${rStatus.color}`}>
                    {rStatus.icon} {rStatus.label}
                  </span>
                  {errorMeta && (
                    <div className={`text-xs px-2 py-1 rounded-md border ${TONE_CLASSES[errorMeta.tone].bg} ${TONE_CLASSES[errorMeta.tone].text} ${TONE_CLASSES[errorMeta.tone].border}`}>
                      {errorMeta.label}{r.error_msg ? `: ${r.error_msg}` : ''}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {totalPages > 1 && (
          <div className="flex items-center justify-between px-5 py-3 border-t">
            <span className="text-xs text-muted-foreground">Página {page + 1} de {totalPages}</span>
            <div className="flex items-center gap-1">
              <Button
                variant="outline" size="sm" className="h-8 w-8 p-0"
                disabled={page === 0}
                onClick={() => setPage(p => Math.max(0, p - 1))}
              >
                <CaretLeft size={13} />
              </Button>
              <Button
                variant="outline" size="sm" className="h-8 w-8 p-0"
                disabled={page >= totalPages - 1}
                onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
              >
                <CaretRight size={13} />
              </Button>
            </div>
          </div>
        )}
      </div>

      {showCreate && (
        <CampaignCreateModal
          fullScreen
          prefill={{
            channel: 'whatsapp',
            whatsapp_instance_id: group.instance_id,
            campaign_type: 'marketing',
            initialWaGroups: [{ id: group.id, jid: group.group_jid, name: group.name }],
          }}
          onClose={() => setShowCreate(false)}
          onSuccess={() => {
            qc.invalidateQueries({ queryKey: ['whatsapp-group-campaigns', group.group_jid] })
            qc.invalidateQueries({ queryKey: ['whatsapp-group-stats', group.instance_id] })
            setShowCreate(false)
          }}
        />
      )}
    </div>
  )
}
