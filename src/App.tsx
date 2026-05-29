import { lazy, Suspense, Component } from 'react'
import type { ReactNode, ErrorInfo } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'

// ── Error boundary para ChunkLoadError ────────────────────────────────────────
// Quando o usuário tem o app antigo carregado e um novo deploy substitui os
// chunks JS (hashes mudam), a navegação client-side tenta carregar o chunk
// antigo que não existe mais → ChunkLoadError → React desmonta → tela branca.
// Este boundary detecta o erro e força reload, obtendo os chunks frescos.
class ChunkErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean }
> {
  constructor(props: { children: ReactNode }) {
    super(props)
    this.state = { hasError: false }
  }

  static getDerivedStateFromError() {
    return { hasError: true }
  }

  componentDidCatch(error: Error, _info: ErrorInfo) {
    const isChunkError =
      error.name === 'ChunkLoadError' ||
      /loading chunk|failed to fetch dynamically imported module|dynamically imported module|unable to preload css/i.test(error.message ?? '')

    if (isChunkError) {
      // Previne loop infinito de reloads
      const reloads = parseInt(sessionStorage.getItem('_chunkReloads') ?? '0', 10)
      if (reloads < 3) {
        sessionStorage.setItem('_chunkReloads', String(reloads + 1))
        window.location.reload()
      }
    }
  }

  render() {
    // Se entrou em erro mas não é chunk (outro erro JS), renderiza children nulos
    // para não mostrar UI quebrada — o erro já foi logado pelo React
    if (this.state.hasError) return null
    return this.props.children
  }
}

// Limpa o contador de reloads quando a app carrega com sucesso
if (typeof window !== 'undefined') {
  window.addEventListener('load', () => sessionStorage.removeItem('_chunkReloads'))
  // Handler global para dynamic import rejections não capturadas por boundary
  window.addEventListener('unhandledrejection', (e) => {
    const msg = (e.reason as Error)?.message ?? ''
    if (/failed to fetch dynamically imported module|loading chunk/i.test(msg)) {
      const reloads = parseInt(sessionStorage.getItem('_chunkReloads') ?? '0', 10)
      if (reloads < 3) {
        sessionStorage.setItem('_chunkReloads', String(reloads + 1))
        window.location.reload()
      }
    }
  })
}
import { useAuth } from '@/contexts/AuthContext'
import { Logo } from '@/components/ui/Logo'
import { CookieNotice } from '@/components/CookieNotice'
import { ScrollToTop } from '@/components/ScrollToTop'

// Eager — public pages
import LandingPage from '@/pages/Landing'
import AuthPage from '@/pages/Auth'
import CaptureFormPublicPage from '@/pages/CaptureFormPublic'
import AjudaPage from '@/pages/legal/Ajuda'
import TermosPage from '@/pages/legal/Termos'
import PrivacidadePage from '@/pages/legal/Privacidade'
import LGPDPage from '@/pages/legal/LGPD'
import StatusPage from '@/pages/legal/Status'
import SobrePage from '@/pages/legal/Sobre'
import BlogPage from '@/pages/legal/Blog'
import BlogPostPage from '@/pages/legal/BlogPost'
import ParceirosPage from '@/pages/legal/Parceiros'
import AfiliadosPage from '@/pages/legal/Afiliados'
import ChangelogPage from '@/pages/legal/Changelog'
import DescadastroPage from '@/pages/Descadastro'

// Lazy — authenticated pages
const AppLayout = lazy(() => import('@/components/layout/AppLayout'))
const DashboardPage = lazy(() => import('@/pages/Dashboard'))
const LeadsPage = lazy(() => import('@/pages/Leads'))
const CampaignsPage = lazy(() => import('@/pages/Campaigns'))
const CampaignDetailPage = lazy(() => import('@/pages/CampaignDetail'))
const ConnectionsPage = lazy(() => import('@/pages/Connections'))
const BillingPage = lazy(() => import('@/pages/Billing'))
const SettingsPage = lazy(() => import('@/pages/Settings'))
const CalendarPage = lazy(() => import('@/pages/CalendarPage'))
const LeadGroupsPage = lazy(() => import('@/pages/LeadGroups'))
const LeadGroupDetailPage = lazy(() => import('@/pages/LeadGroupDetail'))
const AutomationsPage = lazy(() => import('@/pages/Automations'))
const SmartListsPage  = lazy(() => import('@/pages/SmartLists'))
const FormsPage       = lazy(() => import('@/pages/Forms'))
const PipelinePage    = lazy(() => import('@/pages/Pipeline'))

// Lazy — admin pages
const AdminDashboardPage = lazy(() => import('@/pages/admin/AdminDashboard'))
const AdminOrgsPage      = lazy(() => import('@/pages/admin/AdminOrgs'))
const AdminOrgDetailPage = lazy(() => import('@/pages/admin/AdminOrgDetail'))
const AdminUsersPage     = lazy(() => import('@/pages/admin/AdminUsers'))
const AdminAuditPage     = lazy(() => import('@/pages/admin/AdminAudit'))

// Admin guard
const RequireAdmin = lazy(() =>
  import('@/components/admin/RequireAdmin').then(m => ({ default: m.RequireAdmin })),
)

