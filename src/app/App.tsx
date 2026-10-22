import { lazy, Suspense, Component, useEffect } from 'react'
import { toast } from 'sonner'
import type { ReactNode, ErrorInfo } from 'react'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'

// ── Error boundary para erros de renderização e ChunkLoadError ────────────────
//
// PROBLEMA ORIGINAL: qualquer erro React → hasError=true → render null → tela
// branca permanente que só volta com F5. O boundary nunca resetava ao navegar.
//
// SOLUÇÃO:
// 1. Para QUALQUER erro: tenta reload (com contador anti-loop)
// 2. Mostra tela de "Carregando..." durante o reload em vez de branco
// 3. RouteErrorBoundary (abaixo) usa key={pathname} para resetar o boundary
//    automaticamente a cada mudança de rota — erros transientes somem sozinhos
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

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Para QUALQUER erro de renderização: recarrega a página para recuperar estado limpo.
    // Cobre: ChunkLoadError (chunk stale após deploy), erros de framer-motion,
    // erros de contexto durante transição de rota, etc.
    const reloads = parseInt(sessionStorage.getItem('_chunkReloads') ?? '0', 10)
    if (reloads < 3) {
      sessionStorage.setItem('_chunkReloads', String(reloads + 1))
      // Pequeno delay para garantir que o log acima seja visível no console
      setTimeout(() => window.location.reload(), 100)
    }
    // Após 3 tentativas: mantém hasError=true e mostra UI de fallback (abaixo)
  }

  render() {
    if (this.state.hasError) {
      const reloads = parseInt(sessionStorage.getItem('_chunkReloads') ?? '0', 10)
      const isFinal = reloads >= 3
      return (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', background: '#f9fafb' }}>
          <div style={{ textAlign: 'center', color: '#6b7280', maxWidth: 320, padding: '0 24px' }}>
            {isFinal ? (
              <>
                <div style={{ width: 48, height: 48, margin: '0 auto 16px', background: '#fee2e2', borderRadius: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 24 }}>⚠️</div>
                <p style={{ fontSize: 15, fontWeight: 600, color: '#1f2937', marginBottom: 8 }}>Erro ao carregar</p>
                <p style={{ fontSize: 12, color: '#6b7280', marginBottom: 20, lineHeight: 1.5 }}>
                  Não foi possível carregar a aplicação após 3 tentativas. Tente novamente ou entre em contato com o suporte.
                </p>
                <button
                  onClick={() => { sessionStorage.removeItem('_chunkReloads'); window.location.reload() }}
                  style={{ padding: '9px 20px', background: '#008BFE', color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                >
                  Tentar novamente
                </button>
              </>
            ) : (
              <>
                <div style={{ width: 28, height: 28, border: '3px solid #008BFE', borderTopColor: 'transparent', borderRadius: '50%', animation: 'spin 0.8s linear infinite', margin: '0 auto 12px' }} />
                <p style={{ fontSize: 13 }}>Carregando...</p>
              </>
            )}
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

// Wrapper com useLocation — reseta o boundary a cada mudança de rota.
// key={pathname} faz React recriar o ChunkErrorBoundary com estado limpo,
// eliminando tela branca persistente ao navegar entre Landing ↔ Auth ↔ App.
function RouteErrorBoundary({ children }: { children: ReactNode }) {
  const location = useLocation()
  return <ChunkErrorBoundary key={location.pathname}>{children}</ChunkErrorBoundary>
}

// Handler global: captura falhas de chunk JS e CSS não detectadas pelo boundary
if (typeof window !== 'undefined') {
  // Ao carregar com sucesso, reseta contadores
  window.addEventListener('load', () => {
    sessionStorage.removeItem('_chunkReloads')
    sessionStorage.removeItem('_cssReloads')
  })

  // Captura falhas de módulos dinâmicos / chunks lazy (chegam como PromiseRejection).
  // SÓ recarrega em erros de IMPORT DINÂMICO reais (chunk stale após deploy) —
  // que se resolvem ao buscar o index.html fresco (no-store) com os hashes novos.
  window.addEventListener('unhandledrejection', (e) => {
    const msg = String((e.reason as Error)?.message ?? e.reason ?? '')
    const isModuleError = /failed to fetch dynamically imported module|loading chunk|unable to preload css|failed to load module script/i.test(msg)
    if (isModuleError) {
      const reloads = parseInt(sessionStorage.getItem('_chunkReloads') ?? '0', 10)
      if (reloads < 3) {
        sessionStorage.setItem('_chunkReloads', String(reloads + 1))
        window.location.reload()
      }
    }
  })

  // NOTA: NÃO recarregamos a página em erros genéricos de <script>/<link>.
  // O handler antigo fazia window.location.reload() para QUALQUER recurso que
  // falhasse — incluindo o <link> do Google Fonts. Navegadores que bloqueiam
  // fontes do Google (Brave Shields, ad-blockers, DNS de privacidade) disparavam
  // esse erro a cada carregamento, gerando um LOOP de reload / tela branca,
  // mesmo com o app perfeitamente funcional (a fonte é puramente decorativa e
  // degrada para a fonte do sistema). Recursos não-críticos NUNCA devem
  // recarregar a página. Erros de chunk lazy reais são tratados acima e pelo
  // ChunkErrorBoundary.
}
import { useAuth } from '@/app/providers/AuthContext'
import { useOrg } from '@/app/providers/OrgContext'
import { BrandLoader } from '@/shared/ui/BrandLoader'
import { CookieNotice } from '@/shared/components/CookieNotice'
import { ScrollToTop } from '@/shared/components/ScrollToTop'
import { AccessibilityProvider } from '@/features/a11y/AccessibilityContext'
import { AccessibilityWidget } from '@/shared/components/a11y/AccessibilityWidget'

// Auth é eager (caminho crítico de login, sem hop de chunk). Landing é lazy:
// é um arquivo grande (~1400 linhas + dados estáticos) que NÃO é necessário ao
// abrir /auth — mantê-la eager inflava o bundle de entrada de TODAS as rotas.
const LandingPage = lazy(() => import('@/features/landing/Landing'))
import AuthPage from '@/features/auth/Auth'
// Lazy — páginas públicas secundárias (raramente acessadas, fora do bundle principal)
const CaptureFormPublicPage = lazy(() => import('@/features/forms/CaptureFormPublic'))
const AjudaPage      = lazy(() => import('@/features/legal/Ajuda'))
const TermosPage     = lazy(() => import('@/features/legal/Termos'))
const PrivacidadePage = lazy(() => import('@/features/legal/Privacidade'))
const LGPDPage       = lazy(() => import('@/features/legal/LGPD'))
const BotPage        = lazy(() => import('@/features/legal/Bot'))
const SobrePage      = lazy(() => import('@/features/legal/Sobre'))
const BlogPage       = lazy(() => import('@/features/legal/Blog'))
const BlogPostPage   = lazy(() => import('@/features/legal/BlogPost'))
const ChangelogPage  = lazy(() => import('@/features/legal/Changelog'))
const DescadastroPage = lazy(() => import('@/features/lgpd/Descadastro'))
const MeusDadosPage = lazy(() => import('@/features/lgpd/MeusDados'))
const AcceptInvitePage = lazy(() => import('@/features/auth/AcceptInvite'))
const ResetPasswordPage = lazy(() => import('@/features/auth/ResetPassword'))

// Lazy — authenticated pages
const AppLayout = lazy(() => import('@/shared/components/layout/AppLayout'))
const DashboardPage = lazy(() => import('@/features/dashboard/Dashboard'))
const LeadsPage = lazy(() => import('@/features/leads/Leads'))
const CampaignsPage = lazy(() => import('@/features/campaigns/Campaigns'))
const CampaignDetailPage = lazy(() => import('@/features/campaigns/CampaignDetail'))
const CampaignScheduleDetailPage = lazy(() => import('@/features/campaigns/CampaignScheduleDetail'))
const ConnectionsPage = lazy(() => import('@/features/settings/Connections'))
const WhatsAppTemplatesPage = lazy(() => import('@/features/whatsapp/WhatsAppTemplates'))
const ApiIntegrationsPage = lazy(() => import('@/features/api/ApiIntegrations'))
const BillingPage = lazy(() => import('@/features/billing/Billing'))
const SettingsPage = lazy(() => import('@/features/settings/Settings'))
// /conta: exportar/apagar os próprios dados (LGPD) mesmo com pagamento pendente ou conta suspensa (Fase A3c)
const AccountDataPage = lazy(() => import('@/features/settings/AccountData'))
const NotificationsPage = lazy(() => import('@/features/notifications/Notifications'))
const CalendarPage = lazy(() => import('@/features/calendar/CalendarPage'))
const LeadGroupsPage = lazy(() => import('@/features/leads/LeadGroups'))
const LeadGroupDetailPage = lazy(() => import('@/features/leads/LeadGroupDetail'))
const WhatsAppGroupsPage = lazy(() => import('@/features/whatsapp/WhatsAppGroups'))
const WhatsAppGroupDetailPage = lazy(() => import('@/features/whatsapp/WhatsAppGroupDetail'))
const AutomationsPage = lazy(() => import('@/features/automations/Automations'))
// Tela de consentimento OAuth 2.1 do servidor MCP (Plano 3/N, Task 5) -- chega aqui via redirect
// de /oauth/authorize (gateway mcp-v1). Sem PermissionRoute de propósito: a checagem de
// can_manage_api_tokens acontece DENTRO da própria tela (list_grantable_api_scopes()), não no
// roteamento -- quem não tem a permissão vê uma mensagem clara em vez de ser redirecionado
// (Review Focus #5 do plano).
const McpConsentPage = lazy(() => import('@/features/api/components/mcp/McpConsentPage'))
const SmartListsPage  = lazy(() => import('@/features/smart-lists/SmartLists'))
const FormsPage       = lazy(() => import('@/features/forms/Forms'))
const RadarPage       = lazy(() => import('@/features/radar/Radar'))
const PipelinePage    = lazy(() => import('@/features/pipeline/Pipeline'))

// Lazy — admin pages
const AdminDashboardPage = lazy(() => import('@/features/admin/AdminDashboard'))
const AdminOrgsPage      = lazy(() => import('@/features/admin/AdminOrgs'))
const AdminOrgDetailPage = lazy(() => import('@/features/admin/AdminOrgDetail'))
const AdminUsersPage     = lazy(() => import('@/features/admin/AdminUsers'))
const AdminAuditPage     = lazy(() => import('@/features/admin/AdminAudit'))
const AdminSystemPage    = lazy(() => import('@/features/admin/AdminSystem'))
const AdminCampaignsPage = lazy(() => import('@/features/admin/AdminCampaigns'))
const AdminBlogPage      = lazy(() => import('@/features/admin/AdminBlog'))
const AdminRadarPage     = lazy(() => import('@/features/admin/AdminRadar'))
const AdminFinanceiroPage = lazy(() => import('@/features/admin/AdminFinanceiro'))

// Admin guard
const RequireAdmin = lazy(() =>
  import('@/features/admin/components/RequireAdmin').then(m => ({ default: m.RequireAdmin })),
)

// Tela de carregamento centralizada — substitui todos os "return null"
function AppLoadingScreen() {
  return <BrandLoader fullscreen />
}

// Fallback leve para Suspense em trocas de página (lazy chunks)
function PageLoadingFallback() {
  return <BrandLoader />
}

function PrivateRoute({ children }: { children: React.ReactNode }) {
  const { user, loading, isRecoverySession } = useAuth()
  if (loading) return <AppLoadingScreen />
  // Sessão de recovery: bloqueia acesso à plataforma até a senha ser redefinida
  if (isRecoverySession) return <Navigate to="/auth/reset-password" replace />
  if (!user) return <Navigate to="/auth" replace />
  return <>{children}</>
}

function PublicRoute({ children }: { children: React.ReactNode }) {
  const { user, loading, isRecoverySession } = useAuth()
  if (loading) return <AppLoadingScreen />
  // Sessão de recovery: bloqueia acesso a rotas públicas até redefinir a senha
  if (isRecoverySession) return <Navigate to="/auth/reset-password" replace />
  if (user) return <Navigate to="/dashboard" replace />
  return <>{children}</>
}

function PermissionRoute({ permissionKey, requiresWhatsApp, children }: { permissionKey: import('@/shared/types/database').PermissionKey; requiresWhatsApp?: boolean; children: React.ReactNode }) {
  const { hasPermission, canUseWhatsApp, loading } = useOrg()
  const noPermission = !loading && !hasPermission(permissionKey)
  const noWhatsApp = !loading && !noPermission && !!requiresWhatsApp && !canUseWhatsApp
  // Achado 17.3: o redirect pro Dashboard não dava nenhuma pista de por que
  // — um membro sem permissão clicando num link salvo simplesmente "voltava"
  // sem explicação, parecendo bug em vez de restrição de acesso.
  useEffect(() => {
    if (noPermission) toast.warning('Você não tem permissão para acessar essa página.')
    else if (noWhatsApp) toast.warning('Essa página exige uma conexão WhatsApp ativa.')
  }, [noPermission, noWhatsApp])
  if (loading) return <AppLoadingScreen />
  if (noPermission || noWhatsApp) return <Navigate to="/dashboard" replace />
  return <>{children}</>
}

export default function App() {
  return (
    <BrowserRouter>
    {/* AccessibilityProvider precisa de useLocation() pra saber se a rota
        atual é pública — por isso vive aqui dentro do BrowserRouter, não em
        main.tsx (onde ThemeProvider mora, mas não precisa de rota). Fica FORA
        de RouteErrorBoundary de propósito (achado real de revisão): esse
        boundary usa key={pathname} (ver RouteErrorBoundary acima), o que
        força o React a desmontar/remontar TUDO que está dentro dele a cada
        troca de rota -- incluindo, antes desta correção, o próprio
        AccessibilityProvider/Widget. Resultado: o estado efêmero do widget
        (open, isDark) resetava a cada navegação, fechando o painel sozinho
        se o visitante clicasse em qualquer link com o painel aberto.
        Mantendo o provider/widget FORA dessa fronteira, eles sobrevivem a
        toda navegação -- só a config persistida (toggles) dependeria do
        remount, e essa já sobrevive via localStorage de qualquer forma. */}
    <AccessibilityProvider>
    <RouteErrorBoundary>
      <ScrollToTop />
      <Routes>
        <Route
          path="/"
          element={
            <PublicRoute>
              <Suspense fallback={<AppLoadingScreen />}>
                <LandingPage />
              </Suspense>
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
        {/* Página que o User-Agent do DizParaBot aponta (enriquecimento de leads pelo site): o dono de um site chega aqui sem login */}
        <Route path="/bot" element={<BotPage />} />
        <Route path="/sobre" element={<SobrePage />} />
        <Route path="/blog" element={<BlogPage />} />
        <Route path="/blog/:slug" element={<BlogPostPage />} />
        <Route path="/changelog" element={<ChangelogPage />} />
        <Route path="/descadastro" element={<DescadastroPage />} />
        <Route path="/meus-dados" element={<MeusDadosPage />} />
        <Route path="/accept-invite" element={<Suspense fallback={<PageLoadingFallback />}><AcceptInvitePage /></Suspense>} />

        {/* Rota pública independente — sem PublicRoute (recovery session = user autenticado) */}
        <Route path="/auth/reset-password" element={<Suspense fallback={<AppLoadingScreen />}><ResetPasswordPage /></Suspense>} />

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
          <Route path="/radar" element={<Suspense fallback={<PageLoadingFallback />}><PermissionRoute permissionKey="can_access_radar"><RadarPage /></PermissionRoute></Suspense>} />
          <Route path="/pipeline" element={<Suspense fallback={<PageLoadingFallback />}><PermissionRoute permissionKey="can_access_pipeline"><PipelinePage /></PermissionRoute></Suspense>} />
          <Route path="/groups" element={<Suspense fallback={<PageLoadingFallback />}><LeadGroupsPage /></Suspense>} />
          <Route path="/groups/:id" element={<Suspense fallback={<PageLoadingFallback />}><LeadGroupDetailPage /></Suspense>} />
          <Route path="/whatsapp-groups" element={<Suspense fallback={<PageLoadingFallback />}><PermissionRoute permissionKey="can_manage_campaigns" requiresWhatsApp><WhatsAppGroupsPage /></PermissionRoute></Suspense>} />
          <Route path="/whatsapp-groups/:id" element={<Suspense fallback={<PageLoadingFallback />}><PermissionRoute permissionKey="can_manage_campaigns" requiresWhatsApp><WhatsAppGroupDetailPage /></PermissionRoute></Suspense>} />
          <Route path="/smart-lists" element={<Suspense fallback={<PageLoadingFallback />}><PermissionRoute permissionKey="can_access_smart_lists"><SmartListsPage /></PermissionRoute></Suspense>} />
          <Route path="/campaigns" element={<Suspense fallback={<PageLoadingFallback />}><PermissionRoute permissionKey="can_manage_campaigns"><CampaignsPage /></PermissionRoute></Suspense>} />
          <Route path="/campaigns/recorrencias/:id" element={<Suspense fallback={<PageLoadingFallback />}><PermissionRoute permissionKey="can_manage_campaigns"><CampaignScheduleDetailPage /></PermissionRoute></Suspense>} />
          <Route path="/campaigns/:id" element={<Suspense fallback={<PageLoadingFallback />}><PermissionRoute permissionKey="can_manage_campaigns"><CampaignDetailPage /></PermissionRoute></Suspense>} />
          <Route path="/calendar" element={<Suspense fallback={<PageLoadingFallback />}><PermissionRoute permissionKey="can_access_calendar"><CalendarPage /></PermissionRoute></Suspense>} />
          <Route path="/connections" element={<Suspense fallback={<PageLoadingFallback />}><PermissionRoute permissionKey="can_access_connections"><ConnectionsPage /></PermissionRoute></Suspense>} />
          {/* Estúdio de templates da API oficial do WhatsApp (Bloco F, Task 1) --
              mesma permissão do card de conexões, já que templates são
              configuração da conexão meta_official. */}
          <Route path="/connections/templates" element={<Suspense fallback={<PageLoadingFallback />}><PermissionRoute permissionKey="can_access_connections"><WhatsAppTemplatesPage /></PermissionRoute></Suspense>} />
          <Route path="/billing" element={<Suspense fallback={<PageLoadingFallback />}><PermissionRoute permissionKey="can_access_billing"><BillingPage /></PermissionRoute></Suspense>} />
          {/* API e Integrações (tokens, webhooks de saída e referência da API pública) --
              permissão própria: owner/admin por padrão, membro só se liberada no painel de permissões. */}
          <Route path="/api" element={<Suspense fallback={<PageLoadingFallback />}><PermissionRoute permissionKey="can_manage_api_tokens"><ApiIntegrationsPage /></PermissionRoute></Suspense>} />
          <Route path="/settings" element={<Suspense fallback={<PageLoadingFallback />}><SettingsPage /></Suspense>} />
          {/* Sem PermissionRoute de propósito: todo membro tem direito aos próprios dados, e a rota é isenta dos
              gates de plano/suspensão em paymentGate.resolveGate (LGPD). */}
          <Route path="/conta" element={<Suspense fallback={<PageLoadingFallback />}><AccountDataPage /></Suspense>} />
          <Route path="/notifications" element={<Suspense fallback={<PageLoadingFallback />}><NotificationsPage /></Suspense>} />
          {/* Sem PermissionRoute de propósito (ver comentário do lazy import acima): a checagem de
              permissão é feita dentro de McpConsentPage via list_grantable_api_scopes(). */}
          <Route path="/mcp/autorizar" element={<Suspense fallback={<PageLoadingFallback />}><McpConsentPage /></Suspense>} />
          <Route path="/automations" element={<Suspense fallback={<PageLoadingFallback />}><PermissionRoute permissionKey="can_access_automations"><AutomationsPage /></PermissionRoute></Suspense>} />
          <Route path="/forms" element={<Suspense fallback={<PageLoadingFallback />}><PermissionRoute permissionKey="can_manage_forms"><FormsPage /></PermissionRoute></Suspense>} />

          {/* Admin (platform admins only — guard via RequireAdmin redireciona pra /dashboard) */}
          <Route path="/admin/dashboard" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminDashboardPage /></RequireAdmin></Suspense>} />
          <Route path="/admin/orgs" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminOrgsPage /></RequireAdmin></Suspense>} />
          <Route path="/admin/orgs/:id" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminOrgDetailPage /></RequireAdmin></Suspense>} />
          <Route path="/admin/users" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminUsersPage /></RequireAdmin></Suspense>} />
          <Route path="/admin/audit" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminAuditPage /></RequireAdmin></Suspense>} />
          <Route path="/admin/sistema" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminSystemPage /></RequireAdmin></Suspense>} />
          <Route path="/admin/campanhas" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminCampaignsPage /></RequireAdmin></Suspense>} />
          <Route path="/admin/blog" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminBlogPage /></RequireAdmin></Suspense>} />
          <Route path="/admin/radar" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminRadarPage /></RequireAdmin></Suspense>} />
          <Route path="/admin/financeiro" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminFinanceiroPage /></RequireAdmin></Suspense>} />

          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Route>
      </Routes>
      <CookieNotice />
    </RouteErrorBoundary>
      <AccessibilityWidget />
    </AccessibilityProvider>
    </BrowserRouter>
  )
}
