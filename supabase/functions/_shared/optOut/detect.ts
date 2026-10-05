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

// Palavras-chave UNÍVOCAS: não aparecem em contexto neutro em pt-BR. Mesmo em frase
// longa, elas descadastram ("me descadastra por favor", "podem me descadastrar?").
// Essa lista é curta e cuidadosa — tudo mais passa pela regra de standalone-no-segmento.
const UNAMBIGUOUS_OPTOUT = new Set<string>([
  'descadastrar', 'descadastre', 'descadastra', 'descadastrem', 'unsubscribe',
])

// Limite de defesa contra DoS: o detector nunca precisa olhar mais que isto (lição
// 2026-10-05, revisor sênior). O rodapé do DizPara e qualquer pedido real de parar
// cabe em <2k chars; o resto é payload malicioso que o worker não deve gastar CPU.
const MAX_INPUT_CHARS = 2000

// Palavra isolada (ex: "PARAR") vira optout; palavra no meio de frase longa é
// SEMPRE rebaixada para pause (reversível). Lições:
//  - "cancela minha reunião amanhã" não pode descadastrar permanentemente;
//  - "Olá, aqui é o advogado João" não pode descadastrar;
//  - "quero sair do meu fornecedor atual" não pode descadastrar;
//  - já "PARAR" sozinho, "Olá bom dia PARAR.", "_PARAR._" continuam descadastrando.
// Critério: a palavra está num SEGMENTO (quebrado por pontuação forte) de no máximo
// MAX_STANDALONE_TOKENS tokens. Protege contra o modo mais perigoso do detector.
const MAX_STANDALONE_TOKENS = 2

function escapeRegexAll(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Casa a frase como "palavra inteira" sem usar \b (que trata _ como word-char).
// Em `text` normalizado só temos [a-z0-9 ], então basta exigir que o caractere
// antes/depois seja limite da string ou espaço — fora do intervalo [a-z0-9].
function matchesWordBoundary(text: string, phrase: string): boolean {
  const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegexAll(phrase)}(?:$|[^a-z0-9])`, 'u')
  return re.test(text)
}

// Para OPTOUT por palavra isolada: a frase precisa estar num SEGMENTO curto
// (até MAX_STANDALONE_TOKENS tokens), separado por pontuação forte (`.!?,:;\n`).
// Isso casa "PARAR", "PARAR.", "Olá bom dia PARAR.", mas NÃO casa
// "cancela minha reunião amanhã" (3+ tokens no segmento).
function isStandaloneInSegment(stripped: string, phrase: string): boolean {
  // IMPORTANTE: splitar ANTES do normalize, porque o normalize troca pontuação por
  // espaço (então "Olá bom dia PARAR." viraria 1 segmento só se splitasse depois).
  // Pontuação forte quebra segmentos ".!?;,:" + newline + formatação do WhatsApp (`_* `).
  // Em cada segmento, aplicar normalize e testar match com limite de palavra.
  const segments = stripped.split(/[.!?;,:\n_*~`]+/)
  for (const seg of segments) {
    const normSeg = normalize(seg)
    if (!normSeg) continue
    const tokens = normSeg.split(' ').filter(Boolean)
    if (tokens.length <= MAX_STANDALONE_TOKENS && matchesWordBoundary(normSeg, phrase)) return true
  }
  return false
}

// Pega até MAX_LEN "code points" (não "code units") para não cortar emoji ao meio.
// Lição CLAUDE.md: surrogate solto derruba inserts no Postgres.
function trimExcerpt(s: string, maxLen = 100): string {
  const t = s.trim()
  return Array.from(t).slice(0, maxLen).join('')
}

export function detectOptOutSignal(raw: string): OptOutSignal | null {
  if (!raw) return null
  // DoS guard: ignora cauda da mensagem. 2k chars cobre qualquer pedido real.
  const bounded = raw.length > MAX_INPUT_CHARS ? raw.slice(0, MAX_INPUT_CHARS) : raw
  const stripped = stripDizparaFooter(bounded)
  const text = normalize(stripped)
  if (!text) return null

  let best: OptOutSignal | null = null
  for (const entry of DICTIONARY) {
    // AMBAS as formas usam limite de palavra (sem \b, para `_` não contaminar).
    // Antes `substring` casava `me tira` dentro de `nosso TIME TIRA suas dúvidas` —
    // isso descadastrava lead legítima. Fix: boundary em TODAS as entradas.
    const hit = matchesWordBoundary(text, entry.phrase)
    if (!hit) continue

    // F1 + F2: rebaixar optout para pause quando palavras AMBÍGUAS aparecem em
    // frase longa. Palavras unívocas (`descadastra` família) nunca rebaixam.
    // "Vou processar o pagamento" não descadastra; "me descadastra por favor" sim.
    let level = entry.level
    const phraseTokens = entry.phrase.split(' ').length
    const containsUnambiguous = entry.phrase.split(' ').some(w => UNAMBIGUOUS_OPTOUT.has(w))
    const needsStandalone = !containsUnambiguous && phraseTokens <= 2
    if (level === 'optout' && needsStandalone && !isStandaloneInSegment(stripped, entry.phrase)) {
      level = 'pause'
    }

    const current: OptOutSignal = {
      level,
      category: entry.category,
      phrase: entry.phrase,
      excerpt: trimExcerpt(stripped),
    }
    if (!best || PRIORITY[current.level] > PRIORITY[best.level]) {
      best = current
      if (current.level === 'optout') break // já é o topo, pode sair
    }
  }
  return best
}
