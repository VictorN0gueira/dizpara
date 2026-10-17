import { useState, useEffect } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import {
  ChartBar,
  Users,
  UsersThree,
  MegaphoneSimple,
  CalendarBlank,
  PlugsConnected,
  CreditCard,
  Gear,
  CaretLeft,
  CaretRight,
  CaretDown,
  Lightning,
  Robot,
  Crown,
  Buildings,
  ListChecks,
  Shield,
  Star,
  Funnel,
  FileText,
  Kanban,
  Broadcast,
  ChatsCircle,
  Pulse,
  Megaphone,
  Newspaper,
  ChartLineUp,
  Code,
} from '@phosphor-icons/react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'
import { cn } from '@/shared/lib/utils'
import { useOrg } from '@/app/providers/OrgContext'
import { useAuth } from '@/app/providers/AuthContext'
import { usePlatformAdmin } from '@/shared/hooks/usePlatformAdmin'
import { Logo } from '@/shared/ui/Logo'
import { prefetchRoute } from '@/shared/lib/prefetchRoutes'
import type { PermissionKey } from '@/shared/types/database'

interface NavItem {
  label: string
  href: string
  icon: React.ElementType
  permissionKey?: PermissionKey
  requiresWhatsApp?: boolean
  /** Âncora do tour guiado (data-tour). Só nos itens do tour; os demais ficam undefined. */
  tour?: string
}

interface NavGroup {
  label: string
  items: NavItem[]
  accent?: 'purple'
}

const navGroups: NavGroup[] = [
  {
    label: 'Visão Geral',
    items: [
      { label: 'Dashboard', href: '/dashboard', icon: ChartBar, tour: 'nav-dashboard' },
    ],
  },
  {
    label: 'Prospecção',
    items: [
      { label: 'Leads', href: '/leads', icon: Users, tour: 'nav-leads' },
      { label: 'Radar', href: '/radar', icon: Broadcast, permissionKey: 'can_access_radar' },
      { label: 'Pipeline', href: '/pipeline', icon: Kanban, permissionKey: 'can_access_pipeline', tour: 'nav-pipeline' },
      { label: 'Favoritos', href: '/leads?fav=true', icon: Star },
      { label: 'Grupos', href: '/groups', icon: UsersThree },
      { label: 'Smart Lists', href: '/smart-lists', icon: Funnel, permissionKey: 'can_access_smart_lists' },
      { label: 'Formulários', href: '/forms', icon: FileText, permissionKey: 'can_manage_forms' },
    ],
  },
  {
    label: 'Campanhas',
    items: [
      { label: 'Campanhas', href: '/campaigns', icon: MegaphoneSimple, permissionKey: 'can_manage_campaigns', tour: 'nav-campaigns' },
      { label: 'Grupos Wpp', href: '/whatsapp-groups', icon: ChatsCircle, permissionKey: 'can_manage_campaigns', requiresWhatsApp: true },
      { label: 'Calendário', href: '/calendar', icon: CalendarBlank, permissionKey: 'can_access_calendar' },
      { label: 'Automações', href: '/automations', icon: Robot, permissionKey: 'can_access_automations', tour: 'nav-automations' },
    ],
  },
  {
    label: 'Sistema',
    items: [
      { label: 'Conexões', href: '/connections', icon: PlugsConnected, permissionKey: 'can_access_connections', tour: 'nav-connections' },
      { label: 'Planos', href: '/billing', icon: CreditCard, permissionKey: 'can_access_billing' },
      { label: 'API e Integrações', href: '/api', icon: Code, permissionKey: 'can_manage_api_tokens' },
      { label: 'Configurações', href: '/settings', icon: Gear, tour: 'nav-settings' },
    ],
  },
]

const planLabels: Record<string, string> = {
  basico: 'Básico',
  inicial: 'Starter',
  pro: 'Pro',
  business: 'Business',
}

