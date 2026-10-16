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

interface NetworkInformationLike {
  saveData?: boolean
  effectiveType?: string
}

// ACHADO AO VIVO (trace de performance real, Fast 3G + CPU 4x, /connections):
// prefetchCommonRoutes() baixava 4 chunks de página inteira (Dashboard, Leads,
// Campaigns, Forms -- cada um puxando dezenas de sub-chunks transitivos, ex.
// CampaignCreateModal, useLeadSelection, ~80 ícones individuais) via
// requestIdleCallback com timeout FORÇADO de 3s. Em conexão lenta, esses
// downloads competem pela mesma conexão com o chunk/dados da página que o
// usuário está REALMENTE esperando -- o LCP real medido foi 9,4s, sendo
// 9,36s de "render delay" (fila de rede, não processamento). Pular o
// prefetch agressivo quando a Network Information API reporta conexão lenta
// ou "Economia de dados" ligada -- sem API disponível (Safari), mantém o
// comportamento de sempre (nunca piora quem já não tinha esse sinal).
export function shouldSkipPrefetch(connection: NetworkInformationLike | null | undefined): boolean {
  if (!connection) return false
  if (connection.saveData) return true
  return !!connection.effectiveType && ['slow-2g', '2g', '3g'].includes(connection.effectiveType)
}

/** Prefetch das rotas mais usadas quando o navegador estiver ocioso (pós-login). */
export function prefetchCommonRoutes(): void {
  const run = () => {
    const conn = (navigator as Navigator & { connection?: NetworkInformationLike }).connection
    if (shouldSkipPrefetch(conn)) return
    ;['/dashboard', '/leads', '/campaigns', '/forms'].forEach(prefetchRoute)
  }
  const w = window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void }
  if (typeof w.requestIdleCallback === 'function') {
    // SEM timeout forçado -- achado ao vivo (trace de performance real): o
    // timeout de 3s antigo obrigava o navegador a disparar o prefetch mesmo
    // com a página ainda genuinamente ocupada carregando o próprio chunk e
    // dados críticos, competindo pela mesma conexão. navigator.connection
    // também não é um sinal confiável sozinho (effectiveType não reflete
    // throttling real de forma consistente em todo navegador/conexão) --
    // deixar requestIdleCallback SEM deadline só dispara quando o navegador
    // estiver de fato ocioso, nunca atropelando um carregamento em andamento.
    w.requestIdleCallback(run)
  } else {
    setTimeout(run, 1200)
  }
}
