// Executores das 5 tools da IA qualificadora (Plano 2/3). Cada um é um
// wrapper fino em cima de uma RPC/padrão que já existe -- a IA nunca
// escreve direto no banco. Validação de argumento falha como
// AiToolLogicalError (sem retry); SÓ a escrita no banco passa por
// runWithToolRetry -- efeitos colaterais (notificação, cascata de evento)
// ficam FORA do retry pra nunca duplicarem.
import { SYSTEM_LEAD_STATUSES } from '../_shared/pipeline-stages.ts'
import { buildAiNoteEntry, type AiNoteEntry, nowSaoPauloIso } from '../_shared/ai-notes.ts'
import { logError } from '../_shared/log-error.ts'
import {
  type ActiveStage,
  type AiEditableLeadField,
  MOVE_STAGE_MIN_CONFIDENCE,
  isAiEditableLeadField,
  isAiOriginTag,
} from './ai-tools-schema.ts'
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

  // Gate de confiança em código (achado HIGH da review, Task 22, decisão do
  // dono): o schema já EXIGE o argumento (required inclui 'confianca'), mas
  // sem strict mode nada garante que o modelo respeitou o schema -- esta é
  // a verificação que conta de verdade. Mesmo espírito do threshold do modo
  // clássico (0.83-0.87): sem evidência suficiente, não move.
  const confiancaRaw = args['confianca']
  if (typeof confiancaRaw !== 'number' || Number.isNaN(confiancaRaw)) {
    throw new AiToolLogicalError('argumento "confianca" ausente ou não é um número')
  }
  if (confiancaRaw < MOVE_STAGE_MIN_CONFIDENCE) {
    throw new AiToolLogicalError(`confiança ${confiancaRaw} abaixo do mínimo exigido (${MOVE_STAGE_MIN_CONFIDENCE}) para mover de estágio`)
  }

  // O enum do schema já restringe o modelo; isto é defesa em profundidade
  // (sem strict mode, nada garante que o tool_call respeitou o enum).
  const stage = ctx.activeStages.find(s => s.status === status)
  if (!stage) {
    throw new AiToolLogicalError(`estágio "${status}" não está entre os estágios oferecidos ao modelo`)
  }

  // Defesa em profundidade: o estágio customizado pode ter sido excluído
  // entre o prompt ser montado e a tool rodar. Estágio de sistema nunca
  // precisa de round-trip (sempre válido). Consulta própria (em vez de
  // isAllowedLeadStatus de _shared/pipeline-stages.ts) PASSANDO por
  // runWithToolRetry: achado HIGH da review (Task 22) -- isAllowedLeadStatus
  // engole timeout/erro de rede e devolve `false` igual a "não existe",
  // o que fazia um blip transitório de infra virar erro lógico permanente
  // (sem retry) em vez de ser retentado como as outras escritas desta tool.
  if (!SYSTEM_LEAD_STATUSES.has(status)) {
    const active = await runWithToolRetry(async () => {
      const { data, error } = await supabase
        .from('pipeline_stages')
        .select('status')
        .eq('org_id', lead.org_id)
        .eq('status', status)
        .is('deleted_at', null)
        .maybeSingle()
      throwIfDbError(error)
      return !!data
    }, ctx.retry)
    if (!active) {
      throw new AiToolLogicalError(`estágio "${status}" não é mais um estágio ativo da org`)
    }
  }

  const oldStatus = lead.status
  // .neq anti-recorrência (mesmo padrão de actionChangeStatus e do modo
  // clássico): lead já no estágio = no-op, sem recascatear. Limitação
  // aceita do retry: se a 1ª tentativa gravou mas a resposta se perdeu, a
  // seguinte vira no-op e a cascata não dispara -- preferível a cascatear 2x.
  //
  // Achado MEDIUM da auditoria 2026-10-02: faltava compare-and-swap contra o
  // status lido no INÍCIO desta chamada (`.eq('status', oldStatus)`, mesmo
  // padrão já usado em KanbanBoard.tsx/Pipeline.tsx pro drag-and-drop manual).
  // Sem isso, o round-trip da OpenAI (1-3s) dava uma janela onde outra
  // transação (ex. delete_pipeline_stage reatribuindo o lead pra outro
  // estágio) podia mudar o status ENQUANTO a IA decidia -- a decisão da IA
  // (baseada numa leitura já desatualizada) sobrescrevia silenciosamente a
  // reatribuição concorrente. Com o CAS, se o status mudou nesse meio tempo,
  // o UPDATE afeta 0 linhas e isto vira um no-op seguro (mesmo retorno de
  // "já estava no destino"), em vez de aplicar uma decisão stale por cima.
  const changed = await runWithToolRetry(async () => {
    const { data, error } = await supabase.from('leads').update({ status })
      .eq('id', lead.id).eq('org_id', lead.org_id).eq('status', oldStatus).neq('status', status)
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
  if (notifErr) {
    console.warn(`[ai-tools] notificação de movimentação falhou (lead=${lead.id}):`, notifErr.message)
    // Achado LOW da review (Task 22): antes só console.warn -- invisível
    // pro superadmin em /admin/sistema, mesmo padrão de observabilidade
    // que as outras falhas de tool já usam.
    await logError(supabase, {
      functionName: 'trigger-processor',
      error: new Error(notifErr.message),
      orgId: lead.org_id,
      severity: 'warning',
      context: { feature: 'ai_pipeline_tools', tool: 'mover_estagio_pipeline', lead_id: lead.id, stage: status },
    })
  }

  await ctx.onStatusChanged(oldStatus, status)
  return stage
}

// Mesmo teto da criação manual de tag (TagsSection.tsx).
const MAX_TAG_LENGTH = 50
const MAX_NOTE_LENGTH = 500

// aplicar_tag NÃO cascateia tag_added -- mesmo comportamento do modo
// clássico, que aplica qualificado-ia/descartado-ia sem cascatear.
export async function execAplicarTag(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  lead: AiToolLead,
  args: Record<string, unknown>,
  ctx: AiToolExecutionContext,
): Promise<void> {
  const tag = requireStringArg(args, 'tag', { maxLen: MAX_TAG_LENGTH, truncate: false })
  const result = await runWithToolRetry(async () => {
    const { data, error } = await supabase.rpc('add_lead_tag_atomic', {
      p_lead_id: lead.id, p_org_id: lead.org_id, p_tag: tag,
    })
    throwIfDbError(error)
    return data as { tags?: unknown; changed?: unknown } | null
  }, ctx.retry)
  // changed=false cobre dois casos (migration 411): "tag já estava aplicada"
  // (benigno) e "nenhuma linha bateu id+org_id" (lead sumiu/org mismatch,
  // raro) -- nos dois, `tags` vem de um SELECT de fallback que, no 2º caso,
  // devolve [] e sobrescreveria o snapshot em memória incorretamente
  // (achado MEDIUM da review, Task 22). Só sincroniza numa mudança real.
  if (result?.changed === true && Array.isArray(result.tags)) lead.tags = result.tags as string[]
}

export async function execRemoverTag(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  lead: AiToolLead,
  args: Record<string, unknown>,
  ctx: AiToolExecutionContext,
): Promise<void> {
  const tag = requireStringArg(args, 'tag', { maxLen: MAX_TAG_LENGTH, truncate: false })
  // Achado HIGH da review (Task 22, decisão do dono): só remove tag de
  // origem da própria IA -- sem isso, nenhuma restrição estrutural impedia
  // o modelo de remover uma tag humana (ex. "vip") se manipulado pela
  // mensagem do lead.
  if (!isAiOriginTag(tag)) {
    throw new AiToolLogicalError(`tag "${tag}" não é de origem da IA -- só é permitido remover tags aplicadas pela própria IA`)
  }
  const result = await runWithToolRetry(async () => {
    const { data, error } = await supabase.rpc('remove_lead_tag_atomic', {
      p_lead_id: lead.id, p_org_id: lead.org_id, p_tag: tag,
    })
    throwIfDbError(error)
    return data as { tags?: unknown; changed?: unknown } | null
  }, ctx.retry)
  // Mesmo raciocínio de execAplicarTag: changed=false não distingue "tag já
  // não estava lá" de "lead sumiu" -- só sincroniza numa mudança real.
  if (result?.changed === true && Array.isArray(result.tags)) lead.tags = result.tags as string[]
}

function sentimentForMove(movedTo: ActiveStage | null): AiNoteEntry['sentimento'] {
  if (movedTo?.kind === 'ganho') return 'positivo'
  if (movedTo?.kind === 'perda') return 'negativo'
  return 'neutro'
}

// Mesmo formato estruturado de _shared/ai-notes.ts (append_lead_ai_note_atomic
// recebe jsonb desde a migration 456). movedTo = estágio pro qual ESTA
// resposta moveu o lead (executeAiToolCalls roda as notas por último) --
// alimenta altera_pipeline e o badge de sentimento do Kanban, que lê a
// entrada mais recente de ai_notes.
//
// Quando o modelo preenche `confianca` (0.0-1.0), a nota é tratada como uma
// qualificação de PERFIL de verdade e reusa buildAiNoteEntry -- a MESMA
// sanitização/teto (4 pontos_fortes, 3 pontos_atencao, filtra item não-string)
// que o modo clássico (qualify-leads-manual/classify-lead-responses/o próprio
// qualificador reativo) já usa pro card "Anotações da IA" do Kanban. Sem
// confianca, cai na nota simples de sempre -- não regride nenhum caso hoje
// coberto, só enriquece quando o modelo tem sinal suficiente pra qualificar.
export async function execRegistrarNota(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  lead: AiToolLead,
  args: Record<string, unknown>,
  ctx: AiToolExecutionContext,
  movedTo: ActiveStage | null,
): Promise<void> {
  const nota = requireStringArg(args, 'nota', { maxLen: MAX_NOTE_LENGTH, truncate: true })
  const confiancaRaw = args['confianca']
  const confianca = typeof confiancaRaw === 'number' && confiancaRaw >= 0 && confiancaRaw <= 1 ? confiancaRaw : null
  const classificacao = movedTo ? movedTo.label : 'Qualificação da IA'

  const entry: AiNoteEntry = confianca !== null
    ? {
        // buildAiNoteEntry deriva `sentimento` via sentimentFor(classification),
        // que só reconhece um vocabulário técnico fixo (interesse/negativo/
        // promissor/fraco/...) -- `classificacao` aqui é o LABEL de exibição
        // do estágio (ex.: "Qualificado"), nunca bate nesse vocabulário e
        // sempre caía no fallback 'neutro' (achado HIGH da review, Task 22).
        // Sobrescreve com o mesmo critério já usado na branch sem confiança.
        ...buildAiNoteEntry({
          origem: 'gatilho',
          classification: classificacao,
          confidence: confianca,
          pontosFortesRaw: args['pontos_fortes'],
          pontosAtencaoRaw: args['pontos_atencao'],
          recomendacao: nota,
          alteraPipeline: movedTo !== null,
        }),
        sentimento: sentimentForMove(movedTo),
      }
    : {
        data: nowSaoPauloIso(),
        origem: 'gatilho',
        classificacao: movedTo ? movedTo.label : 'anotação',
        sentimento: sentimentForMove(movedTo),
        confianca: null,
        pontos_fortes: [],
        pontos_atencao: [],
        recomendacao: nota,
        altera_pipeline: movedTo !== null,
        texto_legado: null,
      }
  await runWithToolRetry(async () => {
    const { error } = await supabase.rpc('append_lead_ai_note_atomic', {
      p_lead_id: lead.id, p_org_id: lead.org_id, p_entry: entry,
    })
    throwIfDbError(error)
  }, ctx.retry)
}

const MAX_LEAD_FIELD_LENGTH = 200
const MIN_PHONE_DIGITS = 8
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Validação leve de formato na borda (dado vindo do modelo nunca é
// confiável). Mensagens SEM o valor: o erro vai pro platform_error_log,
// e o valor pode ser dado pessoal do lead.
function validateLeadFieldValue(campo: AiEditableLeadField, valor: string): void {
  if (campo === 'email' && !EMAIL_RE.test(valor)) {
    throw new AiToolLogicalError('valor de e-mail em formato inválido')
  }
  if (campo === 'phone' && valor.replace(/\D/g, '').length < MIN_PHONE_DIGITS) {
    throw new AiToolLogicalError(`telefone com menos de ${MIN_PHONE_DIGITS} dígitos`)
  }
}

// Mesmo padrão de flow-processor/index.ts:1723-1726 (allowlist + UPDATE
// escopado por id E org_id), agora também em trigger-processor -- e com o
// `error` checado, que lá não é.
export async function execEditarLead(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  lead: AiToolLead,
  args: Record<string, unknown>,
  ctx: AiToolExecutionContext,
): Promise<void> {
  const campo = requireStringArg(args, 'campo', { maxLen: MAX_STATUS_LENGTH, truncate: false })
  if (!isAiEditableLeadField(campo)) {
    throw new AiToolLogicalError(`Campo não permitido para atualização direta: "${campo}"`)
  }
  const valor = requireStringArg(args, 'valor', { maxLen: MAX_LEAD_FIELD_LENGTH, truncate: false })
  validateLeadFieldValue(campo, valor)

  const updated = await runWithToolRetry(async () => {
    const { data, error } = await supabase.from('leads').update({ [campo]: valor })
      .eq('id', lead.id).eq('org_id', lead.org_id)
      .select('id').maybeSingle()
    throwIfDbError(error)
    return !!data
  }, ctx.retry)
  if (!updated) {
    throw new AiToolLogicalError(`lead não encontrado na org ao editar "${campo}"`)
  }
  lead[campo] = valor
}
