// Manter em sincronia com supabase/functions/_shared/spintax.ts (mesma lógica no backend)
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
  // Chaves desbalanceadas nunca lançam nem resolvem parcialmente: valida
  // ANTES de tentar qualquer resolução. Sem essa checagem, um grupo válido
  // aninhado dentro de uma chave externa desbalanceada (ex: "{a|{b|c}")
  // seria resolvido e vazaria sintaxe parcial ("{a|b") no texto final.
  if (!hasBalancedBraces(text)) {
    return text
  }

  let result = text
  const placeholders: Map<string, string> = new Map()
  let placeholderCount = 0

  // Processa do grupo mais interno para o mais externo, repetindo até não
  // haver mais nenhum grupo resolvível — permite aninhamento arbitrário.
  // O guard é um limite generoso de grupos {} totais (spintax + variáveis
  // de template), não de profundidade de aninhamento: templates reais usam
  // poucas variáveis (nome, email, telefone, cidade, empresa, data, hora)
  // mais alguns grupos spintax, então 500 é uma margem folgada acima de
  // qualquer caso real, evitando que um template incomum exaura o budget
  // antes de resolver um grupo spintax verdadeiro.
  for (let guard = 0; guard < 500; guard++) {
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
      // Clampeia o índice: um rand() injetado retornando exatamente 1
      // (valor válido para o parâmetro, mesmo que Math.random nunca o
      // produza) faria Math.floor(1 * options.length) === options.length,
      // fora dos limites do array — resultando em "undefined" literal na
      // mensagem enviada ao cliente.
      const index = Math.min(options.length - 1, Math.floor(rand() * options.length))
      const chosen = options[index]
      result = result.slice(0, start) + chosen + result.slice(end)
    }
  }

  // Restaura placeholders de variáveis de template
  // (split+join em vez de replaceAll: o lib target deste projeto no
  // frontend é anterior ao ES2021, onde String.prototype.replaceAll não existe)
  for (const [placeholder, original] of placeholders.entries()) {
    result = result.split(placeholder).join(original)
  }

  return result
}

// Verifica se as chaves do texto estão totalmente balanceadas: mesma
// quantidade de '{' e '}', e cada '}' encontrado tem um '{' aberto e ainda
// não fechado antes dele. Usado como guarda de entrada — se falhar, o texto
// original é devolvido sem nenhuma tentativa de resolução parcial.
function hasBalancedBraces(text: string): boolean {
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') {
      depth++
    } else if (text[i] === '}') {
      depth--
      if (depth < 0) return false
    }
  }
  return depth === 0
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
