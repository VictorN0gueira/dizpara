import { NavLink, useNavigate } from 'react-router-dom'
import {
  Robot, CalendarBlank, UsersThree, Funnel, FileText,
  PlugsConnected, CreditCard, Gear, SignOut,
} from '@phosphor-icons/react'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { cn } from '@/lib/utils'

interface MobileDrawerProps {
  open: boolean
  onClose: () => void
}

const secondaryItems = [
  { label: 'Automações',  href: '/automations',  icon: Robot },
  { label: 'Calendário',  href: '/calendar',     icon: CalendarBlank },
  { label: 'Grupos',      href: '/groups',       icon: UsersThree },
  { label: 'Smart Lists', href: '/smart-lists',  icon: Funnel },
  { label: 'Formulários', href: '/forms',        icon: FileText },
  { label: 'Conexões',    href: '/connections',  icon: PlugsConnected },
  { label: 'Planos',      href: '/billing',      icon: CreditCard },
  { label: 'Config.',     href: '/settings',     icon: Gear },
]

export function MobileDrawer({ open, onClose }: MobileDrawerProps) {
  const { user } = useAuth()
  const navigate = useNavigate()

  async function handleSignOut() {
    onClose()
    await supabase.auth.signOut()
    navigate('/login')
  }

  const displayName = (user?.user_metadata?.name as string | undefined) ?? user?.email ?? ''
  const initials = displayName
    .split(' ')
    .slice(0, 2)
    .map((n: string) => n[0] ?? '')
    .join('')
    .toUpperCase()

  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()}>
      <SheetContent side="bottom" className="h-auto max-h-[80dvh] rounded-t-2xl px-4 pt-4 pb-6">
        <SheetHeader className="sr-only">
          <SheetTitle>Menu</SheetTitle>
        </SheetHeader>

        <div className="grid grid-cols-4 gap-2 mb-4">
          {secondaryItems.map((item) => (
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
      </SheetContent>
    </Sheet>
  )
}
