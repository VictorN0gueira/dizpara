// Detector determinístico de pedido de parar — novo. Substitui o `detectOptOutSignal`
// de `_shared/optOutDetection.ts` (que ficou como wrapper compat, Task 5).
//
// Mudança principal frente ao antigo:
//   1. 3 níveis (optout/pause/flag), não 2 confidence (alta/media).
//   2. Entradas de 1 palavra são 'exact-word' no dicionário (via DICTIONARY) e aqui
//      viram regex com \b nas pontas — fim do bug Erica em que "chega" casou "chegada".
//   3. Rodapé do próprio DizPara é removido ANTES de analisar (strip-dizpara-footer).
//   4. Ameaça legal subiu de pause para optout; palavras ambíguas (basta/chega/cansei)
//      desceram de pause para flag — ver dictionary.ts.
//
// Importador: whatsapp-webhook, meta-whatsapp-webhook, track (ou email-inbound-webhook).

import { DICTIONARY, type OptOutCategory, type OptOutLevel } from './dictionary.ts'
import { stripDizparaFooter } from './strip-dizpara-footer.ts'

export interface OptOutSignal {
  level: OptOutLevel
  category: OptOutCategory
  phrase: string
  excerpt: string
}

export function normalize(text: string): string {
  return text
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[!?.,;:"'()_*~`]+/g, ' ') // tira pontuação E formatação do WhatsApp (_itálico_, *negrito*, ~tachado~, `code`)
    .replace(/\s+/g, ' ')
    .trim()
}

// Escapa meta-chars da phrase antes de montar o regex de exact-word
function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Prioridade: optout vence pause vence flag — devolvemos o sinal de maior nível.
const PRIORITY: Record<OptOutLevel, number> = { optout: 3, pause: 2, flag: 1 }

export function detectOptOutSignal(raw: string): OptOutSignal | null {
  if (!raw) return null
  const stripped = stripDizparaFooter(raw)
  const text = normalize(stripped)
  if (!text) return null

  let best: OptOutSignal | null = null
  for (const entry of DICTIONARY) {
    let hit = false
    if (entry.kind === 'exact-word') {
      // \b funciona aqui porque `text` só tem [a-z0-9 ] (normalize já tirou tudo).
      const re = new RegExp(`\\b${escapeRegex(entry.phrase)}\\b`, 'u')
      hit = re.test(text)
    } else {
      // substring: a entrada já é 2+ palavras, só casar literalmente
      hit = text.includes(entry.phrase)
    }
    if (!hit) continue
    const current: OptOutSignal = {
      level: entry.level,
      category: entry.category,
      phrase: entry.phrase,
      excerpt: stripped.trim().slice(0, 100),
    }
    if (!best || PRIORITY[current.level] > PRIORITY[best.level]) {
      best = current
      if (current.level === 'optout') break // já é o topo, pode sair
    }
  }
  return best
}
