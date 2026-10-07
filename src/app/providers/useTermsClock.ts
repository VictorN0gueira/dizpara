import { useEffect, useState } from 'react'

// setTimeout estoura acima de 2^31-1 ms (~24,8 dias) e dispara NA HORA: vigência a 30+ dias precisa ser agendada em etapas.
const MAX_TIMEOUT_MS = 2_147_000_000
// Folga para o render cair DEPOIS da vigência (o gate compara `now >= effectiveAt`).
const SETTLE_MS = 250

/**
 * O estado do gate de termos é calculado na renderização com `new Date()`. Uma aba que fica aberta atravessa a data de vigência e
 * continuaria mostrando o aviso até algo causar um novo render (o polling de 45 s não renderiza se nada mudou). Este hook agenda um
 * render exatamente na vigência; a cada etapa o efeito reavalia e reagenda o que faltar, e depois da vigência não agenda mais nada.
 */
export function useTermsClock(effectiveAtIso: string): void {
  const [step, setStep] = useState(0)
  useEffect(() => {
    const remaining = Date.parse(effectiveAtIso) - Date.now()
    // NaN (data inválida) e vigência já passada: nada a agendar — o gate já decide por si (falha fechada).
    if (!(remaining > 0)) return
    const id = setTimeout(() => setStep(s => s + 1), Math.min(remaining + SETTLE_MS, MAX_TIMEOUT_MS))
    return () => clearTimeout(id)
  }, [effectiveAtIso, step])
}
