import { createContext, useContext, useEffect, useState, ReactNode } from 'react'
import type { User, Session } from '@supabase/supabase-js'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'
import { setSentryUser, clearSentryUser } from '@/shared/lib/sentry'

interface AuthContextValue {
  user: User | null
  session: Session | null
  loading: boolean
  isRecoverySession: boolean
  signOut: () => Promise<void>
  handleRemovedAccount: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

// Lê a sessão do localStorage de forma síncrona para evitar flash inicial.
// O Supabase v2 armazena sob 'sb-<ref>-auth-token'.
function readStoredSession(): { session: Session | null; user: User | null } {
  try {
    const key = Object.keys(localStorage).find(
      k => k.startsWith('sb-') && k.endsWith('-auth-token')
    )
    if (!key) return { session: null, user: null }
    const parsed = JSON.parse(localStorage.getItem(key) ?? 'null')
    // Achado 16.5: supabase-js v2 grava o Session DIRETO nessa chave (sem
    // wrapper) — `{access_token, refresh_token, expires_at, user, ...}`.
    // `parsed?.currentSession`/`parsed?.session` é o formato v1, que nunca
    // bate com o que o v2 realmente escreve — `session` ficava sempre null
    // aqui, e a inicialização síncrona (evitar o flash de loading no F5)
    // nunca funcionava de verdade, caindo sempre no caminho assíncrono via
    // getSession() abaixo. Mantém o fallback v1 só por segurança, mas
    // prioriza o formato v2 real.
    const session: Session | null = parsed?.access_token
      ? (parsed as Session)
      : (parsed?.currentSession ?? parsed?.session ?? null)
    if (!session) return { session: null, user: null }
    // Descarta se expirado (Supabase vai renovar via getSession, mas evitamos flash errado)
    const exp = session.expires_at
    if (exp && exp * 1000 < Date.now() + 30_000) return { session: null, user: null }
    return { session, user: session.user }
  } catch {
    return { session: null, user: null }
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const stored = readStoredSession()

  // Inicializa sincronamente: se há sessão no cache, não há loading inicial
  const [user, setUser] = useState<User | null>(stored.user)
  const [session, setSession] = useState<Session | null>(stored.session)
  const [loading, setLoading] = useState(!stored.session)
  // Sessão de recovery: bloqueia acesso à plataforma até a senha ser redefinida.
  // Persistido em sessionStorage para sobreviver a reloads na mesma aba.
  const [isRecoverySession, setIsRecoverySession] = useState(
    typeof window !== 'undefined' && sessionStorage.getItem('_sb_recovery') === '1'
  )

  useEffect(() => {
    // Failsafe: se o Supabase demorar mais de 5s, para de bloquear
    const timeout = setTimeout(() => setLoading(false), 5000)

    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session)
      setUser(session?.user ?? null)
      setLoading(false)
      clearTimeout(timeout)
      if (session?.user) {
        setSentryUser(session.user.id)
      } else {
        clearSentryUser()
      }
    })

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      setSession(session)
      setUser(session?.user ?? null)
      setLoading(false)
      // Marcar/desmarcar sessão de recovery para impedir acesso à plataforma
      if (event === 'PASSWORD_RECOVERY') {
        setIsRecoverySession(true)
        try { sessionStorage.setItem('_sb_recovery', '1') } catch { /* SSR */ }
      } else if (event === 'SIGNED_OUT' || event === 'SIGNED_IN') {
        setIsRecoverySession(false)
        try { sessionStorage.removeItem('_sb_recovery') } catch { /* SSR */ }
      }
      if (session?.user) {
        setSentryUser(session.user.id)
      } else {
        clearSentryUser()
      }
    })

    return () => {
      subscription.unsubscribe()
      clearTimeout(timeout)
    }
  }, [])

  async function signOut() {
    // Limpar todos os canais Realtime antes de deslogar — evita
    // que updates de dados do usuário anterior cheguem ao próximo usuário
    supabase.removeAllChannels()
    // scope: 'global' revoga TODAS as sessões ativas do usuário (todas as abas/dispositivos)
    await supabase.auth.signOut({ scope: 'global' })
    // Limpar cache do React Query para não vazar dados do usuário anterior
    queryClient.clear()
  }

  // Conta removida/deletada enquanto a sessão estava ativa (ver OrgContext,
  // que detecta a transição perfil-existia → perfil-sumiu e chama isto).
  // Redirect via window.location (não useNavigate) — é um evento de
  // segurança, queremos um reload completo que limpe qualquer estado
  // residual de componente, e não depende do AuthProvider estar dentro
  // do Router.
  async function handleRemovedAccount() {
    await signOut()
    window.location.href = '/auth?removed=1&tab=signup'
  }

  return (
    <AuthContext.Provider value={{ user, session, loading, isRecoverySession, signOut, handleRemovedAccount }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