// Dividido em 4 grupos (era 1 grupo flat com 7 itens) — reaproveita a
// MESMA infraestrutura de colapso que os grupos do usuário comum já usam
// (collapsedGroups/toggleGroup, adiante neste arquivo). Nomes escolhidos
// pra NÃO colidir com os labels dos grupos do usuário comum ('Visão
// Geral' linha 57, 'Sistema' linha 84 deste arquivo) — cada grupo usa
// group.label como key do React E como chave da Set de colapso, então
// reusar esses nomes faria o grupo admin colapsar/expandir junto com o
// grupo do usuário comum de mesmo nome.
const adminGroups: NavGroup[] = [
  {
    label: 'Admin',
    accent: 'purple',
    items: [
      { label: 'Visão Geral', href: '/admin/dashboard', icon: Crown },
      { label: 'Financeiro', href: '/admin/financeiro', icon: ChartLineUp },
    ],
  },
  {
    label: 'Gestão',
    accent: 'purple',
    items: [
      { label: 'Organizações', href: '/admin/orgs', icon: Buildings },
      { label: 'Usuários', href: '/admin/users', icon: UsersThree },
    ],
  },
  {
    label: 'Operação',
    accent: 'purple',
    items: [
      { label: 'Sistema', href: '/admin/sistema', icon: Pulse },
      { label: 'Auditoria', href: '/admin/audit', icon: ListChecks },
      { label: 'Radar', href: '/admin/radar', icon: Broadcast },
    ],
  },
  {
    label: 'Conteúdo',
    accent: 'purple',
    items: [
      { label: 'Campanhas', href: '/admin/campanhas', icon: Megaphone },
      { label: 'Blog', href: '/admin/blog', icon: Newspaper },
    ],
  },
]

function isItemActive(href: string, pathname: string, search: string) {
  // /leads?fav=true e /leads sem query sao DUAS entradas distintas no menu
  if (href === '/leads?fav=true') return pathname === '/leads' && search.includes('fav=true')
  if (href === '/leads')          return pathname === '/leads' && !search.includes('fav=true')
  if (href === '/campaigns') return pathname === '/campaigns' || pathname.startsWith('/campaigns/')
  if (href === '/groups')    return pathname === '/groups'    || pathname.startsWith('/groups/')
  if (href === '/whatsapp-groups') return pathname.startsWith('/whatsapp-groups')
  if (href === '/admin/orgs') return pathname === '/admin/orgs' || pathname.startsWith('/admin/orgs/')
  return pathname === href
}

