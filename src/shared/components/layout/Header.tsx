import { useState, useEffect, useRef } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useLocation, Link, useNavigate } from 'react-router-dom'
import {
  Bell, SignOut, CaretRight, Gear, Question,
  CheckCircle, WarningCircle, XCircle, Info,
  Check, Trash,
} from '@phosphor-icons/react'
import { useAuth } from '@/app/providers/AuthContext'
import { useOrg } from '@/app/providers/OrgContext'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'
import { Avatar, AvatarImage, AvatarFallback } from '@/shared/ui/avatar'
import { Button } from '@/shared/ui/button'
import { Progress } from '@/shared/ui/progress'
import { ThemeToggle } from '@/shared/ui/theme-toggle'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/shared/ui/dropdown-menu'
import { getInitials } from '@/shared/lib/utils'
import { toast } from 'sonner'
import type { DbNotification, NotificationType } from '@/shared/types/database'

interface Crumb {
  label: string
  href?: string
}

function getBreadcrumbs(pathname: string): Crumb[] {
  const segments = pathname.split('/').filter(Boolean)
  if (segments.length === 0) return [{ label: 'Dashboard' }]

  const rootLabels: Record<string, string> = {
    dashboard:         'Dashboard',
    leads:             'Leads',
    groups:            'Grupos de Leads',
    campaigns:         'Campanhas',
    'whatsapp-groups': 'Grupos WhatsApp',
    calendar:          'Calendário',
    automations:       'Automações',
    connections:       'Conexões',
    billing:           'Planos & Faturamento',
    settings:          'Configurações',
    radar:             'Radar de Oportunidades',
    pipeline:          'Pipeline',
    'smart-lists':     'Listas Inteligentes',
    forms:             'Formulários',
    notifications:     'Notificações',
    api:               'API e Integrações',
  }

  const root = segments[0]
  const rootLabel = rootLabels[root] ?? root
  if (segments.length === 1) return [{ label: rootLabel }]

  if (root === 'campaigns' && segments[1]) {
    return [
      { label: 'Campanhas', href: '/campaigns' },
      { label: 'Detalhes da campanha' },
    ]
  }
  if (root === 'groups' && segments[1]) {
    return [
      { label: 'Grupos de Leads', href: '/groups' },
      { label: 'Detalhes do grupo' },
    ]
  }
  return [{ label: rootLabel }]
}

// ── Ícone e cor por tipo de notificação ───────────────────────────────────────
const notifMeta: Record<NotificationType, { icon: React.ReactNode; color: string; bg: string }> = {
  success: {
    icon: <CheckCircle size={15} weight="fill" />,
    color: 'text-green-600',
    bg: 'bg-green-100 dark:bg-green-900/30',
  },
  warning: {
    icon: <WarningCircle size={15} weight="fill" />,
    color: 'text-amber-500',
    bg: 'bg-amber-100 dark:bg-amber-900/30',
  },
  error: {
    icon: <XCircle size={15} weight="fill" />,
    color: 'text-destructive',
    bg: 'bg-red-100 dark:bg-red-900/30',
  },
  info: {
    icon: <Info size={15} weight="fill" />,
    color: 'text-brand-blue',
    bg: 'bg-blue-100 dark:bg-blue-900/30',
  },
}

