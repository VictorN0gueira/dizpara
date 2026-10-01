// Orquestra a resposta da OpenAI no modo ferramentas (Plano 2/3): parse das
// tool_calls -> execução sequencial -> log de custo com tools_called. Uma
// chamada só, sem round-trip de volta pro modelo (spec: a IA nunca fala com
// o lead, então nenhuma resposta textual precisa ser gerada depois).
// Falha de tool NUNCA aparece pro usuário do painel nem vira nota no lead
// -- só console.error + platform_error_log (visível em /admin/sistema).
import { logAiUsage } from '../_shared/log-ai-usage.ts'
import { logError } from '../_shared/log-error.ts'
import type { ActiveStage, AiToolName } from './ai-tools-schema.ts'
import { type ParsedToolCall, parseToolCalls } from './ai-tools-parse.ts'
import { AiToolLogicalError, isLogicalToolError, type ToolRetryOptions } from './ai-tools-retry.ts'
import {
  type AiToolExecutionContext,
  type AiToolLead,
  execAplicarTag,
  execEditarLead,
  execMoverEstagio,
  execRegistrarNota,
  execRemoverTag,
} from './ai-tools-executors.ts'

export interface ToolCallOutcome {
  name: AiToolName
  ok: boolean
  logical: boolean
  error: string | null
}

export interface AiToolRunResult {
  toolsCalled: AiToolName[]
  outcomes: ToolCallOutcome[]
}

export interface ToolModeResponseSetup {
  offeredToolNames: readonly AiToolName[]
  activeStages: readonly ActiveStage[]
}

async function runSingleCall(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  lead: AiToolLead,
  call: ParsedToolCall,
  ctx: AiToolExecutionContext,
  movedTo: ActiveStage | null,
): Promise<ActiveStage | null> {
  switch (call.name) {
    case 'mover_estagio_pipeline':
      return await execMoverEstagio(supabase, lead, call.args, ctx)
    case 'aplicar_tag':
      await execAplicarTag(supabase, lead, call.args, ctx)
      return null
    case 'remover_tag':
      await execRemoverTag(supabase, lead, call.args, ctx)
      return null
    case 'registrar_nota':
      await execRegistrarNota(supabase, lead, call.args, ctx, movedTo)
      return null
    case 'editar_lead':
      await execEditarLead(supabase, lead, call.args, ctx)
      return null
    default: {
      const unknownName: never = call.name
      throw new AiToolLogicalError(`ferramenta desconhecida: ${String(unknownName)}`)
    }
  }
}

export async function executeAiToolCalls(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  lead: AiToolLead,
  calls: readonly ParsedToolCall[],
  ctx: AiToolExecutionContext,
): Promise<AiToolRunResult> {
  // registrar_nota sempre por último: altera_pipeline/sentimento da nota
  // refletem se ESTA resposta de fato moveu o lead, independente da ordem
  // em que o modelo listou as chamadas.
  const ordered = [
    ...calls.filter(c => c.name !== 'registrar_nota'),
    ...calls.filter(c => c.name === 'registrar_nota'),
  ]
  const outcomes: ToolCallOutcome[] = []
  let movedTo: ActiveStage | null = null

  for (const call of ordered) {
    try {
      const destination = await runSingleCall(supabase, lead, call, ctx, movedTo)
      if (destination) movedTo = destination
      outcomes.push({ name: call.name, ok: true, logical: false, error: null })
    } catch (err) {
      const logical = isLogicalToolError(err)
      const message = err instanceof Error ? err.message : String(err)
      outcomes.push({ name: call.name, ok: false, logical, error: message })
      console.error(`[ai-tools] ${call.name} falhou (lead=${lead.id}, ${logical ? 'erro lógico, sem retry' : 'erro transitório, retries esgotados'}): ${message}`)
      // Só as CHAVES dos argumentos vão pro log -- valores podem ser dado
      // pessoal do lead (e-mail/telefone) e platform_error_log é visível
      // pro superadmin.
      await logError(supabase, {
        functionName: 'trigger-processor',
        error: err,
        orgId: lead.org_id,
        severity: 'warning',
        context: {
          feature: 'ai_pipeline_tools',
          tool: call.name,
          lead_id: lead.id,
          logical,
          arg_keys: Object.keys(call.args),
        },
      })
    }
  }

  return { toolsCalled: ordered.map(c => c.name), outcomes }
}

function summarizeOutcomes(result: AiToolRunResult): string {
  if (result.outcomes.length === 0) return 'nenhuma ferramenta'
  return result.outcomes
    .map(o => `${o.name}=${o.ok ? 'ok' : o.logical ? 'erro-lógico' : 'erro-transitório'}`)
    .join(', ')
}

export async function runToolModeResponse(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  lead: AiToolLead,
  openAiResponse: unknown,
  setup: ToolModeResponseSetup,
  onStatusChanged: AiToolExecutionContext['onStatusChanged'],
  retry?: ToolRetryOptions,
): Promise<AiToolRunResult> {
  const response = openAiResponse as {
    choices?: Array<{ message?: { content?: unknown; tool_calls?: unknown } }>
    usage?: { prompt_tokens?: number; completion_tokens?: number }
  } | null
  let result: AiToolRunResult = { toolsCalled: [], outcomes: [] }
  try {
    const message = response?.choices?.[0]?.message
    const calls = parseToolCalls(message, setup.offeredToolNames)
    if (calls.length === 0 && typeof message?.content === 'string' && message.content.trim() !== '') {
      console.log(`[ai-tools] lead=${lead.id} modelo respondeu só com texto (ignorado): "${message.content.trim().slice(0, 120)}"`)
    }
    result = await executeAiToolCalls(supabase, lead, calls, { activeStages: setup.activeStages, onStatusChanged, retry })
    console.log(`[ai-tools] lead=${lead.id} resultado: ${summarizeOutcomes(result)}`)
    return result
  } finally {
    // A OpenAI já cobrou: loga o custo mesmo se algo acima lançar.
    await logAiUsage(supabase, {
      orgId: lead.org_id,
      usageSite: 'trigger_processor_ai_qualify',
      provider: 'openai',
      model: 'gpt-4o',
      inputTokens: response?.usage?.prompt_tokens,
      outputTokens: response?.usage?.completion_tokens,
      toolsCalled: result.toolsCalled,
    })
  }
}
