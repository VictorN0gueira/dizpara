// Rotas públicas (sem autenticação) — espelha exatamente os <Route> fora do
// bloco <PrivateRoute><AppLayout/></PrivateRoute> em src/app/App.tsx:244-284.
// Qualquer caminho fora desta lista cai no branch autenticado (PrivateRoute
// redireciona pra /auth sem sessão, ou AppLayout com catch-all pra /dashboard
// com sessão) — por isso "não está na lista" é um proxy confiável de "é rota
// do sistema", sem precisar enumerar todas as rotas do app.
//
// Usado para escopar o modo escuro (ThemeContext/AppLayout) e o widget de
// acessibilidade (AccessibilityContext) só ao sistema logado — toda rota
// pública deve permanecer sempre clara e livre dos ajustes de a11y.
//
// Mantido em SYNC MANUAL com a lista equivalente em JS puro no script
// anti-flash de index.html — esse script roda antes do bundle carregar e
// não pode importar este módulo.
export const PUBLIC_EXACT_PATHS = [
  '/',
  '/ajuda',
  '/termos',
  '/privacidade',
  '/lgpd',
  '/bot',
  '/sobre',
  '/blog',
  '/changelog',
  '/descadastro',
  '/meus-dados',
  '/accept-invite',
  '/auth',
  '/auth/reset-password',
] as const

export const PUBLIC_PATH_PREFIXES = ['/blog/', '/f/'] as const

export function isPublicPath(pathname: string): boolean {
  // Normaliza barra(s) final(is) -- '/ajuda/' tem que casar igual a '/ajuda'.
  // Achado real de revisão: sem isso, uma URL com barra final sobrevivendo
  // (copiada/colada, digitada à mão) ficaria fora da lista exata e o widget
  // de acessibilidade sumiria numa página que é pública de qualquer jeito.
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  if ((PUBLIC_EXACT_PATHS as readonly string[]).includes(normalized)) return true
  return PUBLIC_PATH_PREFIXES.some(prefix => normalized.startsWith(prefix))
}
