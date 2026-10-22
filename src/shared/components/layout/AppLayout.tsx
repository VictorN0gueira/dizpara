import { useState, useEffect, useLayoutEffect } from 'react'
import { Outlet, Navigate, Link, useLocation } from 'react-router-dom'
import { WarningCircle, Shield } from '@phosphor-icons/react'
import Sidebar from './Sidebar'
import Header from './Header'
import { BottomNav } from './BottomNav'
import { MobileDrawer } from './MobileDrawer'
import { SuspendedScreen } from './SuspendedScreen'
import { MouseGlow } from '@/shared/components/fx/MouseGlow'
import { TermsGate } from '@/shared/components/TermsGate'
import { TermsNoticeBanner } from '@/shared/components/TermsNoticeBanner'
import { BrandLoader } from '@/shared/ui/BrandLoader'
import { useOrg } from '@/app/providers/OrgContext'
import { useTheme } from '@/app/providers/ThemeContext'
import { resolveGate } from '@/app/providers/paymentGate'
import { prefetchCommonRoutes } from '@/shared/lib/prefetchRoutes'
import { TourProvider, TourGate } from '@/features/tour'

export default function AppLayout() {
  const { org, needsPlan, isInGrace, isOverdue, graceDaysLeft, loading, hasPermission } = useOrg()
  const { theme } = useTheme()
  const location = useLocation()
  const isAdminRoute = location.pathname.startsWith('/admin')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [termsNoticeOpen, setTermsNoticeOpen] = useState(false)

  // Pré-carrega os chunks das telas mais usadas quando o navegador fica ocioso,
  // para que a primeira navegação a elas seja instantânea (sem spinner do Suspense).
  useEffect(() => { prefetchCommonRoutes() }, [])

  // O modo escuro só existe DENTRO do sistema logado — esta é a única
  // instância em todo o app que aplica `.dark` no `<html>` (ThemeContext só
  // guarda o estado/preferência, de propósito). O cleanup remove a classe ao
  // desmontar, então sair do app (qualquer navegação pra fora de AppLayout)
  // sempre volta pro claro, mesmo com o tema salvo em "escuro".
  // useLayoutEffect (não useEffect): achado real de revisão -- um efeito
  // passivo roda DEPOIS do browser pintar o commit, então a troca de rota
  // (unmount do AppLayout + mount da página pública, síncrono no commit)
  // podia pintar 1 frame com `.dark` ainda no <html> antes do cleanup rodar.
  // useLayoutEffect roda síncrono, antes da pintura -- mesma técnica usada
  // pro script anti-flash do index.html, aqui pro lado client-side.
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
    return () => { document.documentElement.classList.remove('dark') }
  }, [theme])

  // Durante carregamento: spinner fullscreen SEM sidebar/nav.
  // Sem isso o usuário conseguia clicar no Sidebar e navegar para /leads, /campaigns
  // etc. antes do gate de assinatura (needsPlan) ser verificado.
  if (loading) {
    return <BrandLoader fullscreen />
  }

  // Gate de suspensão/plano em paymentGate.ts (testado): suspensão vem antes de tudo; admins não sofrem o
  // gate de plano (precisam do painel mesmo sem plano, para gerenciar orgs de clientes); /billing e /conta
  // (exportar/apagar os próprios dados — LGPD) ficam abertas para quem está sem plano, em atraso ou suspenso.
  const gate = resolveGate({
    pathname: location.pathname,
    isAdminRoute,
    suspended: !!org?.suspended_at,
    needsPlan,
    isOverdue,
    canAccessBilling: hasPermission('can_access_billing'),
  })
  if (gate.kind === 'suspended') {
    return <SuspendedScreen reason={org?.suspended_reason ?? null} />
  }
  if (gate.kind === 'redirect') {
    return <Navigate to={gate.to} replace />
  }

  return (
    <TourProvider>
      <div className="flex h-screen print:!h-auto bg-background overflow-hidden print:!overflow-visible">
        {/* Aceite de termos LGPD — inescapável, z-[9999], bloqueia body scroll */}
        <TermsGate optionalOpen={termsNoticeOpen} onCloseOptional={() => setTermsNoticeOpen(false)} />
        {/* Auto-início do tour guiado no primeiro login + disparo manual via ?startTour=1 (Ajuda) */}
        <TourGate />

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
          <TermsNoticeBanner onOpen={() => setTermsNoticeOpen(true)} />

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

          {/* `relative`: o <main> é o ÚNICO contêiner rolável do app (o shell é h-screen overflow-hidden). Sem ele, elementos
              `position: absolute` dentro (ex.: os `sr-only`) têm a PÁGINA como bloco de contenção, escapam do recorte do
              overflow e ampliam o documento: o `scrollIntoView` de qualquer tela passa a rolar a janela inteira (cabeçalho
              some do topo e surge uma faixa branca embaixo -- Referência da API, 2026-10-03). */}
          <main className={[
            'relative flex-1 bg-muted pb-16 md:pb-0 print:pb-0 print:bg-white print:!flex-none print:!h-auto print:!overflow-visible',
            location.pathname === '/pipeline' ? 'overflow-hidden' : 'overflow-y-auto',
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
    </TourProvider>
  )
}
