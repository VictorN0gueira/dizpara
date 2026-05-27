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
    <div className="fixed bottom-0 left-0 right-0 z-50 bg-zinc-900/97 text-white
                    border-t border-zinc-700 px-4 py-3 flex items-center gap-4
                    text-xs backdrop-blur-sm">
      <p className="flex-1 leading-relaxed text-zinc-300">
        Utilizamos apenas cookies essenciais para manter sua sessão autenticada.
        Não utilizamos cookies de rastreamento ou publicidade.{' '}
        <a href="/privacidade" className="underline text-white hover:text-zinc-200">
          Política de Privacidade
        </a>.
      </p>
      <button
        onClick={dismiss}
        className="flex-shrink-0 flex items-center gap-1.5 bg-white/10 hover:bg-white/20
                   transition-colors px-3 py-1.5 rounded-lg font-medium"
        aria-label="Entendido"
      >
        Entendido <X size={12} />
      </button>
    </div>
  )
}
