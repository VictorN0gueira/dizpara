import type { Node, Edge, Viewport } from '@xyflow/react'

// ============================================================
// Tipos de dados do banco
// ============================================================

export interface FlowAutomation {
  id: string
  org_id: string
  created_by: string | null
  name: string
  description: string | null
  enabled: boolean
  nodes: FlowNode[]
  edges: FlowEdge[]
  viewport: Viewport
  trigger_type: string | null
  trigger_types: string[] | null
  run_count: number
  last_run_at: string | null
  created_at: string
  updated_at: string
}

export interface FlowRun {
  id: string
  flow_id: string
  org_id: string
  lead_id: string | null
  triggered_by: 'system' | 'manual' | string
  status: 'running' | 'success' | 'error' | 'skipped' | 'pending'
  error_msg: string | null
  started_at: string
  finished_at: string | null
  duration_ms: number | null
  nodes_log: FlowNodeLog[]
}

export interface FlowNodeLog {
  node_id: string
  type: string
  status: 'success' | 'error' | 'skipped' | 'running' | 'pending'
  duration_ms: number | undefined
  input?: Record<string, unknown>
  output?: Record<string, unknown>
  error?: string
}

// ============================================================
// Tipos de nodes do grafo
// ============================================================

// Gatilhos
export type TriggerNodeType =
  | 'trigger_lead_created'
  | 'trigger_lead_status_changed'
  | 'trigger_tag_added'
  | 'trigger_message_received'
  | 'trigger_form_submitted'
  | 'trigger_lead_in_group'
  | 'trigger_campaign_sent'
  | 'trigger_campaign_replied'
  | 'trigger_scheduled'
  | 'trigger_manual'

// Resources de ação
export type ActionResource =
  | 'lead'
  | 'tag'
  | 'group'
  | 'campaign'
  | 'whatsapp'
  | 'email'
  | 'http'
  | 'ai_agent'

// Operations por resource
export type LeadOperation =
  | 'update_field'
  | 'change_status'
  | 'update_score'
  | 'add_note'
  | 'favorite'
  | 'unfavorite'
  | 'add_tag'
  | 'remove_tag'
  | 'assign_to_group'
  | 'remove_from_group'

export type TagOperation = 'create' | 'delete' | 'add_to_lead' | 'remove_from_lead'
export type GroupOperation = 'add_lead' | 'remove_lead' | 'create'
export type CampaignOperation = 'start_for_lead' | 'pause' | 'resume'
export type WhatsappOperation = 'send_message'
export type EmailOperation = 'send_email'
export type HttpOperation = 'request'
export type AiAgentOperation = 'chat'

export type ActionOperation =
  | LeadOperation
  | TagOperation
  | GroupOperation
  | CampaignOperation
  | WhatsappOperation
  | EmailOperation
  | HttpOperation
  | AiAgentOperation

// Tipos de nodes lógicos
export type LogicNodeType = 'logic_if' | 'logic_switch' | 'logic_delay'

export type FlowNodeType = TriggerNodeType | 'action' | 'ai_agent' | 'llm_model' | 'http_tool' | 'calculator_tool' | 'knowledge_base_tool' | 'mcp_tool' | 'simple_memory' | LogicNodeType

// ============================================================
// Dados específicos por tipo de node
// ============================================================

export interface TriggerNodeData {
  label: string
  // Condições opcionais
  from_status?: string
  to_status?: string
  tag?: string
  form_id?: string
  group_id?: string
  campaign_id?: string
  skip_bulk_import?: boolean
  run_at?: string
  repeat?: 'once' | 'daily' | 'weekly'
}

export interface ActionNodeData {
  label: string
  resource: ActionResource
  operation: ActionOperation
  // Payload dinâmico por resource/operation
  payload: Record<string, unknown>
}

export interface IfNodeData {
  label: string
  field: string
  operator: IfOperator
  value: string | number | boolean
}

export type IfOperator =
  | 'eq'
  | 'neq'
  | 'gte'
  | 'lte'
  | 'gt'
  | 'lt'
  | 'contains'
  | 'not_contains'
  | 'is_empty'
  | 'is_not_empty'

// Fase 25.3 (Ultimate Code Review — ALTO): fonte única — FlowConfigPanel.tsx
// permitia configurar até 5 cases, mas SwitchNode.tsx só renderizava (e só
// dava Handle pra conectar edge) os 4 primeiros. O 5º case existia nos
// dados, evaluateSwitchNode (flow-processor/index.ts) o resolvia
// corretamente em runtime, mas sem handle no canvas nenhuma edge podia
// sair dele — o ramo inteiro desaparecia sem log, o run terminava
// 'success' silenciosamente sem executar nada daquele segmento.
export const MAX_SWITCH_CASES = 5

