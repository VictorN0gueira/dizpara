import { useState, useMemo, useEffect } from 'react'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  Bell, CheckCircle, WarningCircle, XCircle, Info, Check, MagnifyingGlass,
  CaretLeft, CaretRight, CaretDown, CaretUp, Trash,
} from '@phosphor-icons/react'
import { useOrg } from '@/contexts/OrgContext'
import { useAuth } from '@/contexts/AuthContext'
import { supabase } from '@/lib/supabase'
import { Button } from '@/components/ui/button'
import { CustomSelect } from '@/components/ui/custom-select'
import { useAlertDialog } from '@/components/ui/alert-dialog'
import type { DbNotification, NotificationType } from '@/types/database'
import { categoryOf, CATEGORY_LABELS, type NotificationCategory } from '@/lib/notificationCategory'

const PAGE_SIZE = 30
// Notificações consecutivas com o mesmo título dentro dessa janela colapsam
// em uma única linha agrupada (Fase 6 — evita rajada de captura virar N
// notificações separadas, ex.: aberturas/cliques de e-mail em massa).
const GROUP_WINDOW_MS = 30 * 60 * 1000

const notifMeta: Record<NotificationType, { icon: React.ReactNode; color: string; bg: string }> = {
  success: { icon: <CheckCircle size={16} weight="fill" />, color: 'text-green-600', bg: 'bg-green-100 dark:bg-green-900/30' },
  warning: { icon: <WarningCircle size={16} weight="fill" />, color: 'text-amber-500', bg: 'bg-amber-100 dark:bg-amber-900/30' },
  error:   { icon: <XCircle size={16} weight="fill" />, color: 'text-destructive', bg: 'bg-red-100 dark:bg-red-900/30' },
  info:    { icon: <Info size={16} weight="fill" />, color: 'text-brand-blue', bg: 'bg-blue-100 dark:bg-blue-900/30' },
}

// Achado 16.6: o termo de busca ia cru pro .or() do PostgREST — que usa
// vírgula e parênteses como gramática do próprio filtro. Digitar "Silva,
// Ltda" ou "(promo)" derrubava a busca com 400 (mesma classe de bug já
// mapeada em leadFilters.ts, achado 27.1 — aqui corrigido por completo,
// escapando também os separadores, não só os curingas de LIKE).
function escapeOrFilterTerm(v: string): string {
  return v.replace(/[%_\\]/g, c => '\\' + c).replace(/[,()]/g, '')
}

// Achado 16.6: notifications.link vinha cru pra window.location.href — um
// valor "javascript:..." (inserido por qualquer caminho que grave nessa
// coluna sem validar esquema) executaria como XSS ao clicar. Só aceita
// caminho interno relativo ("/...") ou URL http(s) absoluta.
function safeNotificationLink(link: string | null | undefined): string | null {
  if (!link) return null
  if (link.startsWith('/')) return link
  try {
    const parsed = new URL(link)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return link
  } catch {
    return null
  }
  return null
}

