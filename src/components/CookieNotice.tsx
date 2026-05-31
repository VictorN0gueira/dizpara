import { useState } from 'react'
import { loadGA, setAnalyticsConsent, hasCookieChoice, trackPageView } from '@/lib/analytics'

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
    <div
      className="fixed bottom-0 left-0 right-0 z-50 px-4 py-3 flex flex-col sm:flex-row items-start sm:items-center gap-3 text-xs backdrop-blur-sm"
      style={{ backgroundColor: 'rgba(18, 18, 20, 0.97)', borderTop: '1px solid #3f3f46', color: '#ffffff' }}
    >
      <p className="flex-1 leading-relaxed" style={{ color: '#d4d4d8' }}>
        Usamos cookies essenciais para manter sua sessão e, com seu consentimento,
        cookies de análise (Google Analytics) para entender o uso e melhorar a plataforma.{' '}
        <a href="/privacidade" className="underline" style={{ color: '#ffffff' }}>
          Política de Privacidade
        </a>.
      </p>
      <div className="flex items-center gap-2 flex-shrink-0">
        <button
          onClick={reject}
          className="px-3 py-1.5 rounded-lg font-medium transition-colors"
          style={{ backgroundColor: 'rgba(255,255,255,0.08)', color: '#d4d4d8', border: '1px solid #3f3f46' }}
          onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'rgba(255,255,255,0.16)')}
          onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'rgba(255,255,255,0.08)')}
        >
          Recusar
        </button>
        <button
          onClick={accept}
          className="px-3 py-1.5 rounded-lg font-bold transition-opacity"
          style={{ background: 'linear-gradient(135deg, #008BFE, #09C0E0)', color: '#ffffff' }}
          onMouseEnter={e => (e.currentTarget.style.opacity = '0.9')}
          onMouseLeave={e => (e.currentTarget.style.opacity = '1')}
        >
          Aceitar
        </button>
      </div>
    </div>
  )
}