export interface SwitchNodeData {
  label: string
  field: string
  cases: { id?: string; value: string; label: string }[]
}

export interface DelayNodeData {
  label: string
  amount: number
  unit: 'min' | 'hour' | 'day'
}

export interface AiAgentNodeData {
  label: string
  payload: AiAgentPayload
}
export interface LlmModelNodeData {
  label: string
  payload: LlmModelPayload
}
export interface HttpToolNodeData {
  label: string
  payload: HttpToolPayload
}
export interface CalculatorToolNodeData {
  label: string
  payload: CalculatorToolPayload
}
export interface KnowledgeBaseToolNodeData {
  label: string
  payload: KnowledgeBaseToolPayload
}
export interface McpToolNodeData {
  label: string
  payload: McpToolPayload
}
export interface SimpleMemoryNodeData {
  label: string
  payload: SimpleMemoryPayload
}

export type FlowNodeData =
  | TriggerNodeData
  | ActionNodeData
  | AiAgentNodeData
  | LlmModelNodeData
  | HttpToolNodeData
  | CalculatorToolNodeData
  | KnowledgeBaseToolNodeData
  | McpToolNodeData
  | SimpleMemoryNodeData
  | IfNodeData
  | SwitchNodeData
  | DelayNodeData

// ============================================================
// Nodes e Edges do @xyflow/react
// ============================================================

export type FlowNode = Node<Record<string, unknown>, FlowNodeType>
export type FlowEdge = Edge

// ============================================================
// Metadados de cada tipo de node (para palette + visual)
// ============================================================

export interface NodeTypeMeta {
  type: string
  label: string
  description: string
  icon: string
  category: 'trigger' | 'action' | 'logic'
  color: string
  bgColor: string
  borderColor: string
}

export const TRIGGER_NODES: NodeTypeMeta[] = [
  {
    type: 'trigger_lead_created',
    label: 'Novo Lead',
    description: 'Quando um novo lead é capturado',
    icon: 'UserPlus',
    category: 'trigger',
    color: 'text-amber-700 dark:text-amber-300',
    bgColor: 'bg-amber-50 dark:bg-amber-950/30',
    borderColor: 'border-amber-300 dark:border-amber-800',
  },
  {
    type: 'trigger_lead_status_changed',
    label: 'Status Mudou',
    description: 'Quando o status do lead muda',
    icon: 'ArrowsLeftRight',
    category: 'trigger',
    color: 'text-amber-700 dark:text-amber-300',
    bgColor: 'bg-amber-50 dark:bg-amber-950/30',
    borderColor: 'border-amber-300 dark:border-amber-800',
  },
  {
    type: 'trigger_tag_added',
    label: 'Tag Adicionada',
    description: 'Quando uma tag é adicionada ao lead',
    icon: 'Tag',
    category: 'trigger',
    color: 'text-amber-700 dark:text-amber-300',
    bgColor: 'bg-amber-50 dark:bg-amber-950/30',
    borderColor: 'border-amber-300 dark:border-amber-800',
  },
  {
    type: 'trigger_message_received',
    label: 'Mensagem Recebida',
    description: 'Quando o lead responde no WhatsApp',
    icon: 'ChatCircle',
    category: 'trigger',
    color: 'text-amber-700 dark:text-amber-300',
    bgColor: 'bg-amber-50 dark:bg-amber-950/30',
    borderColor: 'border-amber-300 dark:border-amber-800',
  },
  {
    type: 'trigger_form_submitted',
    label: 'Formulário Enviado',
    description: 'Quando alguém preenche um formulário',
    icon: 'ClipboardText',
    category: 'trigger',
    color: 'text-amber-700 dark:text-amber-300',
    bgColor: 'bg-amber-50 dark:bg-amber-950/30',
    borderColor: 'border-amber-300 dark:border-amber-800',
  },
  {
    type: 'trigger_lead_in_group',
    label: 'Adicionado a Grupo',
    description: 'Quando lead é adicionado a um grupo',
    icon: 'UsersThree',
    category: 'trigger',
    color: 'text-amber-700 dark:text-amber-300',
    bgColor: 'bg-amber-50 dark:bg-amber-950/30',
    borderColor: 'border-amber-300 dark:border-amber-800',
  },
  {
    type: 'trigger_campaign_sent',
    label: 'Campanha Enviada',
    description: 'Quando uma mensagem de campanha é enviada',
    icon: 'MegaphoneSimple',
    category: 'trigger',
    color: 'text-amber-700 dark:text-amber-300',
    bgColor: 'bg-amber-50 dark:bg-amber-950/30',
    borderColor: 'border-amber-300 dark:border-amber-800',
  },
  {
    type: 'trigger_campaign_replied',
    label: 'Resposta de Campanha',
    description: 'Quando o lead responde a uma campanha',
    icon: 'ArrowBendUpLeft',
    category: 'trigger',
    color: 'text-amber-700 dark:text-amber-300',
    bgColor: 'bg-amber-50 dark:bg-amber-950/30',
    borderColor: 'border-amber-300 dark:border-amber-800',
  },
  {
    type: 'trigger_scheduled',
    label: 'Agendado',
    description: 'Executa em data/hora específica',
    icon: 'Clock',
    category: 'trigger',
    color: 'text-amber-700 dark:text-amber-300',
    bgColor: 'bg-amber-50 dark:bg-amber-950/30',
    borderColor: 'border-amber-300 dark:border-amber-800',
  },
  {
    type: 'trigger_manual',
    label: 'Manual',
    description: 'Executado manualmente pelo admin',
    icon: 'Play',
    category: 'trigger',
    color: 'text-amber-700 dark:text-amber-300',
    bgColor: 'bg-amber-50 dark:bg-amber-950/30',
    borderColor: 'border-amber-300 dark:border-amber-800',
  },
]

