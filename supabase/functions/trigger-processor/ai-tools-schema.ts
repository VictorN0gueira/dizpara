// IA qualificadora por ferramentas (Plano 2/3, migration 550) -- contrato de
// fio com a OpenAI. Ver docs/superpowers/specs/2026-10-01-ia-qualificadora-tools-design.md.
//
// NOMES DE TOOL SÃO DEFINITIVOS a partir do primeiro deploy: nunca renomear
// (o modelo e todo ai_usage_log.tools_called histórico dependem deles).
export const AI_TOOL_NAMES = [
  'mover_estagio_pipeline',
  'aplicar_tag',
  'remover_tag',
  'registrar_nota',
  'editar_lead',
] as const
export type AiToolName = typeof AI_TOOL_NAMES[number]

export type StageKind = 'entrada' | 'em_andamento' | 'ganho' | 'perda'

const STAGE_KINDS: readonly StageKind[] = ['entrada', 'em_andamento', 'ganho', 'perda']

export function isStageKind(value: unknown): value is StageKind {
  return typeof value === 'string' && (STAGE_KINDS as readonly string[]).includes(value)
}

export interface ActiveStage {
  status: string
  label: string
  kind: StageKind | null
}

export interface AiStageRule {
  instructions: string | null
  can_move_stage: boolean
  can_tag: boolean
  can_edit_lead: boolean
  can_add_note: boolean
}

// Estágio sem linha em ai_pipeline_stage_rules: tudo liberado + instrução
// default equivalente ao modo clássico (ai-tools-prompt.ts) -- preserva a
// continuidade logo depois que a org liga o toggle, antes de configurar.
export const DEFAULT_STAGE_RULE: Readonly<AiStageRule> = {
  instructions: null,
  can_move_stage: true,
  can_tag: true,
  can_edit_lead: true,
  can_add_note: true,
}

// Baseado em ALLOWED_LEAD_WRITE_FIELDS (flow-processor/index.ts:56), mas
// DIVERGE de propósito: exclui 'notes'. flow-processor é ação humana
// configurada manualmente (o usuário decide o valor); aqui é o MODELO quem
// decide -- deixá-lo substituir as observações inteiras do lead por engano
// é risco de perda de dado sem nenhum benefício, já que registrar_nota já é
// o caminho certo e estruturado pra anotação da IA. Nunca incluir
// status/org_id/tags/lead_score: cada um tem caminho próprio com
// validação/atomicidade.
export const AI_EDITABLE_LEAD_FIELDS = ['name', 'email', 'phone', 'city', 'category'] as const
export type AiEditableLeadField = typeof AI_EDITABLE_LEAD_FIELDS[number]

export function isAiEditableLeadField(value: string): value is AiEditableLeadField {
  return (AI_EDITABLE_LEAD_FIELDS as readonly string[]).includes(value)
}

// Teto de segurança da spec: uma resposta patológica do modelo nunca
// executa mais que isto numa única mensagem.
export const MAX_TOOL_CALLS_PER_MESSAGE = 5

// Tags que o modo CLÁSSICO já aplica sozinho (ai-tools-prompt.ts,
// buildDefaultStageInstruction, e o motor clássico em index.ts) -- único
// vocabulário que não seria coberto só pelo sufixo "-ia".
const AI_ORIGIN_TAG_SUFFIX = '-ia'
const AI_ORIGIN_TAG_EXACT = new Set(['bot-detectado'])

// Achado HIGH da review (Task 22, decisão do dono): remover_tag só pode
// mirar tag de origem da própria IA -- sem isso, uma mensagem manipuladora
// do lead poderia fazer o modelo remover uma tag humana (ex. "vip") sem
// nenhuma restrição estrutural, só a instrução em texto do prompt.
export function isAiOriginTag(tag: string): boolean {
  return tag.endsWith(AI_ORIGIN_TAG_SUFFIX) || AI_ORIGIN_TAG_EXACT.has(tag)
}

// Threshold do gate de confiança de mover_estagio_pipeline (achado HIGH da
// review, Task 22, decisão do dono): mesma ordem de grandeza do piso mais
// baixo usado pelo modo clássico pra "interesse" (0.83) -- não tão alto
// quanto o piso de "negativo" (0.87) porque a tool serve pra mover em
// QUALQUER direção, não só confirmar rejeição.
export const MOVE_STAGE_MIN_CONFIDENCE = 0.85

// Fallback quando a org não tem nenhuma linha ativa em pipeline_stages --
// espelha DEFAULT_PIPELINE_STAGES do frontend (pipelineDefaults.ts).
// 'vendido' fica de fora de propósito: não é semeado por padrão (migration
// 546), e mover um lead pra uma coluna inexistente o tiraria do Kanban.
export const DEFAULT_SYSTEM_STAGES: readonly ActiveStage[] = [
  { status: 'novo', label: 'Novo', kind: 'entrada' },
  { status: 'em_contato', label: 'Em Contato', kind: 'em_andamento' },
  { status: 'qualificado', label: 'Qualificado', kind: 'ganho' },
  { status: 'descartado', label: 'Descartado', kind: 'perda' },
]

export const STAGE_KIND_LABELS: Record<StageKind, string> = {
  entrada: 'entrada',
  em_andamento: 'em andamento',
  ganho: 'ganho',
  perda: 'perda',
}

const MAX_STAGE_LABEL_LENGTH = 40