function timeAgo(iso: string): string {
  const diff = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (diff < 60) return 'agora'
  if (diff < 3600) return `${Math.floor(diff / 60)}min`
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`
  if (diff < 2592000) return `${Math.floor(diff / 86400)}d`
  return new Date(iso).toLocaleDateString('pt-BR')
}

type Group = { items: DbNotification[] }

function groupByBurst(items: DbNotification[]): Group[] {
  const groups: Group[] = []
  for (const n of items) {
    const last = groups[groups.length - 1]
    const lastItem = last?.items[last.items.length - 1]
    if (
      last && lastItem &&
      lastItem.title === n.title &&
      Math.abs(new Date(lastItem.created_at).getTime() - new Date(n.created_at).getTime()) <= GROUP_WINDOW_MS
    ) {
      last.items.push(n)
    } else {
      groups.push({ items: [n] })
    }
  }
  return groups
}

export default function NotificationsPage() {
  const { org } = useOrg()
  const { user } = useAuth()
  const qc = useQueryClient()
  const { confirm, dialog } = useAlertDialog()
  const [page, setPage] = useState(0)
  const [categoryFilter, setCategoryFilter] = useState<'all' | NotificationCategory>('all')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [search, setSearch] = useState('')
  // Achado 16.6: chaveado por índice do array (`gi`) antes — como `groups`
  // é recomputado a cada refetch (Realtime, paginação, filtro), uma
  // notificação nova entrando no topo desloca todos os índices seguintes,
  // fazendo o grupo "aberto" errado aparecer expandido. Chaveia pelo id
  // (estável) do primeiro item do grupo em vez da posição no array.
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [justArrived, setJustArrived] = useState<Set<string>>(new Set())

  // Tempo real (Fase 6, pedido explícito): nova notificação chega enquanto a
  // tela está aberta → some sem precisar recarregar, com animação de entrada.
  // Só re-busca (via invalidate) — o Header já toca som/toast globalmente,
  // aqui é só refletir a lista e destacar a linha nova.
  useEffect(() => {
    if (!org?.id) return
    const channel = supabase
      .channel(`notifications-page-${org.id}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'notifications', filter: `org_id=eq.${org.id}` },
        (payload) => {
          const notif = payload.new as DbNotification
          setJustArrived(prev => new Set(prev).add(notif.id))
          qc.invalidateQueries({ queryKey: ['notifications-page'] })
          setTimeout(() => setJustArrived(prev => {
            const next = new Set(prev)
            next.delete(notif.id)
            return next
          }), 4000)
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'notifications', filter: `org_id=eq.${org.id}` },
        () => qc.invalidateQueries({ queryKey: ['notifications-page'] })
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'notifications', filter: `org_id=eq.${org.id}` },
        () => qc.invalidateQueries({ queryKey: ['notifications-page'] })
      )
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [org?.id, qc])

  const queryKey = ['notifications-page', org?.id, user?.id, page, categoryFilter, unreadOnly, search]

  const { data, isLoading } = useQuery({
    queryKey,
    queryFn: async () => {
      let q = supabase
        .from('notifications')
        .select('*', { count: 'exact' })
        .eq('org_id', org!.id)
        .or(`user_id.is.null,user_id.eq.${user!.id}`)
        .order('created_at', { ascending: false })
        .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1)

      if (unreadOnly) q = q.eq('read', false)
      if (categoryFilter !== 'all') q = q.eq('category', categoryFilter)
      if (search.trim()) {
        const term = escapeOrFilterTerm(search.trim())
        q = q.or(`title.ilike.%${term}%,body.ilike.%${term}%`)
      }

      const { data, count, error } = await q
      if (error) throw error
      return { rows: (data ?? []) as DbNotification[], total: count ?? 0 }
    },
    enabled: !!org?.id && !!user?.id,
  })

  const rows = data?.rows ?? []
  const total = data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  const groups = useMemo(() => groupByBurst(rows), [rows])

  const markReadMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      if (ids.length === 0) return
      const { error } = await supabase.from('notifications').update({ read: true }).in('id', ids)
      if (error) throw error
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['notifications-page'] })
      qc.invalidateQueries({ queryKey: ['notifications', org?.id] })
    },
  })

  const markAllMutation = useMutation({
    mutationFn: async () => {
      if (!org?.id || !user?.id) return
      const { error } = await supabase.from('notifications')
        .update({ read: true })
        .eq('org_id', org.id)
        .eq('read', false)
        .or(`user_id.is.null,user_id.eq.${user.id}`)
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Todas marcadas como lidas')
      qc.invalidateQueries({ queryKey: ['notifications-page'] })
      qc.invalidateQueries({ queryKey: ['notifications', org?.id] })
    },
  })

  const clearAllMutation = useMutation({
    mutationFn: async () => {
      if (!org?.id || !user?.id) return
      const { error } = await supabase.from('notifications')
        .delete()
        .eq('org_id', org.id)
        .or(`user_id.is.null,user_id.eq.${user.id}`)
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Notificações limpas')
      setPage(0)
      qc.invalidateQueries({ queryKey: ['notifications-page'] })
      qc.invalidateQueries({ queryKey: ['notifications', org?.id] })
    },
    onError: (e: Error) => toast.error('Erro ao limpar notificações', { description: e.message }),
  })

  function handleClearAll() {
    confirm({
      title: 'Limpar todas as notificações?',
      description: 'Remove permanentemente todas as notificações da sua organização. Essa ação não pode ser desfeita.',
      confirmLabel: 'Limpar tudo',
      variant: 'destructive',
      onConfirm: () => clearAllMutation.mutate(),
    })
  }

  async function handleConfirmOptOut(leadId: string, notifId: string) {
    const { error } = await supabase.from('leads').update({
      unsubscribed_whatsapp: true,
      unsubscribed_at: new Date().toISOString(),
      unsubscribed_reason: 'opt_out',
      contact_pause_at: null,
      contact_pause_reason: null,
    }).eq('id', leadId)
    if (error) { toast.error('Erro ao confirmar opt-out', { description: error.message }); return }
    toast.success('Opt-out confirmado — o lead não recebe mais WhatsApp')
    markReadMutation.mutate([notifId])
  }

  async function handleDismissPause(leadId: string, notifId: string) {
    const { error } = await supabase.from('leads').update({
      contact_pause_at: null,
      contact_pause_reason: null,
    }).eq('id', leadId)
    if (error) { toast.error('Erro ao desfazer pausa', { description: error.message }); return }
    toast.success('Pausa desfeita — envios retomados normalmente')
    markReadMutation.mutate([notifId])
  }

  const unreadTotal = rows.filter(n => !n.read).length

  return (
    <div className="max-w-4xl mx-auto space-y-5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-brand-blue/10 border border-brand-blue/30 flex items-center justify-center">
            <Bell size={20} weight="fill" className="text-brand-blue" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">Notificações</h1>
            <p className="text-sm text-muted-foreground">{total} no total{unreadTotal > 0 ? ` · ${unreadTotal} não lidas nesta página` : ''}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => markAllMutation.mutate()} disabled={markAllMutation.isPending}>
            <Check size={14} /> Marcar todas como lidas
          </Button>
          <Button variant="outline" size="sm" onClick={handleClearAll} disabled={clearAllMutation.isPending || total === 0}>
            <Trash size={14} /> Limpar notificações
          </Button>
        </div>
      </div>
      {dialog}

      {/* Filtros */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[180px]">
          <MagnifyingGlass size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            value={search}
            onChange={e => { setSearch(e.target.value); setPage(0) }}
            placeholder="Buscar por título ou texto..."
            className="w-full h-9 pl-9 pr-3 rounded-xl border border-input bg-background text-sm focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
          />
        </div>
        <CustomSelect
          value={categoryFilter}
          onValueChange={v => { setCategoryFilter(v as typeof categoryFilter); setPage(0) }}
          options={[
            { value: 'all', label: 'Todas as categorias' },
            ...Object.entries(CATEGORY_LABELS).map(([value, label]) => ({ value, label })),
          ]}
        />
        <button
          onClick={() => { setUnreadOnly(v => !v); setPage(0) }}
          className={`h-9 px-3 rounded-xl text-sm font-semibold border transition-colors ${unreadOnly ? 'bg-brand-blue text-white border-brand-blue' : 'border-input hover:bg-muted'}`}
        >
          Só não lidas
        </button>
      </div>

      {/* Lista */}
      <div className="rounded-2xl border border-border/60 divide-y divide-border/40 overflow-hidden">
        {isLoading ? (
          <div className="py-16 text-center text-sm text-muted-foreground">Carregando...</div>
        ) : groups.length === 0 ? (
          <div className="py-16 text-center">
            <Bell size={32} className="text-muted-foreground/30 mx-auto mb-3" />
            <p className="text-sm text-muted-foreground">Nenhuma notificação encontrada</p>
          </div>
        ) : (
          groups.map((g) => {
            const head = g.items[0]
            const meta = notifMeta[head.type]
            const isBurst = g.items.length > 1
            const isOpen = expanded.has(head.id)
            const actionKind = (head.metadata as { action_kind?: string; lead_id?: string } | null)?.action_kind
            const actionLeadId = (head.metadata as { lead_id?: string } | null)?.lead_id
            const isNew = g.items.some(item => justArrived.has(item.id))

            return (
              <div key={head.id}>
                <div
                  className={`w-full text-left px-5 py-4 flex items-start gap-3 hover:bg-muted/40 transition-colors ${!head.read ? 'bg-brand-blue/3' : ''} ${isNew ? 'animate-fade-in ring-2 ring-inset ring-brand-blue/40 bg-brand-blue/5' : ''}`}
                >
                  <div className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 mt-0.5 ${meta.bg} ${meta.color}`}>
                    {meta.icon}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <button
                        className="text-left"
                        onClick={() => {
                          markReadMutation.mutate(g.items.filter(n => !n.read).map(n => n.id))
                          const safeLink = safeNotificationLink(head.link)
                          if (safeLink) window.location.href = safeLink
                        }}
                      >
                        <p className={`text-sm font-semibold leading-snug ${!head.read ? 'text-foreground' : 'text-foreground/80'}`}>
                          {isBurst ? `${g.items.length}× ${head.title}` : head.title}
                        </p>
                      </button>
                      <span className="text-[11px] text-muted-foreground flex-shrink-0 mt-0.5 whitespace-nowrap">
                        {timeAgo(head.created_at)}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                      {isBurst ? `${g.items.length} eventos similares agrupados — o mais recente: "${head.body}"` : head.body}
                    </p>

                    <div className="flex items-center gap-3 mt-2">
                      <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/70">
                        {CATEGORY_LABELS[categoryOf(head)]}
                      </span>
                      {!head.read && <span className="w-1.5 h-1.5 rounded-full bg-brand-blue" />}
                      {isBurst && (
                        <button
                          onClick={() => setExpanded(prev => {
                            const next = new Set(prev)
                            if (next.has(head.id)) next.delete(head.id); else next.add(head.id)
                            return next
                          })}
                          className="flex items-center gap-1 text-[11px] text-brand-blue hover:text-brand-navy"
                        >
                          {isOpen ? <CaretUp size={10} /> : <CaretDown size={10} />}
                          {isOpen ? 'Ocultar' : `Ver os ${g.items.length}`}
                        </button>
                      )}
                    </div>

                    {/* Notificações acionáveis — Fase 6: "Lead pediu para parar" traz os botões junto */}
                    {actionKind === 'confirm_optout' && actionLeadId && (
                      <div className="flex items-center gap-2 mt-3">
                        <Button size="sm" variant="destructive" onClick={() => handleConfirmOptOut(actionLeadId, head.id)}>
                          Confirmar opt-out
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => handleDismissPause(actionLeadId, head.id)}>
                          Foi engano
                        </Button>
                      </div>
                    )}

                    {isOpen && isBurst && (
                      <div className="mt-3 space-y-2 border-t border-border/40 pt-3">
                        {g.items.map(item => (
                          <div key={item.id} className="flex items-center justify-between text-xs text-muted-foreground">
                            <span>{item.body}</span>
                            <span className="flex-shrink-0 ml-3">{timeAgo(item.created_at)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )
          })
        )}
      </div>

      {/* Paginação */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between">
          <p className="text-xs text-muted-foreground">Página {page + 1} de {totalPages}</p>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setPage(p => Math.max(0, p - 1))} disabled={page === 0}>
              <CaretLeft size={14} /> Anterior
            </Button>
            <Button size="sm" variant="outline" onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))} disabled={page >= totalPages - 1}>
              Próxima <CaretRight size={14} />
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
