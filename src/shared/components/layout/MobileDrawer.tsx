import { useEffect, useRef } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import {
  Robot, CalendarBlank, UsersThree, Funnel, FileText,
  PlugsConnected, CreditCard, Gear, SignOut, X, ChatsCircle,
  Broadcast, Bell, Crown, Buildings, ListChecks, Pulse, Megaphone,
  Newspaper, ChartLineUp, Code,
} from '@phosphor-icons/react'
import { useAuth } from '@/app/providers/AuthContext'
import { useOrg } from '@/app/providers/OrgContext'
import { usePlatformAdmin } from '@/shared/hooks/usePlatformAdmin'
import { cn } from '@/shared/lib/utils'
import { createPortal } from 'react-dom'
import type { PermissionKey } from '@/shared/types/database'

interface MobileDrawerProps {
  open: boolean
  onClose: () => void
}

// Fase 20.1 (ALTO): Radar e Notificações estavam ausentes de BottomNav E
// deste drawer — inacessíveis por navegação no mobile (só chegava quem
// digitasse a URL direto). Radar espelha o mesmo permissionKey da sidebar
// desktop (Sidebar.tsx). Notificações não tem permissionKey (a sineta do
// Header já é visível sem gate nenhum, mesmo em telas pequenas).
const allSecondaryItems: Array<{ label: string; href: string; icon: React.ElementType; permissionKey?: PermissionKey; requiresWhatsApp?: boolean }> = [
  { label: 'Radar',       href: '/radar',        icon: Broadcast,      permissionKey: 'can_access_radar' },
  { label: 'Notificações', href: '/notifications', icon: Bell },
  { label: 'Grupos WhatsApp', href: '/whatsapp-groups', icon: ChatsCircle, permissionKey: 'can_manage_campaigns', requiresWhatsApp: true },
  { label: 'Automações',  href: '/automations',  icon: Robot,          permissionKey: 'can_access_automations' },
  { label: 'Calendário',  href: '/calendar',     icon: CalendarBlank,  permissionKey: 'can_access_calendar' },
  { label: 'Grupos',      href: '/groups',       icon: UsersThree },
  { label: 'Smart Lists', href: '/smart-lists',  icon: Funnel,         permissionKey: 'can_access_smart_lists' },
  { label: 'Formulários', href: '/forms',        icon: FileText,       permissionKey: 'can_manage_forms' },
  { label: 'Conexões',    href: '/connections',  icon: PlugsConnected, permissionKey: 'can_access_connections' },
  { label: 'Planos',      href: '/billing',      icon: CreditCard,     permissionKey: 'can_access_billing' },
  { label: 'API e Integrações', href: '/api',  icon: Code,           permissionKey: 'can_manage_api_tokens' },
  { label: 'Config.',     href: '/settings',     icon: Gear },
]

// Fase 20.1: mesmo grupo /admin/* que a sidebar desktop mostra pra platform
// admin — sumia inteiro no mobile (sem entrada nenhuma neste drawer).
// Tarefa 11 (plano superadmin-financeiro, 2026-09-16): array estava
// desatualizado desde a criação de AdminBlog e AdminRadar (drawer nunca
// acompanhou essas telas) — completado aqui junto com a entrada nova de
// Financeiro, espelhando os grupos Admin/Gestão/Operação/Conteúdo da
// sidebar desktop (Sidebar.tsx).
const adminItems: Array<{ label: string; href: string; icon: React.ElementType }> = [
  { label: 'Visão Geral', href: '/admin/dashboard', icon: Crown },
  { label: 'Financeiro', href: '/admin/financeiro', icon: ChartLineUp },
  { label: 'Organizações', href: '/admin/orgs', icon: Buildings },
  { label: 'Usuários', href: '/admin/users', icon: UsersThree },
  { label: 'Auditoria', href: '/admin/audit', icon: ListChecks },
  { label: 'Sistema', href: '/admin/sistema', icon: Pulse },
  { label: 'Radar', href: '/admin/radar', icon: Broadcast },
  { label: 'Campanhas', href: '/admin/campanhas', icon: Megaphone },
  { label: 'Blog', href: '/admin/blog', icon: Newspaper },
]

