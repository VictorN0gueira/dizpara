// Leitor de robots.txt para o worker de enriquecimento pelo site do lead.
//
// Por que existe: o DizParaBot lê só a home e (se faltar e-mail) 1–2 páginas de contato do site do lead. Um bot educado obedece ao
// robots.txt do site — é a coisa certa a fazer e é o que sustenta, perante o titular do site, a base de "legítimo interesse".
//
// Semântica no estilo do Google (RFC 9309): o grupo cujo User-agent casa com o NOSSO bot vence o grupo "*"; dentro do grupo a regra
// mais longa vence e o empate vai para Allow; "*" casa qualquer sequência e "$" ancora no fim do caminho+query. O texto vem de
// um site de terceiro, então tudo é limitado (tamanho, nº de regras, tamanho do padrão, nº de curingas) e o casamento é linear.

const MAX_BYTES = 500 * 1024
const MAX_RULES = 2_000
const MAX_PATTERN = 300
const MAX_STARS = 12
const MAX_PATH = 2_048

interface Rule { allow: boolean; pattern: string }
interface Group { agents: string[]; rules: Rule[] }

export interface RobotsRules {
  /** `pathWithQuery` = pathname + search (ex.: "/contato?x=1"). */
  allows(pathWithQuery: string): boolean
}

/** casamento por prefixo com "*" e "$", sem regex: cada trecho entre curingas é achado por indexOf (sem retrocesso). */
function matchPattern(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$')
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split('*')
  if (!path.startsWith(parts[0])) return false
  let pos = parts[0].length
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i]
    if (anchored && i === parts.length - 1) return path.length - part.length >= pos && path.endsWith(part)
    const idx = path.indexOf(part, pos)
    if (idx === -1) return false
    pos = idx + part.length
  }
  return anchored ? pos === path.length : true
}

export function parseRobots(text: string, botToken: string): RobotsRules {
  const token = botToken.toLowerCase()
  const groups: Group[] = []
  let current: Group | null = null
  let lastWasRule = false

  for (const rawLine of text.slice(0, MAX_BYTES).split(/\r\n|\n|\r/)) {
    const hash = rawLine.indexOf('#')
    const line = (hash === -1 ? rawLine : rawLine.slice(0, hash)).trim()
    const colon = line.indexOf(':')
    if (!line || colon === -1) continue
    const field = line.slice(0, colon).trim().toLowerCase()
    const value = line.slice(colon + 1).trim()

    if (field === 'user-agent') {
      if (!current || lastWasRule) { current = { agents: [], rules: [] }; groups.push(current) }
      current.agents.push(value.toLowerCase())
      lastWasRule = false
    } else if (field === 'allow' || field === 'disallow') {
      lastWasRule = true
      // teto POR GRUPO (não global): um robots.txt com milhares de regras de outros bots antes do grupo do nosso não pode fazer as
      // regras do nosso grupo serem ignoradas (fail-open). O tamanho total já é limitado por MAX_BYTES.
      if (!current || !value || current.rules.length >= MAX_RULES) continue
      if (value.length > MAX_PATTERN || (value[0] !== '/' && value[0] !== '*')) continue
      if (value.split('*').length - 1 > MAX_STARS) continue
      current.rules.push({ allow: field === 'allow', pattern: value })
    }
  }

  // grupo(s) do nosso bot (o nome mais específico vence); senão os grupos "*"
  let selected: Group[] = []
  let bestLen = -1
  for (const g of groups) {
    for (const a of g.agents) {
      if (!a || a === '*' || !token.includes(a)) continue
      if (a.length > bestLen) { selected = [g]; bestLen = a.length } else if (a.length === bestLen && !selected.includes(g)) selected.push(g)
    }
  }
  if (bestLen < 0) selected = groups.filter((g) => g.agents.includes('*'))
  const rules = selected.flatMap((g) => g.rules)

  return {
    allows(pathWithQuery: string): boolean {
      const path = pathWithQuery.slice(0, MAX_PATH)
      let winner: Rule | null = null
      for (const r of rules) {
        if (!matchPattern(r.pattern, path)) continue
        if (!winner || r.pattern.length > winner.pattern.length || (r.pattern.length === winner.pattern.length && r.allow)) winner = r
      }
      return winner ? winner.allow : true
    },
  }
}
