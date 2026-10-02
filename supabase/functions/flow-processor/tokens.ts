// Tipos estruturais mínimos (sem import de index.ts — evita import circular e mantém o arquivo testável isoladamente)
export interface LeadLike {
  name: string
  email?: string | null
  phone?: string | null
  status: string
  lead_score?: number | null
  tags?: string[] | null
  created_at?: string | null
  [key: string]: unknown
}

export interface NodeLike {
  id: string
  data: Record<string, unknown>
}

export interface NodeLogLike {
  node_id: string
  output?: unknown
}

// Achado HIGH H4 (auditoria paridade 2026-10-02): valores do lead injetados
// em HTML de e-mail sem escape -- trigger-processor já escapa (htmlEscape/
// interpolateVars) com comentário explícito sobre injeção. Clientes de
// e-mail costumam bloquear <script>, então o risco real é injeção de
// HTML/conteúdo (ex.: um nome de lead como '<img src=x onerror=...>' ou
// que quebra o layout), não execução garantida -- mas o mesmo padrão já
// documentado aqui no repo pede o mesmo tratamento nos dois motores.
function htmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function interpolateLeadTokens(text: string, lead: LeadLike, escapeHtml = false): string {
  const esc = escapeHtml ? htmlEscape : (s: string) => s
  return text
    .replace(/\{nome\}/g, esc(lead.name))
    .replace(/\{email\}/g, esc(lead.email ?? ''))
    .replace(/\{telefone\}/g, esc(lead.phone ?? ''))
    .replace(/\{status\}/g, esc(lead.status))
    .replace(/\{score\}/g, String(lead.lead_score ?? 0))
    .replace(/\{tags\}/g, esc((lead.tags ?? []).join(', ')))
    .replace(/\{criado_em\}/g, lead.created_at
      ? new Date(lead.created_at).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })
      : '')
    .replace(/\{ai_response\}/g, esc((lead.ai_response as string) ?? ''))
    .replace(/\{ai_model\}/g, esc((lead.ai_model as string) ?? ''))
}

function resolveValueAtPath(value: unknown, pathParts: string[]): unknown {
  let current = value
  for (const part of pathParts) {
    if (current == null) return undefined
    if (typeof current === 'string') {
      try {
        current = JSON.parse(current)
      } catch {
        return undefined
      }
    }
    if (typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

const NODE_TOKEN_PATTERN = /\{no:([a-zA-Z0-9_-]+)((?:\.[a-zA-Z0-9_-]+)+)\}/g

// {no:<alias>.<campo>} : alias -> nodeId via `nodes` (node.data.alias), nodeId -> output via `nodesLog`.
// Token sem alias correspondente ou sem log ainda disponível: mantido literal (mesmo comportamento
// do interpolate atual para qualquer token fora da lista fixa). Alias resolvido mas campo ausente: ''.
export function interpolateNodeTokens(text: string, nodes: NodeLike[], nodesLog: NodeLogLike[]): string {
  return text.replace(NODE_TOKEN_PATTERN, (match, alias: string, pathStr: string) => {
    const targetNode = nodes.find(n => String(n.data?.alias ?? '') === alias)
    if (!targetNode) return match
    const log = nodesLog.find(l => l.node_id === targetNode.id)
    if (!log || log.output === undefined) return match
    const pathParts = pathStr.slice(1).split('.')
    const resolved = resolveValueAtPath(log.output, pathParts)
    if (resolved === undefined || resolved === null) return ''
    return typeof resolved === 'string' ? resolved : JSON.stringify(resolved)
  })
}

export function resolveTokens(text: string, lead: LeadLike, nodes: NodeLike[], nodesLog: NodeLogLike[], escapeHtml = false): string {
  return interpolateNodeTokens(interpolateLeadTokens(text, lead, escapeHtml), nodes, nodesLog)
}
