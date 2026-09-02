import { NavLink } from 'react-router-dom'
import { ChartBar, Users, Kanban, MegaphoneSimple, List } from '@phosphor-icons/react'
import { cn } from '@/shared/lib/utils'
import { useOrg } from '@/app/providers/OrgContext'
import type { PermissionKey } from '@/shared/types/database'

interface BottomNavProps {
  onMoreClick: () => void
}

const allMainItems: Array<{ label: string; href: string; icon: React.ElementType; permissionKey?: PermissionKey }> = [
  { label: 'Dashboard', href: '/dashboard', icon: ChartBar },
  { label: 'Leads',     href: '/leads',     icon: Users },
  { label: 'Pipeline',  href: '/pipeline',  icon: Kanban,          permissionKey: 'can_access_pipeline' },
  { label: 'Campanhas', href: '/campaigns', icon: MegaphoneSimple, permissionKey: 'can_manage_campaigns' },
]

export function BottomNav({ onMoreClick }: BottomNavProps) {
  const { hasPermission } = useOrg()
  const visibleItems = allMainItems.filter(item =>
    item.permissionKey === undefined || hasPermission(item.permissionKey)
  )

  return (
    <nav className="fixed bottom-0 left-0 right-0 z-40 md:hidden bg-white dark:bg-zinc-950 border-t border-zinc-200 dark:border-zinc-800 flex items-stretch h-16">
      {visibleItems.map((item) => (
        <NavLink
          key={item.href}
          to={item.href}
          className={({ isActive }) => cn(
            'flex-1 flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold transition-colors min-h-0',
            isActive
              ? 'text-brand-cyan bg-brand-cyan/10'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {({ isActive }) => (
            <>
              <item.icon size={22} weight={isActive ? 'fill' : 'regular'} />
              <span>{item.label}</span>
            </>
          )}
        </NavLink>
      ))}
      <button
        onClick={onMoreClick}
        className="flex-1 flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold text-muted-foreground hover:text-foreground transition-colors"
      >
        <List size={22} />
        <span>Mais</span>
      </button>
    </nav>
  )
}
