import { useState, useEffect } from 'react'
import { Outlet, Navigate, Link, useLocation } from 'react-router-dom'
import { WarningCircle, Shield } from '@phosphor-icons/react'
import Sidebar from './Sidebar'
import Header from './Header'
import { BottomNav } from './BottomNav'
import { MobileDrawer } from './MobileDrawer'
import { SuspendedScreen } from './SuspendedScreen'
import { MouseGlow } from '@/components/fx/MouseGlow'
import { TermsGate } from '@/components/TermsGate'
import { BrandLoader } from '@/components/ui/BrandLoader'
import { useOrg } from '@/contexts/OrgContext'
import { prefetchCommonRoutes } from '@/lib/prefetchRoutes'

export default function AppLayout() {
  const { org, needsPlan, isInGrace, isOverdue, graceDaysLeft, loading } = useOrg()
  const location = useLocation()
  const isAdminRoute = location.pathname.startsWith('/admin')
  const [drawerOpen, setDrawerOpen] = useState(false)

  // Pré-carrega os chunks das telas mais usadas quando o navegador fica ocioso,
  // para que a primeira navegação a elas seja instantânea (sem spinner do Suspense).
  useEffect(() => { prefetchCommonRoutes() }, [])

  // Durante carregamento: spinner fullscreen SEM sidebar/nav.
  // Sem isso o usuário conseguia clicar no Sidebar e navegar para /leads, /campaigns
  // etc. antes do gate de assinatura (needsPlan) ser verificado.
  if (loading) {
    return <BrandLoader fullscreen />
  }

  if (org?.suspended_at) {
    return <SuspendedScreen reason={org.suspended_reason} />
  }

  // Admins não são bloqueados pelo gate de assinatura — precisam acessar
  // o painel mesmo sem plano (para gerenciar orgs de clientes)
  if (!isAdminRoute) {
    if (needsPlan && location.pathname !== '/billing') {
      return <Navigate to="/billing?welcome=true" replace />
    }
    if (isOverdue && location.pathname !== '/billing') {
      return <Navigate to="/billing?overdue=true" replace />
    }
  }

  return (
    <div className="flex h-screen print:!h-auto bg-white dark:bg-zinc-950 overflow-hidden print:!overflow-visible">
      {/* Aceite de termos LGPD — inescapável, z-[9999], bloqueia body scroll */}
      <TermsGate />

      {/* Mouse-tracking glow — desliga em mobile + prefers-reduced-motion + billing
          (billing tem card escuro entre cards brancos — screen-blend cria halo visível) */}
      {location.pathname !== '/billing' && (
        <MouseGlow color="rgba(0, 139, 254, 0.07)" size={720} intensity={1} />
      )}
      <div className="print:hidden">
        <Sidebar />
      </div>
      <div className="flex-1 flex flex-col min-w-0 print:!flex-none print:!h-auto print:!overflow-visible">
        <div className="print:hidden">
          <Header />
        </div>

        {isAdminRoute && (
          <div className="flex items-center gap-2 px-5 py-2 bg-purple-500/10 dark:bg-purple-500/15 border-b border-purple-500/30 flex-shrink-0">
            <Shield size={14} weight="fill" className="text-purple-500 dark:text-purple-400 flex-shrink-0" />
            <p className="text-xs text-purple-700 dark:text-purple-300 font-medium">
              Modo Admin — você está visualizando e editando dados de TODA a plataforma. Aja com cuidado.
            </p>
          </div>
        )}

        {isInGrace && (
          <div className="flex items-center gap-3 px-5 py-2.5 bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-800 flex-shrink-0">
            <WarningCircle size={16} weight="fill" className="text-amber-500 flex-shrink-0" />
            <p className="text-sm text-amber-800 dark:text-amber-300 font-medium">
              Pagamento pendente — seu acesso será suspenso em{' '}
              <strong>{graceDaysLeft} {graceDaysLeft === 1 ? 'dia' : 'dias'}</strong>.{' '}
              <Link to="/billing" className="underline underline-offset-2 hover:text-amber-900 dark:hover:text-amber-200 transition-colors">
                Regularizar agora
              </Link>
            </p>
          </div>
        )}

        <main className={[
          'flex-1 bg-zinc-50 dark:bg-zinc-900 pb-16 md:pb-0 print:pb-0 print:bg-white print:!flex-none print:!h-auto print:!overflow-visible',
          location.pathname === '/pipeline' ? 'overflow-hidden' : 'overflow-y-auto scrollbar-thin',
        ].join(' ')}>
          {location.pathname === '/pipeline' ? (
            <div className="h-full">
              <Outlet />
            </div>
          ) : (
            <div className="p-5 md:p-7 max-w-screen-2xl mx-auto animate-fade-in">
              <Outlet />
            </div>
          )}
        </main>
      </div>

      <div className="print:hidden">
        <BottomNav onMoreClick={() => setDrawerOpen(true)} />
        <MobileDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} />
      </div>

      {/* Portal target para Dialogs — renderizar dentro do AppLayout garante que o
          overlay fique no mesmo stacking context que o Header (sticky+backdrop-filter)
          e z-[200] o cobre corretamente */}
      <div id="app-portal-root" />
    </div>
  )
}
