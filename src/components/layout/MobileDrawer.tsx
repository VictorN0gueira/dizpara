import { NavLink, useNavigate } from 'react-router-dom'
import {
  Robot, CalendarBlank, UsersThree, Funnel, FileText,
  PlugsConnected, CreditCard, Gear, SignOut, X, ChatsCircle,
} from '@phosphor-icons/react'
import { useAuth } from '@/contexts/AuthContext'
import { useOrg } from '@/contexts/OrgContext'
import { cn } from '@/lib/utils'
import { createPortal } from 'react-dom'
import type { PermissionKey } from '@/types/database'

interface MobileDrawerProps {
  open: boolean
  onClose: () => void
}

const allSecondaryItems: Array<{ label: string; href: string; icon: React.ElementType; permissionKey?: PermissionKey; requiresWhatsApp?: boolean }> = [
  { label: 'Grupos WhatsApp', href: '/whatsapp-groups', icon: ChatsCircle, permissionKey: 'can_manage_campaigns', requiresWhatsApp: true },
  { label: 'Automações',  href: '/automations',  icon: Robot,          permissionKey: 'can_access_automations' },
  { label: 'Calendário',  href: '/calendar',     icon: CalendarBlank,  permissionKey: 'can_access_calendar' },
  { label: 'Grupos',      href: '/groups',       icon: UsersThree },
  { label: 'Smart Lists', href: '/smart-lists',  icon: Funnel,         permissionKey: 'can_access_smart_lists' },
  { label: 'Formulários', href: '/forms',        icon: FileText,       permissionKey: 'can_manage_forms' },
  { label: 'Conexões',    href: '/connections',  icon: PlugsConnected, permissionKey: 'can_access_connections' },
  { label: 'Planos',      href: '/billing',      icon: CreditCard,     permissionKey: 'can_access_billing' },
  { label: 'Config.',     href: '/settings',     icon: Gear },
]

export function MobileDrawer({ open, onClose }: MobileDrawerProps) {
  const { user, signOut } = useAuth()
  const { hasPermission, canUseWhatsApp } = useOrg()
  const navigate = useNavigate()

  const visibleItems = allSecondaryItems.filter(item =>
    (item.permissionKey === undefined || hasPermission(item.permissionKey)) &&
    (!item.requiresWhatsApp || canUseWhatsApp)
  )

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
      <div className="absolute bottom-0 left-0 right-0 bg-white dark:bg-zinc-950 rounded-t-2xl shadow-2xl px-4 pt-4 pb-6">
        {/* Handle + close */}
        <div className="flex items-center justify-between mb-4">
          <div className="w-10 h-1 rounded-full bg-zinc-300 dark:bg-zinc-700 mx-auto" />
          <button
            onClick={onClose}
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
                  : 'text-muted-foreground hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-foreground',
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

        <div className="border-t border-zinc-100 dark:border-zinc-800 pt-3 flex items-center justify-between">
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