export const ACTION_RESOURCES: { resource: ActionResource; label: string; icon: string; color: string; bgColor: string; borderColor: string }[] = [
  { resource: 'lead', label: 'Lead', icon: 'User', color: 'text-blue-700 dark:text-blue-300', bgColor: 'bg-blue-50 dark:bg-blue-950/30', borderColor: 'border-blue-300 dark:border-blue-800' },
  { resource: 'tag', label: 'Tag', icon: 'Tag', color: 'text-blue-700 dark:text-blue-300', bgColor: 'bg-blue-50 dark:bg-blue-950/30', borderColor: 'border-blue-300 dark:border-blue-800' },
  { resource: 'group', label: 'Grupo', icon: 'UsersThree', color: 'text-blue-700 dark:text-blue-300', bgColor: 'bg-blue-50 dark:bg-blue-950/30', borderColor: 'border-blue-300 dark:border-blue-800' },
  { resource: 'campaign', label: 'Campanha', icon: 'MegaphoneSimple', color: 'text-blue-700 dark:text-blue-300', bgColor: 'bg-blue-50 dark:bg-blue-950/30', borderColor: 'border-blue-300 dark:border-blue-800' },
  { resource: 'whatsapp', label: 'WhatsApp', icon: 'WhatsappLogo', color: 'text-green-700 dark:text-green-300', bgColor: 'bg-green-50 dark:bg-green-950/30', borderColor: 'border-green-300 dark:border-green-800' },
  { resource: 'email', label: 'Email', icon: 'Envelope', color: 'text-blue-700 dark:text-blue-300', bgColor: 'bg-blue-50 dark:bg-blue-950/30', borderColor: 'border-blue-300 dark:border-blue-800' },
  { resource: 'http', label: 'HTTP', icon: 'Globe', color: 'text-cyan-700 dark:text-cyan-300', bgColor: 'bg-cyan-50 dark:bg-cyan-950/30', borderColor: 'border-cyan-300 dark:border-cyan-800' },
]

export const LOGIC_NODES: NodeTypeMeta[] = [
  {
    type: 'logic_if',
    label: 'IF / Condição',
    description: 'Divide o fluxo em Sim ou Não',
    icon: 'GitBranch',
    category: 'logic',
    color: 'text-violet-700 dark:text-violet-300',
    bgColor: 'bg-violet-50 dark:bg-violet-950/30',
    borderColor: 'border-violet-300 dark:border-violet-800',
  },
  {
    type: 'logic_switch',
    label: 'Switch',
    description: 'Divide em múltiplos caminhos',
    icon: 'ArrowsSplit',
    category: 'logic',
    color: 'text-violet-700 dark:text-violet-300',
    bgColor: 'bg-violet-50 dark:bg-violet-950/30',
    borderColor: 'border-violet-300 dark:border-violet-800',
  },
  {
    type: 'logic_delay',
    label: 'Aguardar',
    description: 'Pausa o fluxo por um tempo',
    icon: 'Timer',
    category: 'logic',
    color: 'text-slate-600 dark:text-slate-300',
    bgColor: 'bg-slate-50 dark:bg-slate-800',
    borderColor: 'border-slate-300 dark:border-slate-700',
  },
]

