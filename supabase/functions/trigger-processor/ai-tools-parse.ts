// Converte choices[0].message.tool_calls da OpenAI em chamadas validadas.
// Nunca lança: resposta malformada vira lista menor + console.warn -- uma
// tool_call ruim não pode derrubar as boas da mesma resposta.
import { type AiToolName, MAX_TOOL_CALLS_PER_MESSAGE } from './ai-tools-schema.ts'

export interface ParsedToolCall {
  id: string
  name: AiToolName
  args: Record<string, unknown>
}

interface RawToolCall {
  id?: unknown
  type?: unknown
  function?: { name?: unknown; arguments?: unknown }
}

function parseArgs(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string') return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

export function parseToolCalls(message: unknown, offeredToolNames: readonly AiToolName[]): ParsedToolCall[] {
  const rawCalls = (message as { tool_calls?: unknown } | null | undefined)?.tool_calls
  if (!Array.isArray(rawCalls)) return []

  // Defesa em profundidade: a OpenAI não deveria chamar tool fora do array
  // enviado, mas sem strict mode nada garante -- e é exatamente essa
  // filtragem que torna "can_edit_lead=false" uma restrição real.
  const offered = new Set<string>(offeredToolNames)
  const parsed: ParsedToolCall[] = []
  let hasMove = false

  for (const item of rawCalls as RawToolCall[]) {
    if (parsed.length >= MAX_TOOL_CALLS_PER_MESSAGE) {
      console.warn(`[ai-tools] resposta com mais de ${MAX_TOOL_CALLS_PER_MESSAGE} tool_calls válidas -- excedentes descartadas`)
      break
    }
    const name = item?.function?.name
    if (item?.type !== 'function' || typeof name !== 'string' || !offered.has(name)) {
      console.warn(`[ai-tools] tool_call descartada: ferramenta não oferecida nesta chamada (${String(name)})`)
      continue
    }
    const args = parseArgs(item.function?.arguments)
    if (!args) {
      console.warn(`[ai-tools] tool_call ${name} descartada: arguments não é um objeto JSON válido`)
      continue
    }
    // No máximo 1 movimentação por mensagem: 2 moves na mesma resposta
    // cascateariam lead_status_changed 2x (automações em duplicidade).
    if (name === 'mover_estagio_pipeline') {
      if (hasMove) {
        console.warn('[ai-tools] segunda mover_estagio_pipeline na mesma resposta descartada')
        continue
      }
      hasMove = true
    }
    parsed.push({ id: typeof item.id === 'string' ? item.id : '', name: name as AiToolName, args })
  }

  return parsed
}
