import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Cookie } from '@phosphor-icons/react'
import { loadGA, setAnalyticsConsent, hasCookieChoice, trackPageView } from '@/shared/lib/analytics'

export function CookieNotice() {
  // Mostra o aviso até o usuário escolher (aceitar ou recusar).
  const [answered, setAnswered] = useState(() => hasCookieChoice())
  if (answered) return null

  function accept() {
    setAnalyticsConsent(true)
    loadGA()
    // Registra a page_view atual (o ScrollToTop não vai re-disparar para esta rota)
    trackPageView(window.location.pathname + window.location.search)
    setAnswered(true)
  }

  function reject() {
    setAnalyticsConsent(false)
    setAnswered(true)
  }

  return (
    // Wrapper sem eventos para não bloquear cliques na faixa inferior;
    // só o card recebe eventos.
    <div className="fixed inset-x-0 bottom-0 sm:inset-x-auto sm:left-5 sm:bottom-5 z-[60] p-3 sm:p-0 pointer-events-none print:hidden">
      <div className="dz-cookie-in pointer-events-auto w-full sm:max-w-sm rounded-2xl overflow-hidden border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-2xl">
        {/* Faixa de gradiente da marca no topo */}
        <div className="h-1 w-full" style={{ background: 'linear-gradient(90deg, #0A0A93, #09C0E0, #BCE34F)' }} />

        <div className="p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <div
              className="flex-shrink-0 w-10 h-10 rounded-xl flex items-center justify-center"
              style={{ background: 'rgba(9,192,224,0.12)' }}
            >
              <Cookie size={20} weight="fill" style={{ color: '#008BFE' }} />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-bold text-zinc-900 dark:text-white">Cookies & privacidade</p>
              <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                Usamos cookies essenciais para manter sua sessão e, com seu consentimento,
                cookies de análise (Google Analytics) para entender o uso e melhorar a plataforma.{' '}
                <Link to="/privacidade" className="underline hover:text-brand-blue transition-colors">
                  Saiba mais
                </Link>.
              </p>
            </div>
          </div>

          <div className="mt-4 flex items-center gap-2">
            <button
              onClick={accept}
              className="flex-1 h-10 rounded-xl text-sm font-bold text-white transition-all hover:opacity-90 active:scale-[.98]"
              style={{ background: 'linear-gradient(135deg, #008BFE, #09C0E0)', boxShadow: '0 4px 16px rgba(0,139,254,0.35)' }}
            >
              Aceitar
            </button>
            <button
              onClick={reject}
              className="h-10 px-4 rounded-xl text-sm font-semibold text-zinc-500 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
            >
              Recusar
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
