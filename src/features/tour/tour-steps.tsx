import type { ReactNode } from 'react'
import {
  Rocket,
  SquaresFour,
  Users,
  MagnifyingGlass,
  Kanban,
  Megaphone,
  Robot,
  PlugsConnected,
  Gear,
  Question,
  type Icon,
} from '@phosphor-icons/react'
import type { PermissionKey, OrgRole } from '@/shared/types/database'
import { P } from '@/shared/ui/content'

// Arquivo .tsx (não .ts) porque os corpos dos passos são JSX (<P>...</P>).
// Mudou o fluxo do tour de forma relevante (passo novo/removido, alvo trocado)? Suba a versão.
export const TOUR_VERSION = '2026-10-17-1'

export type TourStep = {
  id: string
  target?: string                // seletor CSS; ausente = step centralizado sem âncora
  title: string
  body: ReactNode
  placement: 'top' | 'right' | 'bottom' | 'left' | 'auto'
  // Tipo do próprio Phosphor (e não um ComponentType<{ size?: number }> genérico): o `size` dos ícones é
  // `string | number` e a bolha usa `weight="fill"`, que um tipo mais estreito não aceitaria.
  icon: Icon
  requiresRole?: OrgRole[]
  requiresPermission?: PermissionKey
  routeOnEnter?: string
}

export const TOUR_STEPS: TourStep[] = [
  {
    id: 'welcome',
    title: 'Bem-vindo ao DizPara!',
    body: <P>Vamos te mostrar rapidinho onde ficam as principais ferramentas da plataforma. Leva menos de 2 minutos — você pode pular a qualquer momento e refazer depois, quando quiser, pela Central de Ajuda.</P>,
    placement: 'auto',
    icon: Rocket,
  },
  {
    id: 'nav-dashboard',
    target: '[data-tour="nav-dashboard"]',
    title: 'Seu painel',
    body: <P>Aqui você acompanha os principais indicadores da sua conta: leads capturados, campanhas enviadas e o desempenho geral.</P>,
    placement: 'right',
    icon: SquaresFour,
  },
  {
    id: 'nav-leads',
    target: '[data-tour="nav-leads"]',
    title: 'Seus leads',
    body: <P>Todos os contatos que você capturou ou importou ficam aqui. Dá pra filtrar, marcar favoritos e organizar em grupos.</P>,
    placement: 'right',
    icon: Users,
  },
  {
    id: 'btn-search-leads',
    target: '[data-tour="btn-search-leads"]',
    title: 'Capture leads do Google Maps',
    body: <P>Esse é o ponto de partida de tudo: busque por segmento ("Dentista", "Academia"...) e cidade, e a plataforma traz leads reais direto do Google Maps.</P>,
    placement: 'bottom',
    icon: MagnifyingGlass,
    routeOnEnter: '/leads',
  },
  {
    id: 'nav-pipeline',
    target: '[data-tour="nav-pipeline"]',
    title: 'Funil de vendas',
    body: <P>Acompanhe seus leads em um Kanban visual, movendo cada um entre as etapas do seu processo comercial.</P>,
    placement: 'right',
    icon: Kanban,
  },
  {
    id: 'nav-campaigns',
    target: '[data-tour="nav-campaigns"]',
    title: 'Campanhas',
    body: <P>Dispare mensagens em massa por e-mail ou WhatsApp para os leads que você capturou, com acompanhamento de entrega em tempo real.</P>,
    placement: 'right',
    icon: Megaphone,
  },
  {
    id: 'nav-automations',
    target: '[data-tour="nav-automations"]',
    title: 'Automações',
    body: <P>Crie gatilhos automáticos — por exemplo, enviar uma mensagem assim que um lead entra ou muda de etapa no funil.</P>,
    placement: 'right',
    icon: Robot,
    requiresPermission: 'can_access_automations',
  },
  {
    id: 'nav-connections',
    target: '[data-tour="nav-connections"]',
    title: 'Conexões',
    body: <P>Conecte seu WhatsApp e seu e-mail SMTP aqui — é por essas conexões que suas campanhas e automações disparam de verdade.</P>,
    placement: 'right',
    icon: PlugsConnected,
    requiresPermission: 'can_access_connections',
  },
  {
    id: 'nav-settings',
    target: '[data-tour="nav-settings"]',
    title: 'Configurações',
    body: <P>Gerencie seu perfil, a equipe da sua organização e as preferências gerais da conta.</P>,
    placement: 'right',
    icon: Gear,
  },
  {
    // Alvo criado pela Task 7 (botão "?" no Header). Até lá o seletor não casa com nada e o
    // TourSpotlight cai no modo centralizado depois de esperar o alvo — esperado, não é bug.
    id: 'header-help',
    target: '[data-tour="header-help"]',
    title: 'Precisa de ajuda?',
    body: <P>A Central de Ajuda tem artigos detalhados sobre cada funcionalidade, com exemplos e imagens. E se quiser rever este tour, o botão está sempre lá. Bom trabalho!</P>,
    placement: 'bottom',
    icon: Question,
  },
]
