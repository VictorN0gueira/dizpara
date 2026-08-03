export type Theme = 'light' | 'dark'

export const THEME_STORAGE_KEY = 'dizpara-theme'

// Mesma lógica do script inline em index.html (não pode ser importada ali —
// aquele script roda antes do bundle, precisa ser JS puro). Mantenha os dois
// em sincronia se esta função mudar.
export function computeBootTheme(storedValue: string | null, prefersDark: boolean): Theme {
  if (storedValue === 'light' || storedValue === 'dark') return storedValue
  return prefersDark ? 'dark' : 'light'
}

// A preferência salva no perfil (ex.: escolhida em outro dispositivo) só
// dispara uma mudança quando difere do que já está aplicado agora.
export function reconcileProfileTheme(current: Theme, profileTheme: Theme | null): Theme | null {
  if (!profileTheme || profileTheme === current) return null
  return profileTheme
}
