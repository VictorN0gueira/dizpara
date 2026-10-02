// Roteador do gateway da API pública: casa método + caminho com a tabela de
// rotas ANTES de tocar no banco (um path inexistente é 404 barato, e o
// boot-health-check de deploy -- POST sem auth -- nunca vira 500).

import { ApiError, type HttpMethod, type RouteDef } from './types.ts'

export interface CompiledRoute {
  def: RouteDef
  regex: RegExp
  keys: string[]
}

const PATH_RE = /^\/[a-z0-9\-/:_]*$/
const MAX_PATH_LENGTH = 512

// Segmento literal vence segmento com parâmetro na mesma posição: assim
// `GET /leads/search` nunca cai em `GET /leads/:id` com id="search".
function specificity(path: string): number[] {
  return path.split('/').filter(Boolean).map((segment) => (segment.startsWith(':') ? 0 : 1))
}

function compareSpecificity(a: number[], b: number[]): number {
  const len = Math.max(a.length, b.length)
  for (let i = 0; i < len; i++) {
    const diff = (b[i] ?? -1) - (a[i] ?? -1)
    if (diff !== 0) return diff
  }
  return 0
}

/**
 * Compila a tabela. Lança no boot (nunca em runtime de request) se houver rota
 * duplicada, path malformado ou parâmetro repetido -- erro de programação.
 */
export function compileRoutes(routes: RouteDef[]): CompiledRoute[] {
  const seen = new Set<string>()
  const compiled = routes.map((def) => {
    if (!PATH_RE.test(def.path)) throw new Error(`[api-router] path inválido: ${def.path}`)
    const id = `${def.method} ${def.path}`
    if (seen.has(id)) throw new Error(`[api-router] rota duplicada: ${id}`)
    seen.add(id)

    const keys: string[] = []
    const pattern = def.path
      .split('/')
      .map((segment) => {
        if (!segment.startsWith(':')) return segment
        const key = segment.slice(1)
        if (!/^[a-z][a-z0-9_]*$/.test(key) || keys.includes(key)) {
          throw new Error(`[api-router] parâmetro inválido/repetido em ${def.path}: ${segment}`)
        }
        keys.push(key)
        return '([^/]+)'
      })
      .join('/')
    return { def, regex: new RegExp(`^${pattern}$`), keys }
  })
  return compiled.sort((a, b) => compareSpecificity(specificity(a.def.path), specificity(b.def.path)))
}

export type MatchResult =
  | { kind: 'match'; route: CompiledRoute; params: Record<string, string> }
  | { kind: 'method_not_allowed'; allow: HttpMethod[] }
  | { kind: 'not_found' }

/**
 * Remove o prefixo de infraestrutura. O Cloudflare reescreve `/v1/...` para
 * `/functions/v1/api-v1/...`; o runtime pode entregar o path com ou sem o
 * prefixo da função, e com ou sem o `/v1` -- aceita todas as formas.
 */
export function normalizePath(pathname: string): string {
  let p = pathname
  p = p.replace(/^\/functions\/v1/, '')
  p = p.replace(/^\/api-v1(?=\/|$)/, '')
  p = p.replace(/^\/v1(?=\/|$)/, '')
  if (p.length > 1) p = p.replace(/\/+$/, '')
  return p === '' ? '/' : p
}

export function matchRoute(routes: CompiledRoute[], method: string, pathname: string): MatchResult {
  const path = normalizePath(pathname)
  if (path.length > MAX_PATH_LENGTH) return { kind: 'not_found' }

  const allow: HttpMethod[] = []
  for (const route of routes) {
    const m = route.regex.exec(path)
    if (!m) continue
    if (route.def.method === method) {
      const params: Record<string, string> = {}
      for (let i = 0; i < route.keys.length; i++) {
        let decoded: string
        try {
          decoded = decodeURIComponent(m[i + 1])
        } catch {
          throw new ApiError(400, 'invalid_request', 'Caminho da URL contém codificação inválida.')
        }
        // Parâmetro de path nunca carrega barra, controle ou NUL (vira filtro/consulta depois).
        // deno-lint-ignore no-control-regex
        if (decoded.length === 0 || decoded.length > 200 || /[\x00-\x1F\x7F/\\]/.test(decoded)) {
          throw new ApiError(400, 'invalid_request', 'Parâmetro da URL inválido.')
        }
        params[route.keys[i]] = decoded
      }
      return { kind: 'match', route, params }
    }
    allow.push(route.def.method)
  }
  if (allow.length > 0) return { kind: 'method_not_allowed', allow: Array.from(new Set(allow)) }
  return { kind: 'not_found' }
}