export function MobileDrawer({ open, onClose }: MobileDrawerProps) {
  const { user, signOut } = useAuth()
  const { hasPermission, canUseWhatsApp } = useOrg()
  const { data: isPlatformAdmin } = usePlatformAdmin()
  const navigate = useNavigate()
  const panelRef = useRef<HTMLDivElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  const visibleItems = allSecondaryItems.filter(item =>
    (item.permissionKey === undefined || hasPermission(item.permissionKey)) &&
    (!item.requiresWhatsApp || canUseWhatsApp)
  )

  // Fase 20.2 (MÉDIO): drawer hand-rolado (não usa o Dialog do Radix) não
  // tinha nenhum dos comportamentos básicos de modal — Escape pra fechar,
  // lock de scroll do body (rolagem por trás continuava ativa), foco inicial
  // no botão de fechar, e trap de Tab pra não vazar foco pro conteúdo atrás.
  useEffect(() => {
    if (!open) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeButtonRef.current?.focus()

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        onClose()
        return
      }
      if (e.key !== 'Tab' || !panelRef.current) return
      const focusable = panelRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open, onClose])

  async function handleSignOut() {
    onClose()
    // Usa o signOut do AuthContext (limpa React Query cache + canais Realtime),
    // nao supabase.auth.signOut() direto — senao o cache/Realtime do usuario
    // anterior persistia ate um reload.
    await signOut()
    navigate('/auth')
  }

  const displayName = (user?.user_metadata?.name as string | undefined) ?? user?.email ?? ''
  const initials = displayName
    .split(' ')
    .slice(0, 2)
    .map((n: string) => n[0] ?? '')
    .join('')
    .toUpperCase()

  if (!open) return null

  return createPortal(
    <div className="fixed inset-0 z-50 md:hidden">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/50 backdrop-blur-sm"
        onClick={onClose}
      />

      {/* Drawer panel */}
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Menu"
        className="absolute bottom-0 left-0 right-0 bg-card rounded-t-2xl shadow-2xl px-4 pt-4 pb-6"
      >
        {/* Handle + close */}
        <div className="flex items-center justify-between mb-4">
          <div className="w-10 h-1 rounded-full bg-muted-foreground/30 mx-auto" />
          <button
            ref={closeButtonRef}
            onClick={onClose}
            aria-label="Fechar menu"
            className="p-1 rounded-lg text-muted-foreground hover:text-foreground transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        <div className="grid grid-cols-4 gap-2 mb-4">
          {visibleItems.map((item) => (
            <NavLink
              key={item.href}
              to={item.href}
              onClick={onClose}
              className={({ isActive }) => cn(
                'flex flex-col items-center gap-1.5 py-3 px-1 rounded-xl text-[11px] font-semibold transition-colors',
                isActive
                  ? 'bg-brand-cyan/10 text-brand-cyan'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              {({ isActive }) => (
                <>
                  <item.icon size={22} weight={isActive ? 'fill' : 'regular'} />
                  <span className="text-center leading-tight">{item.label}</span>
                </>
              )}
            </NavLink>
          ))}
        </div>

        {isPlatformAdmin && (
          <div className="grid grid-cols-4 gap-2 mb-4 pt-3 border-t border-border">
            {adminItems.map((item) => (
              <NavLink
                key={item.href}
                to={item.href}
                onClick={onClose}
                className={({ isActive }) => cn(
                  'flex flex-col items-center gap-1.5 py-3 px-1 rounded-xl text-[11px] font-semibold transition-colors',
                  isActive
                    ? 'bg-brand-cyan/10 text-brand-cyan'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                {({ isActive }) => (
                  <>
                    <item.icon size={22} weight={isActive ? 'fill' : 'regular'} />
                    <span className="text-center leading-tight">{item.label}</span>
                  </>
                )}
              </NavLink>
            ))}
          </div>
        )}

        <div className="border-t border-border pt-3 flex items-center justify-between">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-full bg-gradient-to-br from-brand-navy to-brand-blue flex items-center justify-center text-white text-xs font-bold flex-shrink-0">
              {initials}
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold truncate max-w-[180px]">{displayName}</p>
              <p className="text-xs text-muted-foreground truncate max-w-[180px]">{user?.email}</p>
            </div>
          </div>
          <button
            onClick={handleSignOut}
            className="flex items-center gap-1.5 text-sm text-red-500 hover:text-red-600 font-semibold px-3 py-1.5 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors flex-shrink-0"
          >
            <SignOut size={16} />
            Sair
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