// Label de estágio é texto livre do admin da org e vai pro prompt e pra
// descrição da tool -- tira quebra de linha/aspas/sinais de tag que
// poderiam quebrar a estrutura do prompt.
export function sanitizeStageLabel(label: string): string {
  const clean = label.replace(/["<>`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_STAGE_LABEL_LENGTH)
  return clean === '' ? 'Sem nome' : clean
}

export function describeStage(stage: ActiveStage): string {
  return `"${stage.status}" = ${stage.label}${stage.kind ? ` (${STAGE_KIND_LABELS[stage.kind]})` : ''}`
}

export interface OpenAiToolParameter {
  type: 'string' | 'number' | 'array'
  description: string
  enum?: string[]
  // Só pra type:'array' (schema da OpenAI exige -- lista de string sempre,
  // nenhuma tool usa lista de outra coisa).
  items?: { type: 'string' }
}

export interface OpenAiTool {
  type: 'function'
  function: {
    name: AiToolName
    description: string
    parameters: {
      type: 'object'
      properties: Record<string, OpenAiToolParameter>
      required: string[]
      additionalProperties: false
    }
  }
}

// Sem `strict: true` de propósito: Structured Outputs é incompatível com
// chamadas paralelas (a spec exige várias tools numa resposta). Todo
// argumento é revalidado nos executores (ai-tools-executors.ts).
// `required` default = todas as properties (as outras 4 tools continuam
// assim); registrar_nota é a única com parâmetro opcional de verdade.
function makeTool(
  name: AiToolName,
  description: string,
  properties: Record<string, OpenAiToolParameter>,
  required: string[] = Object.keys(properties),
): OpenAiTool {
  return {
    type: 'function',
    function: {
      name,
      description,
      parameters: { type: 'object', properties, required, additionalProperties: false },
    },
  }
}

// Filtra pelas 4 flags da regra do estágio ATUAL: capacidade desligada =
// tool nem entra no array (restrição estrutural, não checagem pós-facto).
export function buildToolsForStage(rule: AiStageRule, activeStages: readonly ActiveStage[]): OpenAiTool[] {
  const tools: OpenAiTool[] = []

  if (rule.can_move_stage && activeStages.length > 0) {
    tools.push(makeTool(
      'mover_estagio_pipeline',
      `Move o lead para outro estágio (coluna) do funil de vendas desta conta. Estágios disponíveis: ${activeStages.map(describeStage).join('; ')}.`,
      {
        status: {
          type: 'string',
          enum: activeStages.map(s => s.status),
          description: 'Identificador (slug) do estágio de destino — use exatamente um dos valores permitidos.',
        },
        motivo: {
          type: 'string',
          description: 'Motivo curto (até 200 caracteres) citando um trecho concreto da conversa.',
        },
        // Gate de confiança em código (achado HIGH da review, Task 22,
        // decisão do dono): mesmo espírito do threshold do modo clássico --
        // sem isso, nada verificava em código se a decisão de mover tinha
        // evidência real, só a instrução em texto do prompt.
        confianca: {
          type: 'number',
          description: `Sua confiança real (0.0 a 1.0) de que mover para este estágio é a ação certa, com base em evidência concreta da conversa. Abaixo de ${MOVE_STAGE_MIN_CONFIDENCE} a movimentação é rejeitada — nesse caso, não chame esta ferramenta.`,
        },
      },
      ['status', 'motivo', 'confianca'],
    ))
  }

  if (rule.can_tag) {
    tools.push(makeTool('aplicar_tag', 'Adiciona uma tag ao lead (se ele ainda não tiver).', {
      tag: { type: 'string', description: 'Nome da tag, até 50 caracteres (ex.: "qualificado-ia").' },
    }))
    tools.push(makeTool(
      'remover_tag',
      'Remove uma tag que o lead já possui. Só funciona para tags aplicadas pela própria IA (sufixo "-ia" ou tags do sistema como "bot-detectado") — tags aplicadas manualmente por uma pessoa nunca podem ser removidas por aqui.',
      { tag: { type: 'string', description: 'Nome exato da tag a remover.' } },
    ))
  }

  if (rule.can_add_note) {
    tools.push(makeTool(
      'registrar_nota',
      'Registra uma anotação no histórico de qualificação do lead (visível para a equipe, mesmo card "Anotações da IA" do Kanban). Preencha confianca/pontos_fortes/pontos_atencao quando a nota for uma qualificação de perfil (ex.: avaliar se o lead é promissor) -- do contrário deixe-os de fora e use só "nota".',
      {
        nota: { type: 'string', description: 'Texto da anotação/recomendação, até 500 caracteres, citando sinais concretos da conversa.' },
        confianca: { type: 'number', description: 'Opcional. Confiança da qualificação de perfil, de 0.0 a 1.0.' },
        pontos_fortes: { type: 'array', items: { type: 'string' }, description: 'Opcional, até 4 itens. Sinais concretos que tornam o lead promissor.' },
        pontos_atencao: { type: 'array', items: { type: 'string' }, description: 'Opcional, até 3 itens. Sinais de alerta a observar.' },
      },
      ['nota'],
    ))
  }

  if (rule.can_edit_lead) {
    tools.push(makeTool(
      'editar_lead',
      'Atualiza UM dado cadastral do lead (nome, e-mail, telefone, cidade ou categoria) quando o PRÓPRIO lead informou esse dado explicitamente na conversa. Para anotações, use registrar_nota.',
      {
        campo: { type: 'string', enum: [...AI_EDITABLE_LEAD_FIELDS], description: 'Campo do lead a atualizar.' },
        valor: { type: 'string', description: 'Novo valor do campo, exatamente como o lead informou.' },
      },
    ))
  }

  return tools
}
