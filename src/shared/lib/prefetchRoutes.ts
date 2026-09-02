// Prefetch dos chunks lazy das rotas do app.
//
// PROBLEMA: cada página de feature é um chunk JS separado (React.lazy). Na PRIMEIRA
// vez que o usuário abre uma feature, o navegador precisa baixar esse chunk — e
// enquanto baixa, o <Suspense> mostra o BrandLoader (o "loading de alguns segundos").
// Os dados em si são rápidos (~30ms no Supabase); o que demora é o código da tela.
//
// SOLUÇÃO: baixar o chunk ANTES do clique — ao passar o mouse/focar no item do menu
// (prefetchRoute) e quando o navegador fica ocioso logo após o login (prefetchCommonRoutes).
// Quando o usuário clicar, o módulo já está em cache → React.lazy resolve na hora,
// sem spinner.
//
// IMPORTANTE: os especificadores de import abaixo são IDÊNTICOS aos usados no App.tsx
// (lazy(() => import('@/features/auth/...'))). O Vite resolve o mesmo módulo para o mesmo
// chunk, então o prefetch baixa exatamente o arquivo que o lazy() vai pedir → cache hit.

// Mapa href -> importador do chunk. Mantém em sincronia com os lazy() do App.tsx.
const routeImporters: Record<string, () => Promise<unknown>> = {
  '/dashboard': () => import('@/features/dashboard/Dashboard'),
  '/leads': () => import('@/features/leads/Leads'),
  '/pipeline': () => import('@/features/pipeline/Pipeline'),
  '/groups': () => import('@/features/leads/LeadGroups'),
  '/smart-lists': () => import('@/features/smart-lists/SmartLists'),
  '/forms': () => import('@/features/forms/Forms'),
  '/campaigns': () => import('@/features/campaigns/Campaigns'),
  '/campaigns/recorrencias': () => import('@/features/campaigns/CampaignScheduleDetail'),
  '/calendar': () => import('@/features/calendar/CalendarPage'),
  '/automations': () => import('@/features/automations/Automations'),
  '/connections': () => import('@/features/settings/Connections'),
  '/billing': () => import('@/features/billing/Billing'),
  '/settings': () => import('@/features/settings/Settings'),
  '/admin/dashboard': () => import('@/features/admin/AdminDashboard'),
  '/admin/orgs': () => import('@/features/admin/AdminOrgs'),
  '/admin/users': () => import('@/features/admin/AdminUsers'),
  '/admin/audit': () => import('@/features/admin/AdminAudit'),
  '/admin/campanhas': () => import('@/features/admin/AdminCampaigns'),
}

const prefetched = new Set<string>()

/** Baixa o chunk de uma rota (idempotente). Chamar no hover/focus do item de menu. */
export function prefetchRoute(href: string): void {
  // normaliza querystring: '/leads?fav=true' -> '/leads'
  const path = href.split('?')[0]
  if (prefetched.has(path)) return
  const imp = routeImporters[path]
  if (!imp) return
  prefetched.add(path)
  // se a rede falhar, libera para tentar de novo numa próxima interação
  imp().catch(() => prefetched.delete(path))
}

/** Prefetch das rotas mais usadas quando o navegador estiver ocioso (pós-login). */
export function prefetchCommonRoutes(): void {
  const run = () => ['/dashboard', '/leads', '/campaigns', '/forms'].forEach(prefetchRoute)
  const w = window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void }
  if (typeof w.requestIdleCallback === 'function') {
    w.requestIdleCallback(run, { timeout: 3000 })
  } else {
    setTimeout(run, 1200)
  }
}