// Tela de carregamento centralizada — substitui todos os "return null"
function AppLoadingScreen() {
  return (
    <div className="fixed inset-0 flex items-center justify-center bg-background z-50">
      <div className="flex flex-col items-center gap-4">
        <div className="shadow-lg rounded-2xl animate-pulse">
          <Logo variant="badge" size={40} />
        </div>
        <div className="w-6 h-6 border-2 border-brand-blue border-t-transparent rounded-full animate-spin" />
      </div>
    </div>
  )
}

// Fallback leve para Suspense em trocas de página (lazy chunks)
function PageLoadingFallback() {
  return (
    <div className="flex-1 flex items-center justify-center h-full min-h-[200px]">
      <div className="w-6 h-6 border-2 border-brand-blue border-t-transparent rounded-full animate-spin" />
    </div>
  )
}

function PrivateRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth()
  if (loading) return <AppLoadingScreen />
  if (!user) return <Navigate to="/auth" replace />
  return <>{children}</>
}

function PublicRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth()
  if (loading) return <AppLoadingScreen />
  if (user) return <Navigate to="/dashboard" replace />
  return <>{children}</>
}

export default function App() {
  return (
    <BrowserRouter>
    <ChunkErrorBoundary>
      <ScrollToTop />
      <Routes>
        <Route
          path="/"
          element={
            <PublicRoute>
              <LandingPage />
            </PublicRoute>
          }
        />

        {/* Formulário público de captura — sem auth */}
        <Route path="/f/:slug" element={<CaptureFormPublicPage />} />

        {/* Public legal/info pages */}
        <Route path="/ajuda" element={<AjudaPage />} />
        <Route path="/termos" element={<TermosPage />} />
        <Route path="/privacidade" element={<PrivacidadePage />} />
        <Route path="/lgpd" element={<LGPDPage />} />
        <Route path="/status" element={<StatusPage />} />
        <Route path="/sobre" element={<SobrePage />} />
        <Route path="/blog" element={<BlogPage />} />
        <Route path="/blog/:slug" element={<BlogPostPage />} />
        <Route path="/parceiros" element={<ParceirosPage />} />
        <Route path="/afiliados" element={<AfiliadosPage />} />
        <Route path="/changelog" element={<ChangelogPage />} />
        <Route path="/descadastro" element={<DescadastroPage />} />

        <Route
          path="/auth"
          element={
            <PublicRoute>
              <AuthPage />
            </PublicRoute>
          }
        />

        <Route
          element={
            <PrivateRoute>
              <Suspense fallback={<AppLoadingScreen />}>
                <AppLayout />
              </Suspense>
            </PrivateRoute>
          }
        >
          <Route path="/dashboard" element={<Suspense fallback={<PageLoadingFallback />}><DashboardPage /></Suspense>} />
          <Route path="/leads" element={<Suspense fallback={<PageLoadingFallback />}><LeadsPage /></Suspense>} />
          <Route path="/pipeline" element={<Suspense fallback={<PageLoadingFallback />}><PipelinePage /></Suspense>} />
          <Route path="/groups" element={<Suspense fallback={<PageLoadingFallback />}><LeadGroupsPage /></Suspense>} />
          <Route path="/groups/:id" element={<Suspense fallback={<PageLoadingFallback />}><LeadGroupDetailPage /></Suspense>} />
          <Route path="/smart-lists" element={<Suspense fallback={<PageLoadingFallback />}><SmartListsPage /></Suspense>} />
          <Route path="/campaigns" element={<Suspense fallback={<PageLoadingFallback />}><CampaignsPage /></Suspense>} />
          <Route path="/campaigns/:id" element={<Suspense fallback={<PageLoadingFallback />}><CampaignDetailPage /></Suspense>} />
          <Route path="/calendar" element={<Suspense fallback={<PageLoadingFallback />}><CalendarPage /></Suspense>} />
          <Route path="/connections" element={<Suspense fallback={<PageLoadingFallback />}><ConnectionsPage /></Suspense>} />
          <Route path="/billing" element={<Suspense fallback={<PageLoadingFallback />}><BillingPage /></Suspense>} />
          <Route path="/settings" element={<Suspense fallback={<PageLoadingFallback />}><SettingsPage /></Suspense>} />
          <Route path="/automations" element={<Suspense fallback={<PageLoadingFallback />}><AutomationsPage /></Suspense>} />
          <Route path="/forms" element={<Suspense fallback={<PageLoadingFallback />}><FormsPage /></Suspense>} />

          {/* Admin (platform admins only — guard via RequireAdmin redireciona pra /dashboard) */}
          <Route path="/admin/dashboard" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminDashboardPage /></RequireAdmin></Suspense>} />
          <Route path="/admin/orgs" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminOrgsPage /></RequireAdmin></Suspense>} />
          <Route path="/admin/orgs/:id" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminOrgDetailPage /></RequireAdmin></Suspense>} />
          <Route path="/admin/users" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminUsersPage /></RequireAdmin></Suspense>} />
          <Route path="/admin/audit" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminAuditPage /></RequireAdmin></Suspense>} />

          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Route>
      </Routes>
      <CookieNotice />
    </ChunkErrorBoundary>
    </BrowserRouter>
  )
}