export default function Sidebar() {
  const [collapsed, setCollapsed] = useState(false)
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => {
    try {
      const saved = localStorage.getItem('sidebar-collapsed-groups')
      return saved ? new Set<string>(JSON.parse(saved) as string[]) : new Set()
    } catch {
      return new Set()
    }
  })
  const location = useLocation()
  const { org, leadsUsed, leadsLimit, leadsPercent, plan, needsPlan, isAdmin, hasPermission, canUseWhatsApp } = useOrg()
  const { user } = useAuth()
  const { data: isPlatformAdmin } = usePlatformAdmin()

  // Contador de favoritos per-user (compartilha cache com Leads.tsx)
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
  const favoriteCount = userFavData?.length ?? 0

  // Status WhatsApp — indicador visual no item Conexões
  // null = sem instâncias cadastradas (dot oculto)
  // true = pelo menos uma conectada (verde)
  // false = instâncias existem mas nenhuma conectada (vermelho)
  const { data: whatsappStatus } = useQuery({
    queryKey: ['sidebar-whatsapp-status', org?.id],
    queryFn: async () => {
      const { data, count } = await supabase
        .from('whatsapp_instances')
        .select('status', { count: 'exact' })
        .eq('org_id', org!.id)
      if ((count ?? 0) === 0) return { connected: null }
      const hasConnected = (data ?? []).some(i => i.status === 'connected')
      return { connected: hasConnected }
    },
    staleTime: 60_000,
    refetchInterval: 60_000,
    enabled: !!org?.id && isAdmin,
  })
  const whatsappConnected = whatsappStatus?.connected ?? null
  // Filtra itens do menu com base nas permissões granulares do usuário.
  // Itens sem permissionKey são sempre visíveis (Dashboard, Leads, Grupos, Config.).
  const filteredNavGroups = navGroups.map(group => ({
    ...group,
    items: group.items.filter(item =>
      (item.permissionKey === undefined || hasPermission(item.permissionKey)) &&
      (!item.requiresWhatsApp || canUseWhatsApp)
    ),
  }))
  const groups = isPlatformAdmin ? [...filteredNavGroups, ...adminGroups] : filteredNavGroups

  // Auto-expande o grupo que contém a rota ativa (e.g., ao navegar via BottomNav)
  useEffect(() => {
    const allGroups = isPlatformAdmin ? [...navGroups, ...adminGroups] : navGroups
    for (const group of allGroups) {
      const hasActive = group.items.some(item =>
        isItemActive(item.href, location.pathname, location.search)
      )
      if (hasActive) {
        setCollapsedGroups(prev => {
          if (!prev.has(group.label)) return prev // já expandido, sem re-render
          const next = new Set(prev)
          next.delete(group.label)
          return next
        })
      }
    }
  }, [location.pathname, location.search, isPlatformAdmin])

  // Persiste no localStorage — sobrevive a reloads (localStorage NÃO é afetado por Clear Cache de rede)
  useEffect(() => {
    localStorage.setItem('sidebar-collapsed-groups', JSON.stringify([...collapsedGroups]))
  }, [collapsedGroups])

  function toggleGroup(label: string) {
    setCollapsedGroups(prev => {
      const next = new Set(prev)
      if (next.has(label)) next.delete(label)
      else next.add(label)
      return next
    })
  }

  return (
    <aside
      className={cn(
        'relative h-full flex-col bg-card border-r border-border transition-all duration-300 ease-in-out select-none flex-shrink-0',
        'hidden md:flex',
        collapsed ? 'w-[56px]' : 'w-[220px]',
      )}
    >
      {/* Logo */}
      <div className={cn(
        'flex items-center h-[60px] border-b border-border flex-shrink-0',
        collapsed ? 'justify-center px-0' : 'px-5 gap-2.5',
      )}>
        <Logo variant="badge" size={32} className="shadow-sm" />
        {!collapsed && (
          <span className="font-extrabold text-base text-foreground tracking-tight">
            DizPara
          </span>
        )}
      </div>

      {/* Nav */}
      <nav className={cn(
        'flex-1 overflow-y-auto overflow-x-hidden py-3',
        collapsed ? 'px-2 space-y-0' : 'px-3 space-y-4',
      )}>
        {(() => { const firstAdminIdx = groups.findIndex(g => g.accent === 'purple'); return groups.map((group, groupIndex) => {
          const isAdminGrp = group.accent === 'purple'
          const isGroupCollapsed = !collapsed && collapsedGroups.has(group.label)

          return (
          <div key={group.label} className={cn(!collapsed && isAdminGrp && groupIndex === firstAdminIdx ? 'pt-2 mt-2 border-t border-purple-500/20' : '')}>
            {/* Separador entre grupos no modo colapsado */}
            {collapsed && groupIndex > 0 && (
              <div className={cn(
                'my-2 mx-1 h-px',
                isAdminGrp
                  ? 'bg-purple-200 dark:bg-purple-800/50'
                  : 'bg-border',
              )} />
            )}

            {/* Label do grupo — só no modo expandido */}
            {!collapsed && (
              <button
                onClick={() => toggleGroup(group.label)}
                className={cn(
                  'w-full text-[10px] font-black uppercase tracking-[0.13em] px-2 mb-1',
                  'flex items-center justify-between gap-1 rounded-md py-0.5',
                  'hover:bg-muted active:opacity-70 transition-colors cursor-pointer',
                  isAdminGrp
                    ? 'text-purple-500 dark:text-purple-400'
                    : 'text-muted-foreground',
                )}
              >
                <span className="flex items-center gap-1">
                  {isAdminGrp && <Shield size={10} weight="fill" />}
                  {group.label}
                </span>
                {isGroupCollapsed
                  ? <CaretRight size={10} weight="bold" className={cn(
                      'flex-shrink-0',
                      isAdminGrp ? 'text-purple-400 dark:text-purple-500' : 'text-muted-foreground',
                    )} />
                  : <CaretDown  size={10} weight="bold" className={cn(
                      'flex-shrink-0',
                      isAdminGrp ? 'text-purple-400 dark:text-purple-500' : 'text-muted-foreground',
                    )} />
                }
              </button>
            )}

            {/* Container animado — grid-template-rows */}
            <div
              className="overflow-hidden"
              style={{
                display: 'grid',
                gridTemplateRows: isGroupCollapsed ? '0fr' : '1fr',
                transition: 'grid-template-rows 0.2s ease',
              }}
            >
              <div className="min-h-0 overflow-hidden">
                <div className={collapsed ? 'space-y-0.5' : 'space-y-0.5'}>
                  {group.items.map((item) => {
                    const active = isItemActive(item.href, location.pathname, location.search)
                    const isFavoritos = item.href === '/leads?fav=true'
                    const isConexoes = item.href === '/connections'
                    const showBadge = isFavoritos && favoriteCount > 0 && !collapsed
                    const showWhatsappDot = isConexoes && isAdmin && whatsappConnected !== null
                    return (
                      <NavLink
                        key={item.href}
                        to={item.href}
                        data-tour={item.tour}
                        title={collapsed
                          ? isConexoes && showWhatsappDot
                            ? `Conexões — WhatsApp ${whatsappConnected ? 'conectado' : 'desconectado'}`
                            : item.label
                          : undefined}
                        onMouseEnter={() => prefetchRoute(item.href)}
                        onFocus={() => prefetchRoute(item.href)}
                        className={cn(
                          'flex items-center rounded-lg text-sm font-semibold transition-all duration-150 group',
                          collapsed
                            ? 'justify-center w-9 h-9 mx-auto p-0'
                            : 'px-2.5 py-2',
                          active
                            ? isAdminGrp
                              ? 'bg-purple-600 text-white shadow-sm'
                              : 'bg-brand-navy text-white shadow-sm'
                            : isAdminGrp
                              ? 'text-purple-600/80 dark:text-purple-400/80 hover:bg-purple-500/10 hover:text-purple-600 dark:hover:text-purple-300'
                              : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                        )}
                      >
                        <span className={cn('relative flex-shrink-0', !collapsed && 'mr-2.5')}>
                          <item.icon
                            size={collapsed ? 17 : 18}
                            weight={active || (isFavoritos && favoriteCount > 0) ? 'fill' : 'regular'}
                            className={cn(
                              'transition-colors',
                              active
                                ? 'text-white'
                                : isFavoritos && favoriteCount > 0
                                  ? 'text-amber-400'
                                  : isAdminGrp
                                    ? 'text-purple-500/70 dark:text-purple-400/70 group-hover:text-purple-600 dark:group-hover:text-purple-300'
                                    : 'text-muted-foreground group-hover:text-foreground',
                            )}
                          />
                          {showWhatsappDot && collapsed && (
                            <span className={cn(
                              'absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full border border-card',
                              whatsappConnected ? 'bg-green-500' : 'bg-red-400',
                            )} />
                          )}
                        </span>
                        {!collapsed && (
                          <span className="truncate flex-1">{item.label}</span>
                        )}
                        {showBadge && (
                          <span className={cn(
                            'ml-1 text-[10px] font-bold tabular-nums px-1.5 py-0.5 rounded-full',
                            active ? 'bg-white/20 text-white' : 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
                          )}>
                            {favoriteCount}
                          </span>
                        )}
                        {showWhatsappDot && !collapsed && (
                          <span className={cn(
                            'ml-auto w-2 h-2 rounded-full flex-shrink-0',
                            whatsappConnected ? 'bg-green-500' : 'bg-red-400',
                          )} />
                        )}
                      </NavLink>
                    )
                  })}
                </div>
              </div>
            </div>
          </div>
          )
        }) })()}
      </nav>

      {/* Usage + Plan */}
      {!collapsed && org && (
        <div className="px-3 py-3 border-t border-border space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-muted-foreground font-medium">Leads este mês</span>
            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-muted text-muted-foreground font-bold">
              {planLabels[plan]}
            </span>
          </div>
          <div>
            <div className="h-1.5 bg-muted rounded-full overflow-hidden">
              <div
                className={cn(
                  'h-full rounded-full transition-all',
                  leadsPercent > 90 ? 'bg-red-400' : leadsPercent > 70 ? 'bg-amber-400' : 'bg-brand-cyan',
                )}
                style={{ width: `${Math.min(leadsPercent, 100)}%` }}
              />
            </div>
            <p className="text-[10px] text-muted-foreground mt-1">
              {leadsUsed.toLocaleString('pt-BR')} / {leadsLimit.toLocaleString('pt-BR')} leads
            </p>
          </div>
        </div>
      )}

      {/* CTA dinamico */}
      {!collapsed && isAdmin && (needsPlan || plan === 'inicial' || plan === 'basico') && (
        <NavLink
          to="/billing"
          className="mx-3 mb-3 flex items-center gap-2 rounded-xl px-3 py-2.5 transition-colors border"
          style={{
            background: needsPlan ? 'rgba(245,158,11,0.08)' : 'hsl(var(--muted))',
            borderColor: needsPlan ? 'rgba(245,158,11,0.30)' : 'hsl(var(--border))',
          }}
        >
          <Lightning size={14} weight="fill" className={needsPlan ? 'text-amber-500 flex-shrink-0' : 'text-brand-blue flex-shrink-0'} />
          <div className="min-w-0">
            <p className={`text-[11px] font-bold leading-tight ${needsPlan ? 'text-amber-700 dark:text-amber-400' : 'text-brand-navy dark:text-brand-blue'}`}>
              {needsPlan ? 'Assinar agora' : 'Fazer upgrade'}
            </p>
            <p className="text-[10px] text-muted-foreground leading-tight">
              {needsPlan ? 'Ativar sua conta' : 'WhatsApp + mais leads'}
            </p>
          </div>
        </NavLink>
      )}

      {/* Collapse toggle — no vão real entre a logo (centrada nos 60px do
          cabeçalho, termina em ~45.5px medido via Playwright contra produção)
          e o primeiro ícone de nav (começa em ~72px, py-3 depois da borda do
          cabeçalho). Nem em top-68px (colidia com o primeiro item ativo) nem
          em top-19px (colidia com a própria logo) — esse vão de ~26px entre
          os dois é o único lugar sem nenhum conteúdo por baixo. Botão
          reduzido de 22px pra 18px de diâmetro pra abrir folga confortável
          dos dois lados (antes a folga real era de 1-3px, frágil a qualquer
          variação de zoom/DPI). */}
      <button
        onClick={() => setCollapsed(!collapsed)}
        className="absolute -right-[10px] top-[50px] w-[18px] h-[18px] rounded-full bg-card border border-border flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors shadow-sm z-40"
        title={collapsed ? 'Expandir menu' : 'Recolher menu'}
      >
        {collapsed ? <CaretRight size={9} /> : <CaretLeft size={9} />}
      </button>
    </aside>
  )
}
