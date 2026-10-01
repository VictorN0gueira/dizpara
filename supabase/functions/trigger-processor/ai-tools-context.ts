// Decide, ANTES de reservar cota de IA, em que modo actionAiQualifyLead
// roda pra este lead (Plano 2/3, migration 550):
// - 'classic': toggle da org desligado (default) -- fluxo de sempre, intacto.
// - 'tools':   toggle ligado + pelo menos 1 capacidade liberada no estágio.
// - 'skip':    toggle ligado mas nada a oferecer ao modelo, OU falha ao ler
//              toggle/regra. Fail-closed: nunca cai pro modo clássico (que
//              move estágio sem consultar regra nenhuma) e nunca consome
//              cota pra uma chamada que não vai acontecer.
import {
  type ActiveStage,
  type AiStageRule,
  type AiToolName,
  type OpenAiTool,
  DEFAULT_STAGE_RULE,
  DEFAULT_SYSTEM_STAGES,
  buildToolsForStage,
  isStageKind,
  sanitizeStageLabel,
} from './ai-tools-schema.ts'

export type AiToolModeSetup =
  | { mode: 'classic' }
  | { mode: 'skip'; reason: string }
  | { mode: 'tools'; tools: OpenAiTool[]; offeredToolNames: AiToolName[]; activeStages: ActiveStage[]; rule: AiStageRule }

// null = falha de leitura (fail-closed -- achado HIGH da review, Task 22: antes
// disto, erro de consulta caía no MESMO fallback de "org sem estágio
// customizado", e prepareAiToolMode continuava em modo 'tools' com os 4
// estágios de sistema mesmo que a org real já tivesse migrado pra estágios
// customizados -- um blip transitório de rede podia mover um lead pra uma
// coluna que não existe mais, o mesmo incidente documentado no CLAUDE.md).
export async function loadActiveStages(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  orgId: string,
): Promise<ActiveStage[] | null> {
  const { data, error } = await supabase
    .from('pipeline_stages')
    .select('status, label, kind, position')
    .eq('org_id', orgId)
    .is('deleted_at', null)
    .order('position')
  if (error) {
    console.error(`[ai-tools] falha ao listar estágios ativos (org=${orgId}) -- fail-closed:`, error.message)
    return null
  }
  const rows = (data ?? []) as Array<{ status: string; label: string | null; kind: string | null }>
  // Mesmo fallback de usePipelineStages (frontend): org sem nenhuma linha
  // ativa cai nos 4 estágios de sistema semeados por padrão.
  if (rows.length === 0) return DEFAULT_SYSTEM_STAGES.map(s => ({ ...s }))
  return rows.map(r => ({
    status: r.status,
    label: sanitizeStageLabel(r.label ?? r.status),
    kind: isStageKind(r.kind) ? r.kind : null,
  }))
}

// null = falha de leitura (o chamador trata como fail-closed).
export async function loadStageRule(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  orgId: string,
  status: string,
): Promise<AiStageRule | null> {
  const { data, error } = await supabase
    .from('ai_pipeline_stage_rules')
    .select('instructions, can_move_stage, can_tag, can_edit_lead, can_add_note')
    .eq('org_id', orgId)
    .eq('status', status)
    .maybeSingle()
  if (error) {
    console.error(`[ai-tools] falha ao ler regra do estágio (org=${orgId}, status=${status}) -- fail-closed:`, error.message)
    return null
  }
  if (!data) return { ...DEFAULT_STAGE_RULE }
  // `=== true`: qualquer valor inesperado conta como capacidade DESLIGADA
  // (nunca mais permissivo do que o admin configurou).
  return {
    instructions: typeof data.instructions === 'string' ? data.instructions : null,
    can_move_stage: data.can_move_stage === true,
    can_tag: data.can_tag === true,
    can_edit_lead: data.can_edit_lead === true,
    can_add_note: data.can_add_note === true,
  }
}

export async function prepareAiToolMode(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  lead: { org_id: string; status: string },
): Promise<AiToolModeSetup> {
  const { data: org, error: orgErr } = await supabase
    .from('organizations')
    .select('ai_pipeline_tools_enabled')
    .eq('id', lead.org_id)
    .maybeSingle()
  if (orgErr) {
    console.error(`[ai-tools] falha ao ler ai_pipeline_tools_enabled (org=${lead.org_id}) -- pulando esta mensagem (fail-closed):`, orgErr.message)
    return { mode: 'skip', reason: 'falha ao ler o toggle da org' }
  }
  if (org?.ai_pipeline_tools_enabled !== true) return { mode: 'classic' }

  const rule = await loadStageRule(supabase, lead.org_id, lead.status)
  if (!rule) return { mode: 'skip', reason: 'falha ao ler a regra do estágio atual' }

  const activeStages = await loadActiveStages(supabase, lead.org_id)
  if (activeStages === null) return { mode: 'skip', reason: 'falha ao listar estágios ativos' }
  const tools = buildToolsForStage(rule, activeStages)
  if (tools.length === 0) {
    return { mode: 'skip', reason: `nenhuma ação liberada no estágio "${lead.status}"` }
  }
  return { mode: 'tools', tools, offeredToolNames: tools.map(t => t.function.name), activeStages, rule }
}