function timeAgo(iso: string): string {
  const diff = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (diff < 60) return 'agora'
  if (diff < 3600) return `${Math.floor(diff / 60)}min`
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`
  return `${Math.floor(diff / 86400)}d`
}

// ── Painel de Notificações ────────────────────────────────────────────────────
function NotificationBell() {
  const { org } = useOrg()
  const { user } = useAuth()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)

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
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications', org?.id] }),
  })

  const { data: notifications = [] } = useQuery<DbNotification[]>({
    queryKey: ['notifications', org?.id, user?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from('notifications')
        .select('*')
        .eq('org_id', org!.id)
        .or(`user_id.is.null,user_id.eq.${user!.id}`)
        .order('created_at', { ascending: false })
        .limit(20)
      return (data ?? []) as DbNotification[]
    },
    enabled: !!org?.id && !!user?.id,
    refetchInterval: 60_000,
    networkMode: 'always',
  })

  const unreadCount = notifications.filter(n => !n.read).length

  // Fase 6: abrir o sino NÃO marca nada como lido — isso apagava o rastro de
  // não-lidas antes do usuário sequer ver a lista. Marcar é sempre uma ação
  // explícita: clicar num item específico ou "Marcar todas" abaixo.
  const markOneMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('notifications').update({ read: true }).eq('id', id)
      if (error) throw error
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications', org?.id] }),
  })

  // Achado 16.4: `navigate` (useNavigate) não é referencialmente estável
  // entre trocas de rota nesta versão do react-router — mantê-lo nas deps
  // do efeito abaixo fazia o canal Realtime de notificações desinscrever e
  // reinscrever a cada navegação, gerando reconexões desnecessárias no
  // Supabase Realtime. Ref sincronizado a cada render resolve sem perder o
  // valor atual dentro do callback de clique do toast.
  const navigateRef = useRef(navigate)
  navigateRef.current = navigate

  // Realtime: nova notificação chega → atualiza lista + toast
  useEffect(() => {
    if (!org?.id) return
    const channel = supabase
      .channel(`notifications-${org.id}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: `org_id=eq.${org.id}`,
        },
        (payload) => {
          const notif = payload.new as DbNotification
          qc.setQueryData<DbNotification[]>(['notifications', org.id], (old = []) => [notif, ...old])
          // Som de notificação
          try { new Audio('/sounds/notification.mp3').play() } catch { /* autoplay bloqueado */ }
          // Toast com link para a campanha
          const toastFn = notif.type === 'success' ? toast.success
            : notif.type === 'warning' ? toast.warning
            : notif.type === 'error' ? toast.error
            : toast.info
          toastFn(notif.title, {
            description: notif.body ? notif.body.slice(0, 120) + (notif.body.length > 120 ? '…' : '') : undefined,
            action: notif.link
              ? { label: 'Ver', onClick: () => navigateRef.current(notif.link!) }
              : undefined,
            duration: 8000,
          })
        }
      )
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [org?.id, qc])

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="w-8 h-8 rounded-full relative" aria-label={unreadCount > 0 ? `Notificações (${unreadCount} não lidas)` : 'Notificações'}>
          <Bell size={16} />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 rounded-full bg-destructive text-white text-[9px] font-bold flex items-center justify-center px-1 leading-none">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" className="w-[min(320px,90vw)] rounded-xl shadow-xl p-0 overflow-hidden">
        {/* Cabeçalho */}
        <div className="px-4 py-3 border-b border-border/60 flex items-center justify-between">
          <div>
            <p className="text-sm font-semibold">Notificações</p>
            {unreadCount > 0 && (
              <p className="text-[10px] text-muted-foreground">{unreadCount} não lida{unreadCount > 1 ? 's' : ''}</p>
            )}
          </div>
          {unreadCount > 0 && (
            <button
              className="flex items-center gap-1 text-[11px] text-brand-blue hover:text-brand-navy transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              onClick={() => markAllMutation.mutate()}
              disabled={markAllMutation.isPending}
            >
              <Check size={11} weight="bold" className={markAllMutation.isPending ? 'animate-pulse' : ''} />
              {markAllMutation.isPending ? 'Marcando...' : 'Marcar todas'}
            </button>
          )}
        </div>

        {/* Lista */}
        <div className="max-h-80 overflow-y-auto divide-y divide-border/40">
          {notifications.length === 0 ? (
            <div className="py-10 text-center">
              <Bell size={28} className="text-muted-foreground/30 mx-auto mb-2" />
              <p className="text-xs text-muted-foreground">Nenhuma notificação ainda</p>
            </div>
          ) : (
            notifications.map(n => {
              const meta = notifMeta[n.type]
              return (
                <button
                  key={n.id}
                  className={`w-full text-left px-4 py-3 flex items-start gap-3 hover:bg-muted/50 transition-colors ${!n.read ? 'bg-brand-blue/3' : ''}`}
                  onClick={() => {
                    if (!n.read) markOneMutation.mutate(n.id)
                    if (n.link) { navigate(n.link); setOpen(false) }
                  }}
                >
                  {/* Ícone */}
                  <div className={`w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0 mt-0.5 ${meta.bg} ${meta.color}`}>
                    {meta.icon}
                  </div>
                  {/* Conteúdo */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-1">
                      <p className={`text-xs font-semibold leading-snug ${!n.read ? 'text-foreground' : 'text-foreground/80'}`}>
                        {n.title}
                      </p>
                      <span className="text-[10px] text-muted-foreground flex-shrink-0 mt-0.5">
                        {timeAgo(n.created_at)}
                      </span>
                    </div>
                    <p className="text-[11px] text-muted-foreground mt-0.5 leading-relaxed line-clamp-2">
                      {n.body}
                    </p>
                  </div>
                  {/* Bolinha de não lida */}
                  {!n.read && (
                    <div className="w-1.5 h-1.5 rounded-full bg-brand-blue flex-shrink-0 mt-1.5" />
                  )}
                </button>
              )
            })
          )}
        </div>

        <div className="px-4 py-2 border-t border-border/60 flex items-center justify-between gap-2">
          <button
            className="text-[11px] font-semibold text-brand-blue hover:text-brand-navy transition-colors"
            onClick={() => { navigate('/notifications'); setOpen(false) }}
          >
            Ver todas as notificações
          </button>
          {notifications.length > 0 && (
            <button
              className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-destructive transition-colors"
              onClick={async () => {
                if (!org?.id || !user?.id) return
                const { error } = await supabase.from('notifications').delete().eq('org_id', org.id).or(`user_id.is.null,user_id.eq.${user.id}`)
                if (error) { toast.error('Erro ao limpar notificações'); return }
                qc.setQueryData(['notifications', org.id, user.id], [])
                toast.success('Notificações limpas')
                setOpen(false)
              }}
            >
              <Trash size={11} />
              Limpar todas
            </button>
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// ── Header principal ──────────────────────────────────────────────────────────
export default function Header() {
  const { user, signOut } = useAuth()
  const {
    org, leadsUsed, leadsLimit, extraLeads, leadsPercent, daysUntilReset, cycleResetDate,
    whatsappCampaignsUsed, whatsappCampaignLimit, whatsappCampaignPercent, whatsappCampaignDaysUntilReset, whatsappCampaignCycleResetDate,
  } = useOrg()
  const location = useLocation()

  const breadcrumbs = getBreadcrumbs(location.pathname)
  const name = (user?.user_metadata?.name as string | undefined) ?? user?.email ?? ''
  const initials = getInitials(name || 'U')
  const avatarUrl = (user?.user_metadata?.avatar_url as string | undefined) ?? null

  return (
    <header className="h-[60px] border-b border-zinc-200/60 dark:border-zinc-800/60 bg-white/95 dark:bg-zinc-950/95 flex items-center justify-between px-4 md:px-6 gap-4 sticky top-0 z-30">
      {/* Breadcrumb */}
      <nav className="flex items-center gap-1 text-sm min-w-0">
        {breadcrumbs.map((crumb, i) => (
          <div key={i} className="flex items-center gap-1 min-w-0">
            {i > 0 && <CaretRight size={12} className="text-muted-foreground/40 flex-shrink-0" />}
            {crumb.href ? (
              <Link
                to={crumb.href}
                className="text-muted-foreground hover:text-foreground transition-colors truncate text-sm"
              >
                {crumb.label}
              </Link>
            ) : (
              <span className="truncate font-semibold text-foreground">
                {crumb.label}
              </span>
            )}
          </div>
        ))}
      </nav>

      <div className="flex items-center gap-2 ml-auto flex-shrink-0">
        {/* Usage bar */}
        {org && (
          <div className="hidden md:flex items-center gap-2.5 bg-muted/50 rounded-full px-3 py-1.5 border border-border/50">
            <div className="flex flex-col gap-0.5 min-w-[140px]">
              <div className="flex justify-between items-center">
                <span className="text-[10px] text-muted-foreground font-medium">Leads</span>
                <span className="text-[10px] text-muted-foreground tabular-nums">
                  {leadsUsed}/{leadsLimit}
                  {extraLeads > 0 && <span className="text-brand-cyan"> +{extraLeads}</span>}
                </span>
              </div>
              <Progress
                value={leadsPercent}
                className={`h-1 ${leadsPercent > 90 ? '[&>div]:bg-destructive' : leadsPercent > 70 ? '[&>div]:bg-amber-500' : '[&>div]:bg-brand-cyan'}`}
              />
              <span className="text-[9px] tabular-nums" style={{
                color: daysUntilReset !== null && daysUntilReset <= 3 ? '#f59e0b' : '#9ca3af',
              }}>
                {daysUntilReset === null
                  ? 'Inicia na 1ª captura'
                  : daysUntilReset === 0
                    ? 'Renova no próximo uso'
                    : `Renova em ${daysUntilReset}d · ${cycleResetDate?.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}`
                }
              </span>
            </div>
          </div>
        )}

        {/* Cota de campanhas de WhatsApp — só quando o plano inclui WhatsApp */}
        {org && whatsappCampaignLimit > 0 && (
          <div className="hidden md:flex items-center gap-2.5 bg-muted/50 rounded-full px-3 py-1.5 border border-border/50">
            <div className="flex flex-col gap-0.5 min-w-[140px]">
              <div className="flex justify-between items-center">
                <span className="text-[10px] text-muted-foreground font-medium">Campanhas WA</span>
                <span className="text-[10px] text-muted-foreground tabular-nums">
                  {whatsappCampaignsUsed}/{whatsappCampaignLimit}
                </span>
              </div>
              <Progress
                value={whatsappCampaignPercent}
                className={`h-1 ${whatsappCampaignPercent > 90 ? '[&>div]:bg-destructive' : whatsappCampaignPercent > 70 ? '[&>div]:bg-amber-500' : '[&>div]:bg-brand-cyan'}`}
              />
              <span className="text-[9px] tabular-nums" style={{
                color: whatsappCampaignDaysUntilReset !== null && whatsappCampaignDaysUntilReset <= 3 ? '#f59e0b' : '#9ca3af',
              }}>
                {whatsappCampaignDaysUntilReset === null
                  ? 'Renova no próximo uso'
                  : `Renova em ${whatsappCampaignDaysUntilReset}d · ${whatsappCampaignCycleResetDate?.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}`
                }
              </span>
            </div>
          </div>
        )}

        <ThemeToggle />

        {/* Central de ajuda */}
        <Link
          to="/ajuda"
          data-tour="header-help"
          aria-label="Central de ajuda"
          className="flex items-center justify-center h-9 w-9 rounded-full hover:bg-muted/60 transition-colors"
        >
          <Question size={18} />
        </Link>

        {/* Sino de notificações */}
        <NotificationBell />

        {/* Menu do usuário */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button className="flex items-center gap-2 rounded-full hover:opacity-80 transition-opacity outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Avatar className="h-8 w-8 ring-2 ring-brand-cyan/20">
                {avatarUrl && <AvatarImage src={avatarUrl} alt={name} className="object-cover" />}
                <AvatarFallback className="bg-gradient-to-br from-brand-navy to-brand-blue text-white text-xs font-bold">
                  {initials}
                </AvatarFallback>
              </Avatar>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52 rounded-xl shadow-lg">
            <DropdownMenuLabel className="font-normal px-3 py-2">
              <div className="flex items-center gap-2.5">
                <Avatar className="h-9 w-9">
                  {avatarUrl && <AvatarImage src={avatarUrl} alt={name} className="object-cover" />}
                  <AvatarFallback className="bg-gradient-to-br from-brand-navy to-brand-blue text-white text-xs font-bold">
                    {initials}
                  </AvatarFallback>
                </Avatar>
                <div className="min-w-0">
                  <p className="text-sm font-semibold truncate">{name}</p>
                  <p className="text-[11px] text-muted-foreground truncate">{user?.email}</p>
                </div>
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link to="/settings" className="cursor-pointer">
                <Gear size={15} />
                Configurações
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link to="/ajuda" className="cursor-pointer">
                <Question size={15} />
                Ajuda
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={signOut}
              className="text-destructive focus:text-destructive cursor-pointer"
            >
              <SignOut size={15} />
              Sair da conta
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  )
}
