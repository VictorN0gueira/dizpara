import {
  ChartBar,
  Users,
  UsersThree,
  MegaphoneSimple,
  CalendarBlank,
  PlugsConnected,
  CreditCard,
  Gear,
  Robot,
  Star,
  Funnel,
  FileText,
  Kanban,
  Broadcast,
  ChatsCircle,
  Code,
} from '@phosphor-icons/react'
import type { ElementType } from 'react'
import type { PermissionKey } from '@/shared/types/database'

// Menu principal da Sidebar, em módulo próprio (sem JSX nem hooks) para o teste de paridade do tour guiado
// (src/features/tour/tour-steps.test.ts) conseguir importar a lista real: cada item com `tour` tem que ter, em
// TOUR_STEPS, um passo com o MESMO `requiresPermission` que o `permissionKey` que esconde o item aqui.

export interface NavItem {
  label: string
  href: string
  icon: ElementType
  permissionKey?: PermissionKey
  requiresWhatsApp?: boolean
  /** Âncora do tour guiado (data-tour). Só nos itens do tour; os demais ficam undefined. */
  tour?: string
}

export interface NavGroup {
  label: string
  items: NavItem[]
  accent?: 'purple'
}

export const navGroups: NavGroup[] = [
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
      { label: 'API e Integrações', href: '/api', icon: Code, permissionKey: 'can_manage_api_tokens', tour: 'nav-api' },
      { label: 'Configurações', href: '/settings', icon: Gear, tour: 'nav-settings' },
    ],
  },
]
