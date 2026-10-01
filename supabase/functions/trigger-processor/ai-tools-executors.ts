// Executores das 5 tools da IA qualificadora (Plano 2/3). Cada um é um
// wrapper fino em cima de uma RPC/padrão que já existe -- a IA nunca
// escreve direto no banco. Validação de argumento falha como
// AiToolLogicalError (sem retry); SÓ a escrita no banco passa por
// runWithToolRetry -- efeitos colaterais (notificação, cascata de evento)
// ficam FORA do retry pra nunca duplicarem.
import { isAllowedLeadStatus } from '../_shared/pipeline-stages.ts'
import type { ActiveStage } from './ai-tools-schema.ts'
import { AiToolLogicalError, runWithToolRetry, throwIfDbError, type ToolRetryOptions } from './ai-tools-retry.ts'

// Subconjunto de Lead (trigger-processor/index.ts) que as tools leem/escrevem.
// Os executores atualizam este snapshot em memória depois de cada escrita
// confirmada -- mesmo contrato de actionAddTag/actionChangeStatus, pra ações
// seguintes da mesma cadeia enxergarem o estado real.
export interface AiToolLead {
  id: string
  org_id: string
  name: string
  status: string
  tags: string[]
  email: string | null
  phone: string | null
  city: string | null
  category: string | null
  notes: string | null
}

export interface AiToolExecutionContext {
  activeStages: readonly ActiveStage[]
  // Cascata de lead_status_changed -- injetada por index.ts (fireEventAsync
  // com depth/instance_id), mesmo contrato de actionChangeStatus.
  onStatusChanged: (oldStatus: string, newStatus: string) => Promise<void>
  retry?: ToolRetryOptions
}

const MAX_STATUS_LENGTH = 40
const MAX_MOTIVO_LENGTH = 200

interface StringArgOptions {
  maxLen: number
  truncate: boolean
}

function requireStringArg(args: Record<string, unknown>, key: string, opts: StringArgOptions): string {
  const raw = args[key]
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new AiToolLogicalError(`argumento "${key}" ausente ou vazio`)
  }
  const value = raw.trim()
  if (value.length <= opts.maxLen) return value
  if (opts.truncate) return value.slice(0, opts.maxLen)
  throw new AiToolLogicalError(`argumento "${key}" excede ${opts.maxLen} caracteres`)
}

function optionalStringArg(args: Record<string, unknown>, key: string, maxLen: number): string | null {
  const raw = args[key]
  if (typeof raw !== 'string' || raw.trim() === '') return null
  return raw.trim().slice(0, maxLen)
}

// Devolve o estágio de destino quando o lead de fato mudou (null = no-op).
export async function execMoverEstagio(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  lead: AiToolLead,
  args: Record<string, unknown>,
  ctx: AiToolExecutionContext,
): Promise<ActiveStage | null> {
  const status = requireStringArg(args, 'status', { maxLen: MAX_STATUS_LENGTH, truncate: false })
  const motivo = optionalStringArg(args, 'motivo', MAX_MOTIVO_LENGTH)

  // O enum do schema já restringe o modelo; isto é defesa em profundidade
  // (sem strict mode, nada garante que o tool_call respeitou o enum).
  const stage = ctx.activeStages.find(s => s.status === status)
  if (!stage) {
    throw new AiToolLogicalError(`estágio "${status}" não está entre os estágios oferecidos ao modelo`)
  }

  // Mesmo helper de actionChangeStatus: o estágio pode ter sido excluído
  // entre o prompt ser montado e a tool rodar.
  if (!(await isAllowedLeadStatus(supabase, lead.org_id, status))) {
    throw new AiToolLogicalError(`estágio "${status}" não é mais um estágio ativo da org`)
  }

  const oldStatus = lead.status
  // .neq anti-recorrência (mesmo padrão de actionChangeStatus e do modo
  // clássico): lead já no estágio = no-op, sem recascatear. Limitação
  // aceita do retry: se a 1ª tentativa gravou mas a resposta se perdeu, a
  // seguinte vira no-op e a cascata não dispara -- preferível a cascatear 2x.
  const changed = await runWithToolRetry(async () => {
    const { data, error } = await supabase.from('leads').update({ status })
      .eq('id', lead.id).eq('org_id', lead.org_id).neq('status', status)
      .select('id').maybeSingle()
    throwIfDbError(error)
    return !!data
  }, ctx.retry)
  if (!changed) return null

  lead.status = status

  // Continuidade com o modo clássico, que já notifica ao qualificar/descartar.
  const { error: notifErr } = await supabase.from('notifications').insert({
    org_id: lead.org_id,
    title: `🤖 IA moveu ${lead.name} para "${stage.label}"`,
    body: motivo ?? 'Movido pela IA qualificadora a partir da conversa no WhatsApp.',
    type: stage.kind === 'ganho' ? 'success' : 'info',
    link: '/pipeline',
  })
  if (notifErr) console.warn(`[ai-tools] notificação de movimentação falhou (lead=${lead.id}):`, notifErr.message)

  await ctx.onStatusChanged(oldStatus, status)
  return stage
}
