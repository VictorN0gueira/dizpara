import { useState } from 'react'
import { X } from '@phosphor-icons/react'

export function CookieNotice() {
  const [dismissed, setDismissed] = useState(
    () => localStorage.getItem('cookie-notice-v1') === 'true'
  )
  if (dismissed) return null

  function dismiss() {
    localStorage.setItem('cookie-notice-v1', 'true')
    setDismissed(true)
  }

  return (
    <div
      className="fixed bottom-0 left-0 right-0 z-50 px-4 py-3 flex items-center gap-4 text-xs backdrop-blur-sm"
      style={{ backgroundColor: 'rgba(18, 18, 20, 0.97)', borderTop: '1px solid #3f3f46', color: '#ffffff' }}
    >
      <p className="flex-1 leading-relaxed" style={{ color: '#d4d4d8' }}>
        Utilizamos apenas cookies essenciais para manter sua sessão autenticada.
        Não utilizamos cookies de rastreamento ou publicidade.{' '}
        <a href="/privacidade" className="underline" style={{ color: '#ffffff' }}>
          Política de Privacidade
        </a>.
      </p>
      <button
        onClick={dismiss}
        className="flex-shrink-0 flex items-center gap-1.5 transition-colors px-3 py-1.5 rounded-lg font-medium"
        style={{ backgroundColor: 'rgba(255,255,255,0.12)', color: '#ffffff' }}
        aria-label="Entendido"
        onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'rgba(255,255,255,0.22)')}
        onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'rgba(255,255,255,0.12)')}
      >
        Entendido <X size={12} />
      </button>
    </div>
  )
}