// Campos do lead disponíveis para condições IF/Switch
// 'favorited' removido (Fase 9 da auditoria): favoritos são por-usuário desde
// a migration 152 (tabela lead_favorites), e um trigger de automação não tem
// um usuário associado pra resolver "favoritado por quem" — getLeadFieldValue
// no backend nunca implementou esse campo, então a condição sempre resolvia
// undefined (sempre falsa), silenciosamente, pra quem selecionasse essa opção.
export const LEAD_FIELDS = [
  { value: 'score', label: 'Score (0-100)' },
  { value: 'status', label: 'Status' },
  { value: 'tags', label: 'Tags' },
  { value: 'name', label: 'Nome' },
  { value: 'email', label: 'Email' },
  { value: 'phone', label: 'Telefone' },
]

export const IF_OPERATORS: { value: IfOperator; label: string }[] = [
  { value: 'eq', label: 'igual a' },
  { value: 'neq', label: 'diferente de' },
  { value: 'gte', label: 'maior ou igual a' },
  { value: 'lte', label: 'menor ou igual a' },
  { value: 'gt', label: 'maior que' },
  { value: 'lt', label: 'menor que' },
  { value: 'contains', label: 'contém' },
  { value: 'not_contains', label: 'não contém' },
  { value: 'is_empty', label: 'está vazio' },
  { value: 'is_not_empty', label: 'não está vazio' },
]

export const LEAD_STATUSES = [
  { value: 'novo', label: 'Novo' },
  { value: 'em_contato', label: 'Em Contato' },
  { value: 'qualificado', label: 'Qualificado' },
  { value: 'descartado', label: 'Descartado' },
  { value: 'vendido', label: 'Vendido' },
]

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
export type HttpMethod = typeof HTTP_METHODS[number]

// Variáveis disponíveis em campos de texto
export const FLOW_VARS = [
  { token: '{nome}', label: 'Nome do Lead' },
  { token: '{email}', label: 'Email' },
  { token: '{telefone}', label: 'Telefone' },
  { token: '{status}', label: 'Status' },
  { token: '{score}', label: 'Score' },
  { token: '{tags}', label: 'Tags' },
  { token: '{criado_em}', label: 'Data de Criação' },
  { token: '{ai_response}', label: 'Resposta do Agente de IA' },
  { token: '{ai_model}', label: 'Modelo de IA usado' },
]

export interface AiAgentPayload {
  system_prompt?: string
  user_message?: string
  max_history_turns?: number
  use_history?: boolean
}

export interface LlmModelPayload {
  provider?: string
  credential_id?: string
  model_id?: string
  custom_model?: string
  temperature?: number
  max_tokens?: number
  timeout_sec?: number
}

export interface HttpToolPayload {
  tool_name?: string
  tool_description?: string
  url?: string
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  headers_kv?: Array<{ key: string; value: string }>
  query_params?: Array<{ key: string; value: string }>
  body_type?: 'none' | 'json' | 'form'
  body_json?: string
  body_form?: Array<{ key: string; value: string }>
  body_content_type?: string
  auth_mode?: 'none' | 'bearer' | 'basic' | 'api_key_header' | 'api_key_query'
  // Fase 26.6 (Ultimate Code Review — ALTO): o segredo em si (Bearer token,
  // senha, valor de API key) não fica mais aqui em texto puro — vive no
  // Vault (http_tool_credentials, migration 415), referenciado por este id.
  // auth_token/auth_password/auth_key_value seguem tipados só pra ler fluxos
  // antigos ainda não migrados (nunca escritos por composer novo).
  auth_credential_id?: string
  auth_token?: string
  auth_username?: string
  auth_password?: string
  auth_key_name?: string
  auth_key_value?: string
  timeout_sec?: number
}

export interface SimpleMemoryPayload {
  window_size?: number
}

export type CalculatorToolPayload = {
  tool_name?: string
  tool_description?: string
}

export type KnowledgeBaseToolPayload = {
  tool_name?: string
  tool_description?: string
  provider?: string
  credential_id?: string
}

export type McpToolPayload = {
  tool_name?: string
  tool_description?: string
  mcp_server_id?: string
  mcp_tool_name?: string
  mcp_input_schema?: Record<string, unknown>
}
