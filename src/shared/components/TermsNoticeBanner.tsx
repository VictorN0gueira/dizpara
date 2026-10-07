import { useState } from 'react'
import { X } from '@phosphor-icons/react'
import { useOrg } from '@/app/providers/OrgContext'
import { formatTermsDate, TERMS_RELEASE } from '@/shared/lib/termsVersion'

// Aviso NÃO bloqueante: os novos Termos/Política já estão publicados, mas só passam a valer na data de vigência (seção 10 da
// Política: aviso 30 dias antes, novo aceite a partir da vigência). Dispensável na sessão; volta no próximo carregamento até o
// usuário aceitar ou a vigência chegar (aí o TermsGate passa a bloquear sozinho).
export function TermsNoticeBanner({ onOpen }: { onOpen: () => void }) {
  const { loading, termsState, profile } = useOrg()
  const [dismissed, setDismissed] = useState(false)
  if (loading || !profile || termsState !== 'notice' || dismissed) return null

  return (
    <div
      role="status"
      className="flex items-center gap-3 px-5 py-2 bg-blue-500/10 dark:bg-blue-500/15 border-b border-blue-500/30 flex-shrink-0 print:hidden"
    >
      <p className="text-xs text-blue-800 dark:text-blue-200 flex-1">
        Atualizamos os Termos de Uso e a Política de Privacidade. Os novos textos valem a partir de{' '}
        <strong>{formatTermsDate(TERMS_RELEASE.effectiveAt)}</strong>.{' '}
        <button type="button" onClick={onOpen} className="font-semibold underline underline-offset-2">
          Ver o que mudou e aceitar
        </button>
      </p>
      <button
        type="button"
        aria-label="Dispensar aviso"
        onClick={() => setDismissed(true)}
        className="text-blue-800/70 dark:text-blue-200/70 hover:text-blue-900 dark:hover:text-blue-100"
      >
        <X size={14} weight="bold" />
      </button>
    </div>
  )
}
