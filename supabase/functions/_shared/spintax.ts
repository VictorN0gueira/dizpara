// Manter em sincronia com src/lib/spintax.ts (espelho para o frontend)
//
// Resolve grupos spintax {opção1|opção2|opção3} escolhendo uma opção
// aleatoriamente por grupo, do mais interno para o mais externo. Grupos sem
// pipe (ex: {nome}) são deixados intactos — são variáveis de template
// resolvidas depois pelo sender, não spintax. Chaves desbalanceadas nunca
// lançam: o texto original é devolvido como está.
//
// Resolvido ANTES da substituição de variáveis de template para permitir
// aninhamento como "{Oi {nome}|Olá {nome}}" e para que dados do lead
// contendo "|" nunca sejam interpretados como spintax (a substituição de
// variáveis acontece depois, sobre o resultado já resolvido).
export function resolveSpintax(text: string, rand: () => number = Math.random): string {
  let result = text
  const placeholders: Map<string, string> = new Map()
  let placeholderCount = 0

  // Processa do grupo mais interno para o mais externo, repetindo até não
  // haver mais nenhum grupo resolvível — permite aninhamento arbitrário.
  for (let guard = 0; guard < 100; guard++) {
    const match = findInnermostGroup(result)
    if (!match) break
    const { start, end, content } = match
    const options = splitTopLevel(content)
    if (options.length <= 1) {
      // Sem pipe de nível superior: não é spintax (ex: variável {nome}) —
      // substitui por placeholder temporário para permitir processamento
      // de grupos externos.
      const placeholder = `__SPINTAX_PH${placeholderCount}__`
      placeholders.set(placeholder, result.slice(start, end))
      result = result.slice(0, start) + placeholder + result.slice(end)
      placeholderCount++
    } else {
      const chosen = options[Math.floor(rand() * options.length)]
      result = result.slice(0, start) + chosen + result.slice(end)
    }
  }

  // Restaura placeholders de variáveis de template
  for (const [placeholder, original] of placeholders.entries()) {
    result = result.replaceAll(placeholder, original)
  }

  return result
}

// Encontra o grupo {…} mais interno (sem chaves aninhadas dentro dele) e
// balanceado. Retorna null se não houver nenhum grupo balanceado restante.
function findInnermostGroup(text: string): { start: number; end: number; content: string } | null {
  let deepestStart = -1
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') {
      depth++
      deepestStart = i
    } else if (text[i] === '}') {
      if (depth === 0) continue // '}' sem '{' correspondente — ignora
      depth--
      if (deepestStart !== -1) {
        return { start: deepestStart, end: i + 1, content: text.slice(deepestStart + 1, i) }
      }
    }
  }
  return null
}

// Divide o conteúdo em opções separadas por '|' de nível superior (não há
// chaves aninhadas dentro de um grupo mais interno, então isto é uma
// divisão simples por '|').
function splitTopLevel(content: string): string[] {
  return content.split('|')
}
