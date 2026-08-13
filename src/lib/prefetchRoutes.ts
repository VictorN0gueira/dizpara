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
// (lazy(() => import('@/pages/...'))). O Vite resolve o mesmo módulo para o mesmo
// chunk, então o prefetch baixa exatamente o arquivo que o lazy() vai pedir → cache hit.

// Mapa href -> importador do chunk. Mantém em sincronia com os lazy() do App.tsx.
const routeImporters: Record<string, () => Promise<unknown>> = {
  '/dashboard': () => import('@/pages/Dashboard'),
  '/leads': () => import('@/pages/Leads'),
  '/pipeline': () => import('@/pages/Pipeline'),
  '/groups': () => import('@/pages/LeadGroups'),
  '/smart-lists': () => import('@/pages/SmartLists'),
  '/forms': () => import('@/pages/Forms'),
  '/campaigns': () => import('@/pages/Campaigns'),
  '/campaigns/recorrencias': () => import('@/pages/CampaignScheduleDetail'),
  '/calendar': () => import('@/pages/CalendarPage'),
  '/automations': () => import('@/pages/Automations'),
  '/connections': () => import('@/pages/Connections'),
  '/billing': () => import('@/pages/Billing'),
  '/settings': () => import('@/pages/Settings'),
  '/admin/dashboard': () => import('@/pages/admin/AdminDashboard'),
  '/admin/orgs': () => import('@/pages/admin/AdminOrgs'),
  '/admin/users': () => import('@/pages/admin/AdminUsers'),
  '/admin/audit': () => import('@/pages/admin/AdminAudit'),
  '/admin/campanhas': () => import('@/pages/admin/AdminCampaigns'),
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
