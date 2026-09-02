// Espelho de src/shared/lib/interactive/normalize.ts (só a leitura — o backend nunca
// PERSISTE interactive, só lê o que o frontend já normalizou e salvou).
//
// MANTER EM SINCRONIA com src/shared/lib/interactive/normalize.ts — mesmo padrão de
// espelho de interactive-types.ts/interactive-validate.ts/interactive-fallback.ts.

import type { InteractiveMessage } from './interactive-types.ts'

/**
 * Lê um valor vindo do banco (jsonb) com desconfiança: `null`, um `kind`
 * desconhecido de uma versão futura revertida, ou lixo — tudo isso degrada
 * pra `null` (= campanha de texto puro) em vez de lançar no meio do envio.
 */
export function parseStoredInteractive(raw: unknown): InteractiveMessage | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  if (obj.v !== 1) return null
  const knownKinds = ['reply', 'cta', 'pix', 'list', 'carousel', 'poll', 'location', 'contact']
  if (typeof obj.kind !== 'string' || !knownKinds.includes(obj.kind)) return null
  return raw as InteractiveMessage
}
