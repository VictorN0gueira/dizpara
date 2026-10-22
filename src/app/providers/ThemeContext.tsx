import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { useOrg } from './OrgContext'
import { useAuth } from './AuthContext'
import { supabase } from '@/shared/lib/supabase'
import { toast } from 'sonner'
import { computeBootTheme, reconcileProfileTheme, THEME_STORAGE_KEY, type Theme } from '@/shared/lib/theme'

interface ThemeContextValue {
  theme: Theme
  setTheme: (theme: Theme) => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { profile } = useOrg()
  const { user } = useAuth()
  const [theme, setThemeState] = useState<Theme>(() =>
    computeBootTheme(localStorage.getItem(THEME_STORAGE_KEY), window.matchMedia('(prefers-color-scheme: dark)').matches)
  )

  // Não aplica a classe `.dark` aqui — isso é responsabilidade exclusiva do
  // AppLayout (src/shared/components/layout/AppLayout.tsx), que a liga/desliga
  // enquanto o shell do sistema está montado. Este provider só guarda o
  // estado/preferência; aplicar globalmente faria o modo escuro vazar pras
  // páginas públicas (landing, termos, etc.), que devem ficar sempre claras.
  useEffect(() => {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme)
    } catch (error) {
      console.warn('Não foi possível persistir a preferência de tema no localStorage.', error)
    }
  }, [theme])

  // Perfil carregado com preferência salva (ex.: escolhida em outro
  // dispositivo) — aplica por cima do palpite inicial de sistema/localStorage.
  useEffect(() => {
    const next = reconcileProfileTheme(theme, profile?.theme_preference ?? null)
    if (next) setThemeState(next)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `theme` é omitido de propósito: este efeito só deve reagir a mudanças na preferência salva do perfil, não a cada mudança local de tema (evitaria loop circular com o efeito acima, que reage a `theme`).
  }, [profile?.theme_preference])

  function setTheme(next: Theme) {
    setThemeState(next)
    if (!user) return
    Promise.resolve(supabase.from('profiles').update({ theme_preference: next }).eq('id', user.id))
      .then(({ error }) => {
        if (error) toast.error('Não foi possível salvar sua preferência de tema — pode não persistir em outro dispositivo.')
      })
      .catch((error: unknown) => {
        console.error('Falha de rede ao salvar preferência de tema.', error)
        toast.error('Não foi possível salvar sua preferência de tema — pode não persistir em outro dispositivo.')
      })
  }

  return <ThemeContext.Provider value={{ theme, setTheme }}>{children}</ThemeContext.Provider>
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error('useTheme deve ser usado dentro de ThemeProvider')
  return ctx
}
