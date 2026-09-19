import { classifyWhatsAppError } from '../send-errors.ts'
import { alternateDigitCandidate } from './evolution-digit-fallback.ts'

export interface EvolutionFallbackResult {
  res: Response
  number: string // o numero que efetivamente resultou na resposta devolvida
  usedFallback: boolean
}

// Executa `sendFn(number)` contra a Evolution; se a resposta indicar
// invalid_number (numero sem WhatsApp) E existir um candidato de digito
// alternativo, tenta de novo UMA UNICA vez com esse candidato antes de
// devolver a resposta final pro chamador decidir o que fazer (o chamador
// continua responsavel por `if (!res.ok) throw ...` e por logar
// transactional_send_log, exatamente como já faz hoje -- este helper só
// decide COMO tentar enviar, não decide o que fazer com o resultado).
//
// Nunca tenta mais de uma vez -- o fallback é sobre o NUMERO, nao é uma
// politica de retry sobre o mesmo envio (isso continua sendo
// _shared/retry-policy.ts, em outra camada, pra outra classe de erro).
export async function sendEvolutionWithDigitFallback(
  number: string,
  sendFn: (n: string) => Promise<Response>,
): Promise<EvolutionFallbackResult> {
  const res = await sendFn(number)
  if (res.ok) return { res, number, usedFallback: false }

  const alt = alternateDigitCandidate(number)
  if (!alt) return { res, number, usedFallback: false }

  const bodyText = await res.clone().text().catch(() => '')
  const classified = classifyWhatsAppError(bodyText, res.status)
  if (classified.kind !== 'invalid_number') return { res, number, usedFallback: false }

  const retryRes = await sendFn(alt)
  if (retryRes.ok) return { res: retryRes, number: alt, usedFallback: true }
  return { res, number, usedFallback: false } // devolve a resposta ORIGINAL se o fallback tambem falhar
}
