import { useRef, useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useOrg } from '@/app/providers/OrgContext'
import { supabase } from '@/shared/lib/supabase'
import { CustomSelect } from '@/shared/ui/custom-select'
import { CustomCalendar } from '@/shared/ui/custom-calendar'
import type { DbWhatsappGroup, DbWhatsAppTemplate } from '@/shared/types/database'
import {
  User, Tag, UsersThree, MegaphoneSimple, WhatsappLogo, Envelope, Globe, Robot,
} from '@phosphor-icons/react'
// Bloco 8c (Fase 3): reusa o mesmo pipeline de template Meta que
// campanhas/sequência/automações (Blocos 6b-1/8a/8b) já usam -- nunca
// duplicar a lógica de parse/bindings/modo aqui.
import { parseTemplateComponents } from '@/shared/lib/whatsappTemplate/parse'
import { deriveBindingSlots, defaultBindings, type TemplateBindings } from '@/shared/lib/whatsappTemplate/bindings'
import type { MessageMode } from '@/shared/lib/whatsappTemplate/messageMode'
import { MetaModeSelector } from '@/features/campaigns/components/wizard/meta/MetaModeSelector'
import { TemplateBindingsForm } from '@/features/campaigns/components/wizard/meta/TemplateBindingsForm'
import { AiAgentConfigPanel } from './AiAgentConfigPanel'
import { HttpAuthCredentialField } from './HttpAuthCredentialField'
import { LlmModelConfigPanel } from './LlmModelConfigPanel'
import { HttpToolConfigPanel } from './HttpToolConfigPanel'
import { KnowledgeBaseToolConfigPanel } from './KnowledgeBaseToolConfigPanel'
import { McpToolConfigPanel } from './McpToolConfigPanel'
import { SimpleMemoryConfigPanel } from './SimpleMemoryConfigPanel'
import { TestNodeModal } from './TestNodeModal'
import {
  type FlowNode,
  type FlowEdge,
  type ActionResource,
  type ActionOperation,
  type LeadOperation,
  type IfOperator,
  type KnowledgeBaseToolPayload,
  type McpToolPayload,
  TRIGGER_NODES,
  ACTION_RESOURCES,
  LEAD_FIELDS,
  IF_OPERATORS,
  LEAD_STATUSES,
  HTTP_METHODS,
  FLOW_VARS,
  MAX_SWITCH_CASES,
} from './types'
import { getNodeIssues } from './nodeValidation'
import { ALIAS_ELIGIBLE_TYPES } from './nodeDefaults'

// ============================================================
// Props
// ============================================================

type Props = {
  selectedNode: FlowNode | null
  onChangeData: (nodeId: string, newData: Partial<FlowNode['data']>) => void
  nodes?: FlowNode[]
  edges?: FlowEdge[]
  flowId?: string
  orgId?: string
}

// ============================================================
// Helpers — upstream graph traversal
// ============================================================

type FlowVar = typeof FLOW_VARS[number]

const LEAD_VARS: FlowVar[] = FLOW_VARS.filter(v => !v.token.startsWith('{ai_'))
const AI_VARS: FlowVar[] = FLOW_VARS.filter(v => v.token.startsWith('{ai_'))

export function getUpstreamNodes(nodeId: string, nodes: FlowNode[], edges: FlowEdge[]): FlowNode[] {
  const result: FlowNode[] = []
  const visited = new Set<string>([nodeId])
  const queue = [nodeId]
  while (queue.length > 0) {
    const current = queue.shift()!
    for (const edge of edges) {
      if (edge.target === current) {
        const up = nodes.find(n => n.id === edge.source)
        if (up && !visited.has(up.id)) {
          visited.add(up.id)
          result.push(up)
          queue.push(up.id)
        }
      }
    }
  }
  return result
}

// Campos conhecidos e úteis no `output` gravado pelo motor por tipo de nó (ver flow-processor/index.ts nodesLog.push).
const NODE_OUTPUT_FIELDS: Partial<Record<string, Array<{ field: string; label: string }>>> = {
  ai_agent: [{ field: 'ai_response', label: 'Resposta da IA' }],
}
function actionOutputFields(resource: unknown): Array<{ field: string; label: string }> {
  return resource === 'http'
    ? [{ field: 'status', label: 'Status HTTP' }, { field: 'body', label: 'Corpo da resposta' }]
    : []
}

export function buildContextVars(nodeId: string, nodes: FlowNode[], edges: FlowEdge[]): FlowVar[] {
  const upstreamNodes = getUpstreamNodes(nodeId, nodes, edges)
  const upstreamTypes = new Set(upstreamNodes.map(n => String(n.type)))
  const base = upstreamTypes.has('ai_agent') ? [...LEAD_VARS, ...AI_VARS] : LEAD_VARS

  const nodeVars: FlowVar[] = []
  for (const up of upstreamNodes) {
    const alias = String((up.data as Record<string, unknown> | undefined)?.alias ?? '')
    if (!alias) continue
    const fields = up.type === 'action'
      ? actionOutputFields((up.data as Record<string, unknown> | undefined)?.resource)
      : NODE_OUTPUT_FIELDS[String(up.type)] ?? []
    for (const { field, label } of fields) {
      nodeVars.push({ token: `{no:${alias}.${field}}`, label: `${label} (${alias})` })
    }
  }

  return [...base, ...nodeVars]
}

// ============================================================
// Operações por resource
// ============================================================

const LEAD_OPERATIONS: { value: LeadOperation; label: string }[] = [
  { value: 'change_status', label: 'Mudar status' },
  { value: 'add_tag', label: 'Adicionar tag' },
  { value: 'remove_tag', label: 'Remover tag' },
  { value: 'add_note', label: 'Adicionar nota' },
  { value: 'update_score', label: 'Atualizar score' },
  { value: 'update_field', label: 'Atualizar campo' },
  { value: 'assign_to_group', label: 'Adicionar a grupo' },
  { value: 'remove_from_group', label: 'Remover de grupo' },
  { value: 'favorite', label: 'Favoritar' },
  { value: 'unfavorite', label: 'Desfavoritar' },
]

const TAG_OPERATIONS: { value: string; label: string }[] = [
  { value: 'create', label: 'Criar tag' },
  { value: 'delete', label: 'Deletar tag' },
  { value: 'add_to_lead', label: 'Adicionar ao lead' },
  { value: 'remove_from_lead', label: 'Remover do lead' },
]

const GROUP_OPERATIONS: { value: string; label: string }[] = [
  { value: 'add_lead', label: 'Adicionar lead' },
  { value: 'remove_lead', label: 'Remover lead' },
  { value: 'create', label: 'Criar grupo' },
]

const CAMPAIGN_OPERATIONS: { value: string; label: string }[] = [
  { value: 'start_for_lead', label: 'Iniciar para lead' },
  { value: 'pause', label: 'Pausar' },
  { value: 'resume', label: 'Retomar' },
]

const OPERATIONS_BY_RESOURCE: Record<ActionResource, { value: string; label: string }[]> = {
  lead: LEAD_OPERATIONS,
  tag: TAG_OPERATIONS,
  group: GROUP_OPERATIONS,
  campaign: CAMPAIGN_OPERATIONS,
  whatsapp: [{ value: 'send_message', label: 'Enviar mensagem' }],
  email: [{ value: 'send_email', label: 'Enviar email' }],
  http: [{ value: 'request', label: 'Requisição HTTP' }],
  ai_agent: [{ value: 'chat', label: 'Conversar com Agente' }],
}

const LEAD_UPDATE_FIELDS = [
  { value: 'name', label: 'Nome' },
  { value: 'email', label: 'Email' },
  { value: 'phone', label: 'Telefone' },
  { value: 'city', label: 'Cidade' },
  { value: 'category', label: 'Categoria' },
  { value: 'notes', label: 'Notas' },
]

const SCORE_OPERATIONS = [
  { value: 'set', label: 'Definir' },
  { value: 'increment', label: 'Incrementar' },
  { value: 'decrement', label: 'Decrementar' },
]

// ============================================================
// Helpers de estilo
// ============================================================

const inputCls = 'w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300 dark:focus:ring-slate-600'
const textareaCls = 'w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-200 rounded-lg px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-slate-300 dark:focus:ring-slate-600'
const labelCls = 'block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1'
const fieldCls = 'flex flex-col'

// ============================================================
// VarChips — botões que inserem variáveis em textareas
// ============================================================

type VarChipsProps = {
  fieldRef: React.RefObject<HTMLTextAreaElement | HTMLInputElement | null>
  onInsert: (newValue: string) => void
  vars?: FlowVar[]
}

export function VarChips({ fieldRef, onInsert, vars = LEAD_VARS }: VarChipsProps) {
  function insert(token: string) {
    const el = fieldRef.current
    if (!el) return
    const start = el.selectionStart ?? el.value.length
    const end = el.selectionEnd ?? el.value.length
    const next = el.value.slice(0, start) + token + el.value.slice(end)
    onInsert(next)
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(start + token.length, start + token.length)
    })
  }

  const leadVars = vars.filter(v => !v.token.startsWith('{ai_'))
  const aiVars = vars.filter(v => v.token.startsWith('{ai_'))

  return (
    <div className="mt-1 flex flex-col gap-1">
      <div className="flex flex-wrap gap-1">
        {leadVars.map((v) => (
          <button
            key={v.token}
            type="button"
            onClick={() => insert(v.token)}
            className="px-2 py-0.5 text-xs rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 hover:text-indigo-700 dark:hover:text-indigo-300 hover:border-indigo-200 dark:hover:border-indigo-800 border border-slate-200 dark:border-slate-700 transition-colors"
            title={v.label}
          >
            {v.token}
          </button>
        ))}
      </div>
      {aiVars.length > 0 && (
        <div className="flex flex-wrap gap-1">
          <span className="text-[10px] text-violet-500 dark:text-violet-400 font-medium self-center mr-1">IA:</span>
          {aiVars.map((v) => (
            <button
              key={v.token}
              type="button"
              onClick={() => insert(v.token)}
              className="px-2 py-0.5 text-xs rounded bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 hover:bg-violet-100 dark:hover:bg-violet-900/40 border border-violet-200 dark:border-violet-800 transition-colors"
              title={v.label}
            >
              {v.token}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// ============================================================
// Componente principal
// ============================================================

export function FlowConfigPanel({ selectedNode, onChangeData, nodes = [], edges = [], flowId, orgId: orgIdProp }: Props) {
  const { org, canUseWhatsApp } = useOrg()
  const orgId = orgIdProp ?? org?.id
  const [showTestModal, setShowTestModal] = useState(false)

  const contextVars = selectedNode ? buildContextVars(selectedNode.id, nodes, edges) : LEAD_VARS
  const nodeIssues = selectedNode ? getNodeIssues(selectedNode, edges, nodes) : []

  // ---- Dados dos nós a montante (último run bem-sucedido) ----
  const upstreamNodes = selectedNode ? getUpstreamNodes(selectedNode.id, nodes, edges) : []
  const upstreamIds = upstreamNodes.map(n => n.id)

  const { data: prevNodeOutputs } = useQuery({
    queryKey: ['flow-prev-outputs', flowId, selectedNode?.id, upstreamIds.join(',')],
    enabled: !!flowId && !!selectedNode && upstreamIds.length > 0,
    staleTime: 30_000,
    queryFn: async () => {
      const { data: run } = await supabase
        .from('flow_automation_runs')
        .select('nodes_log')
        .eq('flow_id', flowId!)
        .eq('status', 'success')
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (!run?.nodes_log) return []
      const logs = run.nodes_log as Array<{ node_id: string; type: string; output?: Record<string, unknown> }>
      return logs
        .filter(l => upstreamIds.includes(l.node_id) && l.output)
        .map(l => ({ ...l, alias: String((upstreamNodes.find(n => n.id === l.node_id)?.data as Record<string, unknown> | undefined)?.alias ?? '') }))
    },
  })

  // ---- queries ----

  const { data: groups = [] } = useQuery({
    queryKey: ['flow-groups', orgId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('lead_groups')
        .select('id, name')
        .eq('org_id', orgId!)
        .order('name')
      if (error) throw error
      return data ?? []
    },
    enabled: !!orgId,
  })

  const { data: campaigns = [] } = useQuery({
    queryKey: ['flow-campaigns', orgId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaigns')
        .select('id, name')
        .eq('org_id', orgId!)
        .order('name')
      if (error) throw error
      const all = data ?? []
      if (all.length === 0) return all
      // Exclui campanhas de grupo de WhatsApp — não fazem sentido no node "Campanha"
      // (que adiciona 1 lead por vez a uma campanha; grupo já tem lista fixa de destinatários).
      const { data: groupRows } = await supabase
        .from('campaign_recipients')
        .select('campaign_id')
        .eq('recipient_type', 'wa_group')
        .in('campaign_id', all.map(c => c.id))
      const groupCampaignIds = new Set((groupRows ?? []).map(r => r.campaign_id))
      return all.filter(c => !groupCampaignIds.has(c.id))
    },
    enabled: !!orgId,
  })

  const { data: waInstances = [] } = useQuery({
    queryKey: ['flow-wa-instances', orgId],
    queryFn: async () => {
      // Bloco 8c (Fase 3): provider/waba_id/phone_number_id -- precisos pra
      // saber se a instância escolhida é Meta (gate de template/grupo) e pra
      // montar o phoneNumberId que o backend precisa no envio (já resolvido
      // do lado do flow-processor, mas o dado também precisa existir aqui
      // pra decidir o que a UI mostra).
      const { data, error } = await supabase
        .from('whatsapp_instances')
        .select('id, instance_name, status, provider, waba_id, phone_number_id')
        .eq('org_id', orgId!)
        .order('instance_name')
      if (error) throw error
      return data ?? []
    },
    enabled: !!orgId,
  })

  // instance_id do node WhatsApp atualmente selecionado — computado fora da query
  // para reagir à troca de instância no node sem precisar de useEffect separado.
  const selectedInstanceId = String(
    ((selectedNode?.data as Record<string, unknown> | undefined)?.payload as Record<string, unknown> | undefined)?.instance_id ?? ''
  )

  // Bloco 8c (Fase 3): mesmo padrão de selectedMetaInstanceId já usado em
  // CampaignCreateModal.tsx/Automations.tsx (Bloco 8b) -- dita se a query de
  // templates roda e se o seletor de template aparece no node de WhatsApp.
  const selectedWaInstance = waInstances.find(w => w.id === selectedInstanceId) ?? null
  const selectedMetaInstanceId = selectedWaInstance?.provider === 'meta_official' ? selectedWaInstance.id : undefined

  // Bloco 6b-1 (Fase 3): também traz templates 'pending' (não só 'approved')
  // -- mesmo raciocínio de CampaignCreateModal.tsx/Automations.tsx (usuário
  // pode vincular um template ainda em análise; o backend trata isso
  // pausando o envio até aprovar).
  const { data: selectableTemplates = [] } = useQuery<DbWhatsAppTemplate[]>({
    queryKey: ['flow-whatsapp-templates-selectable', selectedMetaInstanceId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('whatsapp_templates')
        .select('*')
        .eq('org_id', orgId!)
        .eq('instance_id', selectedMetaInstanceId!)
        .in('status', ['approved', 'pending'])
        .order('name')
      if (error) throw error
      return (data ?? []) as DbWhatsAppTemplate[]
    },
    enabled: !!orgId && !!selectedMetaInstanceId,
  })

  const { data: whatsappGroups = [] } = useQuery<DbWhatsappGroup[]>({
    queryKey: ['flow-wa-groups', orgId, selectedInstanceId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('whatsapp_groups')
        .select('*')
        .eq('org_id', orgId!)
        .eq('instance_id', selectedInstanceId)
        .order('is_favorite', { ascending: false })
        .order('name')
      if (error) throw error
      return (data ?? []) as DbWhatsappGroup[]
    },
    enabled: !!orgId && !!selectedInstanceId,
  })

  const { data: emailConfigs = [] } = useQuery({
    queryKey: ['flow-email-configs', orgId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('email_configs')
        .select('id, name')
        .eq('org_id', orgId!)
        .order('name')
      if (error) throw error
      return data ?? []
    },
    enabled: !!orgId,
  })

  const { data: captureForms = [] } = useQuery({
    queryKey: ['flow-capture-forms', orgId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('capture_forms')
        .select('id, title, slug')
        .eq('org_id', orgId!)
        .eq('active', true)
        .order('title')
      if (error) throw error
      return data ?? []
    },
    enabled: !!orgId,
  })

  // ---- estado vazio ----

  if (!selectedNode) {
    return (
      <div className="flex-1 flex items-center justify-center p-4">
        <p className="text-sm text-slate-400 dark:text-slate-500 text-center">
          Selecione um node para configurar
        </p>
      </div>
    )
  }

  const { id, type, data } = selectedNode
  const TESTABLE_TYPES = new Set(['action', 'ai_agent', 'logic_if', 'logic_switch', 'logic_delay'])

  function patch(partial: Partial<FlowNode['data']>) {
    onChangeData(id, partial)
  }

  // ---- header ----

  const meta =
    TRIGGER_NODES.find((n) => n.type === type) ??
    (type === 'action' ? { label: 'Ação', color: 'text-blue-700 dark:text-blue-400' } : null) ??
    (type === 'ai_agent' ? { label: 'Agente de IA', color: 'text-violet-700 dark:text-violet-300' } : null) ??
    (type === 'llm_model' ? { label: 'Modelo de IA', color: 'text-blue-600 dark:text-blue-400' } : null) ??
    (type === 'http_tool' ? { label: 'Ferramenta HTTP', color: 'text-cyan-600 dark:text-cyan-400' } : null) ??
    (type === 'knowledge_base_tool' ? { label: 'Base de Conhecimento', color: 'text-green-600 dark:text-green-400' } : null) ??
    (type === 'simple_memory' ? { label: 'Memória Simples', color: 'text-violet-600 dark:text-violet-300' } : null) ??
    [...[{ type: 'logic_if', label: 'IF / Condição', color: 'text-violet-700 dark:text-violet-300' },
          { type: 'logic_switch', label: 'Switch', color: 'text-violet-700 dark:text-violet-300' },
          { type: 'logic_delay', label: 'Aguardar', color: 'text-slate-600 dark:text-slate-300' }]].find((n) => n.type === type)

  const nodeLabel = meta?.label ?? type ?? 'Node'
  const nodeColor = (meta as { color?: string })?.color ?? 'text-slate-700 dark:text-slate-300'

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-700">
        <p className="text-xs font-medium text-slate-400 dark:text-slate-500 uppercase tracking-wide mb-0.5">
          Configurar node
        </p>
        <p className={`text-sm font-semibold ${nodeColor}`}>{nodeLabel}</p>
        {ALIAS_ELIGIBLE_TYPES.has(type as FlowNode['type']) && (
          <div className="mt-1.5 flex items-center gap-1.5">
            <span className="text-[10px] text-slate-400 dark:text-slate-500">Apelido (usado em {'{no:apelido.campo}'}):</span>
            <input
              type="text"
              value={String((data as Record<string, unknown>)?.alias ?? '')}
              onChange={(e) => patch({ alias: e.target.value.trim().replace(/[^a-zA-Z0-9_-]/g, '') })}
              className="text-[11px] font-mono px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-200 w-24 focus:outline-none focus:ring-1 focus:ring-blue-400"
            />
          </div>
        )}
        {TESTABLE_TYPES.has(String(type)) && flowId && orgId && (
          <button
            type="button"
            onClick={() => setShowTestModal(true)}
            className="mt-2 text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 hover:underline"
          >
            Testar nó
          </button>
        )}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-4">
        {/* ---- Pendências de configuração ---- */}
        {nodeIssues.length > 0 && (
          <div className="rounded-lg border border-amber-300 dark:border-amber-700/50 bg-amber-50 dark:bg-amber-900/20 px-3 py-2">
            <p className="text-[11px] font-semibold text-amber-700 dark:text-amber-400 mb-1">
              {nodeIssues.length === 1 ? '1 pendência' : `${nodeIssues.length} pendências`}
            </p>
            <ul className="space-y-0.5">
              {nodeIssues.map((issue, i) => (
                <li key={i} className="text-[11px] text-amber-700 dark:text-amber-300 flex items-start gap-1">
                  <span className="mt-0.5">•</span>
                  <span>{issue}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* ---- TRIGGER nodes ---- */}
        {typeof type === 'string' && type.startsWith('trigger_') && (
          <TriggerPanel
            nodeId={id}
            type={type}
            data={data as unknown as import('./types').TriggerNodeData}
            groups={groups as { id: string; name: string }[]}
            campaigns={campaigns as { id: string; name: string }[]}
            captureForms={captureForms as { id: string; title: string; slug: string }[]}
            patch={patch}
          />
        )}

        {/* ---- AI AGENT node — system prompt + user message + history ---- */}
        {type === 'ai_agent' && (
          <div className="p-4">
            <AiAgentConfigPanel
              node={{ id: selectedNode.id, data: { payload: selectedNode.data?.payload as Record<string, unknown> ?? {} } }}
              onChangeData={onChangeData}
              vars={contextVars}
              flowId={flowId}
            />
          </div>
        )}

        {/* ---- LLM MODEL node — provider + credential + model + advanced ---- */}
        {type === 'llm_model' && (
          <div className="p-4">
            <LlmModelConfigPanel
              node={{ id: selectedNode.id, data: { payload: selectedNode.data?.payload as Record<string, unknown> ?? {} } }}
              onChangeData={onChangeData}
            />
          </div>
        )}

        {/* ---- SIMPLE MEMORY node ---- */}
        {type === 'simple_memory' && (
          <div className="p-4">
            <SimpleMemoryConfigPanel
              node={{ id: selectedNode.id, data: selectedNode.data as Record<string, unknown> }}
              onChangeData={onChangeData}
            />
          </div>
        )}

        {/* ---- HTTP TOOL node ---- */}
        {type === 'http_tool' && (
          <div className="p-4">
            <HttpToolConfigPanel
              node={{ id: selectedNode.id, data: selectedNode.data as Record<string, unknown> }}
              onChangeData={onChangeData}
              vars={contextVars}
            />
          </div>
        )}

        {/* ---- KNOWLEDGE BASE TOOL node — credencial OpenAI (embeddings) ---- */}
        {type === 'knowledge_base_tool' && (
          <div className="p-4">
            <KnowledgeBaseToolConfigPanel
              nodeId={id}
              payload={(data as Record<string, unknown>)?.payload as KnowledgeBaseToolPayload ?? {}}
              orgId={orgId}
              onChangeData={onChangeData}
            />
          </div>
        )}

        {/* ---- MCP TOOL node — servidor + ferramenta remota ---- */}
        {type === 'mcp_tool' && (
          <div className="p-4">
            <McpToolConfigPanel
              key={id}
              nodeId={id}
              payload={(data as Record<string, unknown>)?.payload as McpToolPayload ?? {}}
              orgId={orgId}
              onChangeData={onChangeData}
            />
          </div>
        )}

        {/* ---- ACTION node ---- */}
        {type === 'action' && (
          <ActionPanel
            nodeId={id}
            data={data as unknown as import('./types').ActionNodeData}
            groups={groups as { id: string; name: string }[]}
            campaigns={campaigns as { id: string; name: string }[]}
            waInstances={waInstances as WaInstanceOption[]}
            whatsappGroups={whatsappGroups}
            canUseWhatsApp={canUseWhatsApp}
            emailConfigs={emailConfigs as { id: string; name: string }[]}
            selectableTemplates={selectableTemplates}
            patch={patch}
            onChangeData={onChangeData}
            contextVars={contextVars}
            flowId={flowId}
          />
        )}

        {/* ---- LOGIC IF ---- */}
        {type === 'logic_if' && (
          <IfPanel
            data={data as unknown as import('./types').IfNodeData}
            patch={patch}
          />
        )}

        {/* ---- LOGIC SWITCH ---- */}
        {type === 'logic_switch' && (
          <SwitchPanel
            data={data as unknown as import('./types').SwitchNodeData}
            patch={patch}
          />
        )}

        {/* ---- LOGIC DELAY ---- */}
        {type === 'logic_delay' && (
          <DelayPanel
            data={data as unknown as import('./types').DelayNodeData}
            patch={patch}
          />
        )}

        {/* ---- DADOS DO NÓ ANTERIOR (N8N-style) ---- */}
        {prevNodeOutputs && prevNodeOutputs.length > 0 && (
          <PrevNodeOutputPanel outputs={prevNodeOutputs} />
        )}
      </div>

      {showTestModal && flowId && orgId && (
        <TestNodeModal
          flowId={flowId}
          nodeId={id}
          orgId={orgId}
          onClose={() => setShowTestModal(false)}
        />
      )}
    </div>
  )
}

// ============================================================
// PrevNodeOutputPanel — mostra o output do nó anterior do último run
// ============================================================

const NODE_TYPE_LABEL: Record<string, string> = {
  ai_agent: 'Agente de IA',
  action: 'Ação',
  logic_if: 'Condição IF',
  logic_switch: 'Switch',
  logic_delay: 'Aguardar',
  trigger_lead_created: 'Novo Lead',
  trigger_lead_status_changed: 'Status Lead',
  trigger_tag_added: 'Tag Adicionada',
  trigger_message_received: 'Msg Recebida',
  trigger_form_submitted: 'Formulário',
  trigger_manual: 'Manual',
  trigger_scheduled: 'Agendado',
}

function PrevNodeOutputPanel({
  outputs,
}: {
  outputs: Array<{ node_id: string; type: string; alias?: string; output?: Record<string, unknown> }>
}) {
  const [copied, setCopied] = useState<string | null>(null)

  function copyVar(token: string) {
    navigator.clipboard.writeText(token).catch(() => {})
    setCopied(token)
    setTimeout(() => setCopied(null), 1800)
  }

  return (
    <div className="border border-dashed border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden">
      <div className="px-3 py-2 bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 flex items-center gap-1.5">
        <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide">
          Dados dos nós anteriores
        </span>
        <span className="text-[10px] text-slate-400 dark:text-slate-500">• clique para copiar</span>
      </div>
      <div className="p-3 flex flex-col gap-3">
        {outputs.map((item) => (
          <div key={item.node_id}>
            <p className="text-[10px] font-medium text-slate-400 dark:text-slate-500 uppercase tracking-wide mb-1.5">
              {NODE_TYPE_LABEL[item.type] ?? item.type}{item.alias ? ` (${item.alias})` : ''}
            </p>
            <div className="flex flex-col gap-1">
              {item.alias && Object.entries(item.output ?? {}).map(([key, val]) => {
                const token = `{no:${item.alias}.${key}}`
                const preview = typeof val === 'string'
                  ? val.slice(0, 80) + (val.length > 80 ? '…' : '')
                  : JSON.stringify(val).slice(0, 80)
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => copyVar(token)}
                    className="flex items-start gap-2 text-left px-2 py-1.5 rounded-md hover:bg-violet-50 dark:hover:bg-violet-950/40 border border-transparent hover:border-violet-200 dark:hover:border-violet-800 transition-colors group"
                    title={`Copiar ${token}`}
                  >
                    <span className="shrink-0 font-mono text-[11px] text-violet-700 dark:text-violet-400 font-semibold mt-0.5 group-hover:text-violet-800 dark:group-hover:text-violet-300">
                      {copied === token ? '✓ copiado' : token}
                    </span>
                    <span className="text-[10px] text-slate-400 dark:text-slate-500 leading-relaxed break-all">
                      {preview}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

// ============================================================
// TriggerPanel
// ============================================================

type TriggerPanelProps = {
  nodeId: string
  type: string
  data: import('./types').TriggerNodeData
  groups: { id: string; name: string }[]
  campaigns: { id: string; name: string }[]
  captureForms: { id: string; title: string; slug: string }[]
  patch: (partial: Partial<FlowNode['data']>) => void
}

function TriggerPanel({ type, data, groups, campaigns, captureForms, patch }: TriggerPanelProps) {
  if (type === 'trigger_lead_status_changed') {
    return (
      <>
        <div className={fieldCls}>
          <label className={labelCls}>De status</label>
          <CustomSelect
            value={data.from_status ?? '__any__'}
            onValueChange={(val) => patch({ from_status: val === '__any__' ? undefined : val })}
            options={[{ value: '__any__', label: 'Qualquer status' }, ...LEAD_STATUSES]}
            size="sm"
          />
        </div>
        <div className={fieldCls}>
          <label className={labelCls}>Para status</label>
          <CustomSelect
            value={data.to_status ?? '__any__'}
            onValueChange={(val) => patch({ to_status: val === '__any__' ? undefined : val })}
            options={[{ value: '__any__', label: 'Qualquer status' }, ...LEAD_STATUSES]}
            size="sm"
          />
        </div>
      </>
    )
  }

  if (type === 'trigger_tag_added') {
    return (
      <div className={fieldCls}>
        <label className={labelCls}>Tag</label>
        <input
          className={inputCls}
          type="text"
          placeholder="Nome da tag"
          value={data.tag ?? ''}
          onChange={(e) => patch({ tag: e.target.value })}
        />
      </div>
    )
  }

  if (type === 'trigger_form_submitted') {
    return (
      <div className={fieldCls}>
        <label className={labelCls}>Formulário (opcional)</label>
        <CustomSelect
          value={data.form_id ?? '__any__'}
          onValueChange={(val) => patch({ form_id: val === '__any__' ? undefined : val })}
          options={[
            { value: '__any__', label: 'Qualquer formulário' },
            ...captureForms.map((f) => ({ value: f.id, label: f.title })),
          ]}
          size="sm"
        />
        {captureForms.length === 0 && (
          <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">
            Nenhum formulário ativo encontrado nesta org.
          </p>
        )}
      </div>
    )
  }

  if (type === 'trigger_lead_in_group') {
    return (
      <div className={fieldCls}>
        <label className={labelCls}>Grupo</label>
        <CustomSelect
          value={data.group_id ?? '__any__'}
          onValueChange={(val) => patch({ group_id: val === '__any__' ? undefined : val })}
          options={[{ value: '__any__', label: 'Qualquer grupo' }, ...groups.map(g => ({ value: g.id, label: g.name }))]}
          size="sm"
        />
      </div>
    )
  }

  if (type === 'trigger_campaign_sent' || type === 'trigger_campaign_replied') {
    return (
      <div className={fieldCls}>
        <label className={labelCls}>Campanha</label>
        <CustomSelect
          value={data.campaign_id ?? '__any__'}
          onValueChange={(val) => patch({ campaign_id: val === '__any__' ? undefined : val })}
          options={[{ value: '__any__', label: 'Qualquer campanha' }, ...campaigns.map(c => ({ value: c.id, label: c.name }))]}
          size="sm"
        />
      </div>
    )
  }

  if (type === 'trigger_scheduled') {
    return (
      <>
        <div className={fieldCls}>
          <label className={labelCls}>Data e hora</label>
          <CustomCalendar
            value={data.run_at ?? ''}
            onChange={(v) => patch({ run_at: v })}
            withTime
            placeholder="Selecionar data e hora..."
          />
        </div>
        <div className={fieldCls}>
          <label className={labelCls}>Repetição</label>
          <CustomSelect
            value={data.repeat ?? 'once'}
            onValueChange={(val) => patch({ repeat: val as 'once' | 'daily' | 'weekly' })}
            options={[
              { value: 'once', label: 'Uma vez' },
              { value: 'daily', label: 'Diariamente' },
              { value: 'weekly', label: 'Semanalmente' },
            ]}
            size="sm"
          />
        </div>
      </>
    )
  }

  if (type === 'trigger_manual') {
    return (
      <p className="text-sm text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 rounded-lg px-3 py-2">
        Este fluxo será executado manualmente pelo admin.
      </p>
    )
  }

  return (
    <p className="text-sm text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 rounded-lg px-3 py-2">
      Sem configuração necessária para este gatilho.
    </p>
  )
}

// ============================================================
// ActionPanel
// ============================================================

// Bloco 8c (Fase 3): extraído pra tipo nomeado -- passa a ser usado em 3
// lugares (cast na chamada de ActionPanel + os 2 tipos de prop abaixo), e
// agora carrega provider/waba_id/phone_number_id pra decidir se a instância
// selecionada é Meta (gate de template/grupo no node de WhatsApp).
type WaInstanceOption = {
  id: string
  instance_name: string
  status: string
  provider: 'evolution' | 'meta_official'
  waba_id: string | null
  phone_number_id: string | null
}

type ActionPanelProps = {
  nodeId: string
  data: import('./types').ActionNodeData
  groups: { id: string; name: string }[]
  campaigns: { id: string; name: string }[]
  waInstances: WaInstanceOption[]
  whatsappGroups: DbWhatsappGroup[]
  canUseWhatsApp: boolean
  emailConfigs: { id: string; name: string }[]
  selectableTemplates: DbWhatsAppTemplate[]
  patch: (partial: Partial<FlowNode['data']>) => void
  onChangeData: (nodeId: string, newData: Partial<FlowNode['data']>) => void
  contextVars?: FlowVar[]
  flowId?: string
}

// ============================================================
// KVEditor — editor de pares chave/valor reutilizável
// ============================================================

type KVPair = { key: string; value: string }

function KVEditor({
  items,
  onChange,
  keyPlaceholder = 'Chave',
  valuePlaceholder = 'Valor',
}: {
  items: KVPair[]
  onChange: (items: KVPair[]) => void
  keyPlaceholder?: string
  valuePlaceholder?: string
}) {
  // IDs estáveis por posição — evita bug de foco ao remover itens do meio
  const idsRef = useRef<string[]>([])
  while (idsRef.current.length < items.length) idsRef.current.push(crypto.randomUUID())
  idsRef.current = idsRef.current.slice(0, items.length)

  function add() {
    idsRef.current.push(crypto.randomUUID())
    onChange([...items, { key: '', value: '' }])
  }

  function remove(i: number) {
    idsRef.current.splice(i, 1)
    onChange(items.filter((_, j) => j !== i))
  }

  return (
    <div className="flex flex-col gap-1.5">
      {items.map((item, i) => (
        <div key={idsRef.current[i]} className="flex gap-1 items-center">
          <input
            className={`${inputCls} flex-1 min-w-0`}
            placeholder={keyPlaceholder}
            value={item.key}
            aria-label={`${keyPlaceholder} linha ${i + 1}`}
            onChange={e => onChange(items.map((it, j) => j === i ? { ...it, key: e.target.value } : it))}
          />
          <input
            className={`${inputCls} flex-1 min-w-0`}
            placeholder={valuePlaceholder}
            value={item.value}
            aria-label={`${valuePlaceholder} linha ${i + 1}`}
            onChange={e => onChange(items.map((it, j) => j === i ? { ...it, value: e.target.value } : it))}
          />
          <button
            type="button"
            onClick={() => remove(i)}
            className="shrink-0 p-1 text-slate-400 dark:text-slate-500 hover:text-red-500 dark:hover:text-red-400 transition-colors"
            aria-label="Remover"
          >
            ✕
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={add}
        className="text-xs text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 border border-dashed border-slate-300 dark:border-slate-600 rounded-lg py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
      >
        + Adicionar
      </button>
    </div>
  )
}

// ============================================================

function ActionPanel({ nodeId, data, groups, campaigns, waInstances, whatsappGroups, canUseWhatsApp, emailConfigs, selectableTemplates, patch, onChangeData, contextVars = LEAD_VARS, flowId }: ActionPanelProps) {
  const resource = data.resource
  const operation = data.operation
  const payload = data.payload ?? {}

  function patchPayload(newPayload: Record<string, unknown>) {
    patch({ payload: { ...payload, ...newPayload } })
  }

  function setResource(r: ActionResource) {
    const firstOp = OPERATIONS_BY_RESOURCE[r]?.[0]?.value as ActionOperation
    patch({ resource: r, operation: firstOp, payload: {} })
  }

  function setOperation(op: ActionOperation) {
    patch({ operation: op })
  }

  // Auto-select 'chat' for ai_agent (only one operation)
  useEffect(() => {
    if (resource === 'ai_agent' && !operation) {
      patch({ operation: 'chat' as ActionOperation })
    }
  }, [resource, operation]) // eslint-disable-line react-hooks/exhaustive-deps

  const operations = resource ? OPERATIONS_BY_RESOURCE[resource] : []

  return (
    <>
      {/* Resource selector */}
      <div className={fieldCls}>
        <label className={labelCls}>Resource</label>
        <div className="grid grid-cols-4 gap-1">
          {ACTION_RESOURCES.map((r) => (
            <button
              key={r.resource}
              type="button"
              onClick={() => setResource(r.resource)}
              className={`flex flex-col items-center justify-center gap-1 py-2 px-0.5 rounded-lg border font-medium transition-colors overflow-hidden ${
                resource === r.resource
                  ? 'border-slate-400 dark:border-slate-500 bg-slate-100 dark:bg-slate-700 text-slate-800 dark:text-slate-100'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-700'
              }`}
            >
              <ResourceIcon resource={r.resource} />
              <span className="text-[10px] leading-tight w-full text-center truncate px-0.5">
                {r.label}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Operation selector — hidden for ai_agent (single operation: chat) */}
      {resource && resource !== 'ai_agent' && (
        <div className={fieldCls}>
          <label className={labelCls}>Operação</label>
          <CustomSelect
            value={operation ?? ''}
            onValueChange={(val) => setOperation(val as ActionOperation)}
            options={operations}
            placeholder="Selecione…"
            size="sm"
          />
        </div>
      )}

      {/* Payload fields */}
      {resource && operation && (
        <ActionPayloadFields
          nodeId={nodeId}
          resource={resource}
          operation={operation}
          payload={payload}
          groups={groups}
          campaigns={campaigns}
          waInstances={waInstances}
          whatsappGroups={whatsappGroups}
          canUseWhatsApp={canUseWhatsApp}
          emailConfigs={emailConfigs}
          selectableTemplates={selectableTemplates}
          patchPayload={patchPayload}
          onChangeData={onChangeData}
          contextVars={contextVars}
          flowId={flowId}
        />
      )}
    </>
  )
}

const RESOURCE_ICON_MAP: Record<ActionResource, React.ElementType> = {
  lead: User,
  tag: Tag,
  group: UsersThree,
  campaign: MegaphoneSimple,
  whatsapp: WhatsappLogo,
  email: Envelope,
  http: Globe,
  ai_agent: Robot,
}

function ResourceIcon({ resource }: { resource: ActionResource }) {
  const Icon = RESOURCE_ICON_MAP[resource] ?? User
  return <Icon size={18} weight="bold" />
}

// ============================================================
// ActionPayloadFields
// ============================================================

type PayloadFieldsProps = {
  nodeId: string
  resource: ActionResource
  operation: ActionOperation
  payload: Record<string, unknown>
  groups: { id: string; name: string }[]
  campaigns: { id: string; name: string }[]
  waInstances: WaInstanceOption[]
  whatsappGroups: DbWhatsappGroup[]
  canUseWhatsApp: boolean
  emailConfigs: { id: string; name: string }[]
  selectableTemplates: DbWhatsAppTemplate[]
  patchPayload: (p: Record<string, unknown>) => void
  onChangeData: (nodeId: string, newData: Partial<FlowNode['data']>) => void
  contextVars?: FlowVar[]
  flowId?: string
}

function ActionPayloadFields({
  nodeId,
  resource,
  operation,
  payload,
  groups,
  campaigns,
  waInstances,
  whatsappGroups,
  canUseWhatsApp,
  emailConfigs,
  selectableTemplates,
  patchPayload,
  onChangeData,
  contextVars = LEAD_VARS,
  flowId,
}: PayloadFieldsProps) {
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const waRef = useRef<HTMLTextAreaElement>(null)
  const emailBodyRef = useRef<HTMLTextAreaElement>(null)
  const emailSubjectRef = useRef<HTMLInputElement>(null)
  const httpUrlRef = useRef<HTMLInputElement>(null)

  // lead + change_status
  if (resource === 'lead' && operation === 'change_status') {
    return (
      <div className={fieldCls}>
        <label className={labelCls}>Novo status</label>
        <CustomSelect
          value={(payload.status as string) ?? ''}
          onValueChange={(val) => patchPayload({ status: val })}
          options={LEAD_STATUSES}
          placeholder="Selecione…"
          size="sm"
        />
      </div>
    )
  }

  // lead + add_tag / remove_tag
  if (resource === 'lead' && (operation === 'add_tag' || operation === 'remove_tag')) {
    return (
      <div className={fieldCls}>
        <label className={labelCls}>Tag</label>
        <input
          className={inputCls}
          type="text"
          placeholder="Nome da tag"
          value={(payload.tag as string) ?? ''}
          onChange={(e) => patchPayload({ tag: e.target.value })}
        />
      </div>
    )
  }

  // lead + add_note
  if (resource === 'lead' && operation === 'add_note') {
    return (
      <div className={fieldCls}>
        <label className={labelCls}>Nota</label>
        <textarea
          ref={noteRef}
          className={textareaCls}
          rows={3}
          placeholder="Texto da nota…"
          value={(payload.note as string) ?? ''}
          onChange={(e) => patchPayload({ note: e.target.value })}
        />
        <VarChips
          fieldRef={noteRef}
          onInsert={(val) => patchPayload({ note: val })}
          vars={contextVars}
        />
      </div>
    )
  }

  // lead + update_score
  if (resource === 'lead' && operation === 'update_score') {
    return (
      <>
        <div className={fieldCls}>
          <label className={labelCls}>Operação</label>
          <CustomSelect
            value={(payload.operation as string) ?? 'set'}
            onValueChange={(val) => patchPayload({ operation: val })}
            options={SCORE_OPERATIONS}
            size="sm"
          />
        </div>
        <div className={fieldCls}>
          <label className={labelCls}>Valor (0–100)</label>
          <input
            className={inputCls}
            type="number"
            min={0}
            max={100}
            value={(payload.value as number) ?? 0}
            onChange={(e) => patchPayload({ value: Number(e.target.value) })}
          />
        </div>
      </>
    )
  }

  // lead + update_field
  if (resource === 'lead' && operation === 'update_field') {
    return (
      <>
        <div className={fieldCls}>
          <label className={labelCls}>Campo</label>
          <CustomSelect
            value={(payload.field as string) ?? ''}
            onValueChange={(val) => patchPayload({ field: val })}
            options={LEAD_UPDATE_FIELDS}
            placeholder="Selecione…"
            size="sm"
          />
        </div>
        <div className={fieldCls}>
          <label className={labelCls}>Valor</label>
          <input
            className={inputCls}
            type="text"
            value={(payload.value as string) ?? ''}
            onChange={(e) => patchPayload({ value: e.target.value })}
          />
        </div>
      </>
    )
  }

  // lead + assign_to_group / remove_from_group
  if (
    resource === 'lead' &&
    (operation === 'assign_to_group' || operation === 'remove_from_group')
  ) {
    return (
      <div className={fieldCls}>
        <label className={labelCls}>Grupo</label>
        <CustomSelect
          value={(payload.group_id as string) ?? ''}
          onValueChange={(val) => patchPayload({ group_id: val })}
          options={groups.map(g => ({ value: g.id, label: g.name }))}
          placeholder="Selecione…"
          size="sm"
        />
      </div>
    )
  }

  // lead + favorite / unfavorite
  if (
    resource === 'lead' &&
    (operation === 'favorite' || operation === 'unfavorite')
  ) {
    const msg: Record<string, string> = {
      favorite: 'O lead será marcado como favorito.',
      unfavorite: 'O lead terá o favorito removido.',
    }
    return (
      <p className="text-sm text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 rounded-lg px-3 py-2">
        {msg[operation]}
      </p>
    )
  }

  // tag + create
  if (resource === 'tag' && operation === 'create') {
    return (
      <div className={fieldCls}>
        <label className={labelCls}>Nome da tag</label>
        <input
          className={inputCls}
          type="text"
          value={(payload.name as string) ?? ''}
          onChange={(e) => patchPayload({ name: e.target.value })}
        />
      </div>
    )
  }

  // tag + delete / add_to_lead / remove_from_lead
  if (
    resource === 'tag' &&
    (operation === 'delete' || operation === 'add_to_lead' || operation === 'remove_from_lead')
  ) {
    return (
      <div className={fieldCls}>
        <label className={labelCls}>Nome da tag</label>
        <input
          className={inputCls}
          type="text"
          placeholder="Nome da tag"
          value={(payload.tag as string) ?? ''}
          onChange={(e) => patchPayload({ tag: e.target.value })}
        />
      </div>
    )
  }

  // group + add_lead / remove_lead
  if (resource === 'group' && (operation === 'add_lead' || operation === 'remove_lead')) {
    return (
      <div className={fieldCls}>
        <label className={labelCls}>Grupo</label>
        <CustomSelect
          value={(payload.group_id as string) ?? ''}
          onValueChange={(val) => patchPayload({ group_id: val })}
          options={groups.map(g => ({ value: g.id, label: g.name }))}
          placeholder="Selecione…"
          size="sm"
        />
      </div>
    )
  }

  // group + create
  if (resource === 'group' && operation === 'create') {
    return (
      <>
        <div className={fieldCls}>
          <label className={labelCls}>Nome do grupo</label>
          <input
            className={inputCls}
            type="text"
            value={(payload.name as string) ?? ''}
            onChange={(e) => patchPayload({ name: e.target.value })}
          />
        </div>
        <div className={fieldCls}>
          <label className={labelCls}>Descrição (opcional)</label>
          <textarea
            className={textareaCls}
            rows={2}
            value={(payload.description as string) ?? ''}
            onChange={(e) => patchPayload({ description: e.target.value })}
          />
        </div>
      </>
    )
  }

  // campaign + start_for_lead / pause / resume
  if (
    resource === 'campaign' &&
    (operation === 'start_for_lead' || operation === 'pause' || operation === 'resume')
  ) {
    return (
      <div className={fieldCls}>
        <label className={labelCls}>Campanha</label>
        <CustomSelect
          value={(payload.campaign_id as string) ?? ''}
          onValueChange={(val) => patchPayload({ campaign_id: val })}
          options={campaigns.map(c => ({ value: c.id, label: c.name }))}
          placeholder="Selecione…"
          size="sm"
        />
      </div>
    )
  }

  // whatsapp + send_message
  if (resource === 'whatsapp' && operation === 'send_message') {
    const target = (payload.target as string) === 'group' ? 'group' : 'lead'
    const mediaType = (payload.media_type as string) || 'none'
    // Bloco 8c (Fase 3): mesmo padrão de template Meta já usado em
    // campanhas/sequência/automações (Blocos 6b-1/8a/8b) -- só aparece
    // quando a instância selecionada no payload é meta_official.
    const selectedInstance = waInstances.find(w => w.id === payload.instance_id) ?? null
    const isMetaInstance = selectedInstance?.provider === 'meta_official'
    const chosenTemplate = isMetaInstance
      ? (selectableTemplates.find(t => t.id === payload.whatsapp_template_id) ?? null)
      : null
    const chosenTemplateSlots = chosenTemplate
      ? deriveBindingSlots(parseTemplateComponents(chosenTemplate.components as unknown[]))
      : []
    const messageMode = payload.message_mode as MessageMode | null | undefined
    return (
      <>
        <div className={fieldCls}>
          <label className={labelCls}>Instância WhatsApp</label>
          <CustomSelect
            value={(payload.instance_id as string) ?? ''}
            onValueChange={(val) => patchPayload({ instance_id: val, group_jid: '', group_name: '' })}
            options={waInstances.map(w => ({
              value: w.id,
              label: (w.instance_name ?? w.id) + (w.status !== 'connected' ? ' (desconectado)' : ''),
            }))}
            placeholder="Selecione…"
            size="sm"
          />
        </div>

        {isMetaInstance && (
          <div className={fieldCls}>
            <label className={labelCls}>Template aprovado da Meta</label>
            <CustomSelect
              value={(payload.whatsapp_template_id as string) || '__none__'}
              onValueChange={(v) => {
                if (v === '__none__') {
                  patchPayload({ whatsapp_template_id: undefined, message_mode: null, template_bindings: null })
                  return
                }
                const tpl = selectableTemplates.find(t => t.id === v)
                if (!tpl) return
                const parsed = parseTemplateComponents(tpl.components as unknown[])
                patchPayload({ whatsapp_template_id: tpl.id, message_mode: 'template', template_bindings: defaultBindings(parsed) })
              }}
              options={[
                { value: '__none__', label: 'Sem template (texto livre)' },
                ...selectableTemplates.map(t => ({
                  value: t.id,
                  label: t.name,
                  sublabel: t.status === 'pending' ? 'Aguardando aprovação da Meta' : `${t.category} · ${t.language}`,
                })),
              ]}
              placeholder="Selecione…"
              size="sm"
            />
            {chosenTemplate && (
              <>
                <MetaModeSelector
                  mode={messageMode ?? 'template'}
                  onChange={(m) => patchPayload({ message_mode: m })}
                />
                {payload.template_bindings != null && (
                  <TemplateBindingsForm
                    slots={chosenTemplateSlots}
                    bindings={payload.template_bindings as TemplateBindings}
                    onUpdate={(partial) => patchPayload({
                      template_bindings: { ...(payload.template_bindings as TemplateBindings ?? {}), ...partial },
                    })}
                  />
                )}
              </>
            )}
          </div>
        )}

        {canUseWhatsApp && (
          <div className={fieldCls}>
            <label className={labelCls}>Destino</label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => patchPayload({ target: 'lead' })}
                className={`flex-1 text-xs font-medium rounded-lg px-3 py-2 border transition-colors ${
                  target === 'lead' ? 'border-slate-900 dark:border-slate-100 bg-slate-100 dark:bg-slate-700' : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400'
                }`}
              >
                Lead (telefone)
              </button>
              {/* Bloco 8c (Fase 3): grupos nunca existiram na API oficial da
                  Meta (já bloqueado no backend, flow-processor:
                  executeActionNode) -- esconder aqui evita configurar uma
                  combinação que só falharia silenciosamente no disparo.
                  Mesmo padrão já introduzido em Automations.tsx (Bloco 8b). */}
              {!isMetaInstance && (
                <button
                  type="button"
                  onClick={() => patchPayload({ target: 'group' })}
                  className={`flex-1 text-xs font-medium rounded-lg px-3 py-2 border transition-colors ${
                    target === 'group' ? 'border-slate-900 dark:border-slate-100 bg-slate-100 dark:bg-slate-700' : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400'
                  }`}
                >
                  Grupo de WhatsApp
                </button>
              )}
            </div>
          </div>
        )}

        {target === 'group' && canUseWhatsApp && (
          <div className={fieldCls}>
            <label className={labelCls}>Grupo</label>
            {!payload.instance_id ? (
              <p className="text-xs text-slate-400 dark:text-slate-500">Selecione uma instância primeiro.</p>
            ) : whatsappGroups.length === 0 ? (
              <p className="text-xs text-amber-600 dark:text-amber-400">Nenhum grupo sincronizado para esta instância.</p>
            ) : (
              <CustomSelect
                value={(payload.group_jid as string) ?? ''}
                onValueChange={(val) => {
                  const g = whatsappGroups.find(g => g.group_jid === val)
                  patchPayload({ group_jid: val, group_name: g?.name ?? '' })
                }}
                options={whatsappGroups.map(g => ({ value: g.group_jid, label: g.name }))}
                placeholder="Selecione…"
                size="sm"
              />
            )}
          </div>
        )}

        {/* Bloco 8c (Fase 3): mensagem livre e mídia só fazem sentido fora
            do modo 'template' puro -- no modo 'template' o corpo vem inteiro
            do template aprovado (dispatchMetaMessage não lê freeText/
            freeMediaUrl nesse modo), então mostrar os 2 campos seria UI morta
            (mesma lição do bug isTemplateMode-vs-enum do Bloco 6b-2/8a:
            esconder é mais seguro que só tornar opcional). messageMode fica
            undefined pra instância Evolution/sem template escolhido, e
            undefined !== 'template', então os 2 campos continuam aparecendo
            normalmente nesses casos. */}
        {messageMode !== 'template' && (
          <div className={fieldCls}>
            <label className={labelCls}>Mensagem</label>
            <textarea
              ref={waRef}
              className={textareaCls}
              rows={4}
              placeholder="Olá, {nome}! Como posso ajudar?"
              value={(payload.message as string) ?? ''}
              onChange={(e) => patchPayload({ message: e.target.value })}
            />
            <VarChips
              fieldRef={waRef}
              onInsert={(val) => patchPayload({ message: val })}
              vars={contextVars}
            />
          </div>
        )}

        {messageMode !== 'template' && (
          <div className={fieldCls}>
            <label className={labelCls}>Mídia (opcional)</label>
            <CustomSelect
              value={mediaType}
              onValueChange={(val) => patchPayload({ media_type: val === 'none' ? '' : val })}
              options={[
                { value: 'none', label: 'Nenhuma' },
                { value: 'image', label: 'Imagem' },
                { value: 'video', label: 'Vídeo' },
                { value: 'document', label: 'Documento' },
              ]}
              size="sm"
            />
            {mediaType !== 'none' && (
              <input
                className={inputCls}
                type="url"
                placeholder="https://.../arquivo.jpg"
                value={(payload.media_url as string) ?? ''}
                onChange={(e) => patchPayload({ media_url: e.target.value })}
              />
            )}
            {mediaType !== 'none' && (
              <p className="text-[10px] text-slate-400 dark:text-slate-500">
                Link público do arquivo (https, sem usuário e senha), com até 10 MB. Se o link não abrir ou devolver outra coisa que não o arquivo, a mensagem segue só com o texto.
              </p>
            )}
          </div>
        )}

        {target === 'group' && canUseWhatsApp && (
          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={payload.mention_all === true}
              onChange={(e) => patchPayload({ mention_all: e.target.checked })}
            />
            Marcar @all (mencionar todos os participantes do grupo)
          </label>
        )}
      </>
    )
  }

  // email + send_email
  if (resource === 'email' && operation === 'send_email') {
    return (
      <>
        <div className={fieldCls}>
          <label className={labelCls}>Configuração de email</label>
          <CustomSelect
            value={(payload.email_config_id as string) ?? ''}
            onValueChange={(val) => patchPayload({ email_config_id: val })}
            options={emailConfigs.map(c => ({ value: c.id, label: c.name }))}
            placeholder="Selecione…"
            size="sm"
          />
        </div>
        <div className={fieldCls}>
          <label className={labelCls}>Assunto</label>
          <input
            ref={emailSubjectRef}
            className={inputCls}
            type="text"
            placeholder="Assunto do email"
            value={(payload.subject as string) ?? ''}
            onChange={(e) => patchPayload({ subject: e.target.value })}
          />
          <VarChips
            fieldRef={emailSubjectRef}
            onInsert={(val) => patchPayload({ subject: val })}
            vars={contextVars}
          />
        </div>
        <div className={fieldCls}>
          <label className={labelCls}>Mensagem</label>
          <textarea
            ref={emailBodyRef}
            className={textareaCls}
            rows={4}
            placeholder="Corpo do email…"
            value={(payload.body as string) ?? ''}
            onChange={(e) => patchPayload({ body: e.target.value })}
          />
          <VarChips
            fieldRef={emailBodyRef}
            onInsert={(val) => patchPayload({ body: val })}
            vars={contextVars}
          />
        </div>
      </>
    )
  }

  // http + request
  if (resource === 'http' && operation === 'request') {
    const method = (payload.method as string) ?? 'POST'
    const authMode = (payload.auth_mode as string) ?? 'none'
    const bodyType = (payload.body_type as string) ?? 'json'
    const queryParams = Array.isArray(payload.query_params) ? (payload.query_params as KVPair[]) : []
    const headersKv = Array.isArray(payload.headers_kv) ? (payload.headers_kv as KVPair[]) : []
    const bodyForm = Array.isArray(payload.body_form) ? (payload.body_form as KVPair[]) : []
    const hasBody = ['POST', 'PUT', 'PATCH'].includes(method)

    return (
      <>
        {/* Método */}
        <div className={fieldCls}>
          <label className={labelCls}>Método</label>
          <CustomSelect
            value={method}
            onValueChange={(val) => patchPayload({ method: val })}
            options={HTTP_METHODS.map(m => ({ value: m, label: m }))}
            size="sm"
          />
        </div>

        {/* URL */}
        <div className={fieldCls}>
          <label className={labelCls}>URL</label>
          <input
            ref={httpUrlRef}
            className={inputCls}
            type="text"
            placeholder="https://api.exemplo.com/endpoint"
            value={(payload.url as string) ?? ''}
            onChange={(e) => patchPayload({ url: e.target.value })}
          />
          <VarChips
            fieldRef={httpUrlRef}
            onInsert={(val) => patchPayload({ url: val })}
            vars={contextVars}
          />
        </div>

        {/* Autenticação */}
        <div className={fieldCls}>
          <label className={labelCls}>Autenticação</label>
          <CustomSelect
            value={authMode}
            onValueChange={(val) => patchPayload({ auth_mode: val })}
            options={[
              { value: 'none', label: 'Nenhuma' },
              { value: 'bearer', label: 'Bearer Token' },
              { value: 'basic', label: 'Basic Auth (usuário/senha)' },
              { value: 'api_key_header', label: 'API Key — Header' },
              { value: 'api_key_query', label: 'API Key — Query String' },
              { value: 'header', label: 'Header personalizado' },
            ]}
            size="sm"
          />
        </div>

        {/* Fase 26.6 (ALTO): segredo salvo no Vault via HttpAuthCredentialField
            (auth_credential_id) — nunca mais em texto puro no JSON do fluxo. */}
        {authMode === 'bearer' && (
          <HttpAuthCredentialField
            credentialId={payload.auth_credential_id as string | undefined}
            secretLabel="Token"
            onSaved={(id) => patchPayload({ auth_credential_id: id, auth_token: undefined })}
          />
        )}

        {authMode === 'basic' && (
          <>
            <div className={fieldCls}>
              <label className={labelCls}>Usuário</label>
              <input
                className={inputCls}
                type="text"
                placeholder="username"
                value={(payload.auth_username as string) ?? ''}
                onChange={(e) => patchPayload({ auth_username: e.target.value })}
              />
            </div>
            <HttpAuthCredentialField
              credentialId={payload.auth_credential_id as string | undefined}
              secretLabel="Senha"
              onSaved={(id) => patchPayload({ auth_credential_id: id, auth_password: undefined })}
            />
          </>
        )}

        {(authMode === 'api_key_header' || authMode === 'api_key_query' || authMode === 'header') && (
          <>
            <div className={fieldCls}>
              <label className={labelCls}>
                {authMode === 'api_key_query' ? 'Nome do parâmetro' : 'Nome do header'}
              </label>
              <input
                className={inputCls}
                type="text"
                placeholder={authMode === 'api_key_query' ? 'api_key' : 'X-API-Key'}
                value={(payload.auth_key_name as string) ?? ''}
                onChange={(e) => patchPayload({ auth_key_name: e.target.value })}
              />
            </div>
            <HttpAuthCredentialField
              credentialId={payload.auth_credential_id as string | undefined}
              secretLabel="Valor"
              onSaved={(id) => patchPayload({ auth_credential_id: id, auth_key_value: undefined })}
            />
          </>
        )}

        {/* Query Parameters */}
        <div className={fieldCls}>
          <label className={labelCls}>Query Parameters</label>
          <KVEditor
            items={queryParams}
            onChange={(items) => patchPayload({ query_params: items })}
            keyPlaceholder="nome"
            valuePlaceholder="valor"
          />
        </div>

        {/* Headers */}
        <div className={fieldCls}>
          <label className={labelCls}>Headers</label>
          <KVEditor
            items={headersKv}
            onChange={(items) => patchPayload({ headers_kv: items })}
            keyPlaceholder="Content-Type"
            valuePlaceholder="application/json"
          />
        </div>

        {/* Body */}
        {hasBody && (
          <>
            <div className={fieldCls}>
              <label className={labelCls}>Tipo de Body</label>
              <CustomSelect
                value={bodyType}
                onValueChange={(val) => patchPayload({ body_type: val })}
                options={[
                  { value: 'none', label: 'Nenhum' },
                  { value: 'json', label: 'JSON' },
                  { value: 'form', label: 'Form Data' },
                  { value: 'raw', label: 'Texto / Raw' },
                ]}
                size="sm"
              />
            </div>

            {bodyType === 'json' && (
              <div className={fieldCls}>
                <label className={labelCls}>Body (JSON)</label>
                <textarea
                  className={textareaCls}
                  rows={4}
                  placeholder={'{\n  "key": "value"\n}'}
                  value={(payload.body_json as string) ?? ''}
                  onChange={(e) => patchPayload({ body_json: e.target.value })}
                />
              </div>
            )}

            {bodyType === 'form' && (
              <div className={fieldCls}>
                <label className={labelCls}>Form Data</label>
                <KVEditor
                  items={bodyForm}
                  onChange={(items) => patchPayload({ body_form: items })}
                  keyPlaceholder="campo"
                  valuePlaceholder="valor"
                />
              </div>
            )}

            {bodyType === 'raw' && (
              <>
                <div className={fieldCls}>
                  <label className={labelCls}>Content-Type</label>
                  <input
                    className={inputCls}
                    type="text"
                    placeholder="text/plain"
                    value={(payload.body_content_type as string) ?? 'text/plain'}
                    onChange={(e) => patchPayload({ body_content_type: e.target.value })}
                  />
                </div>
                <div className={fieldCls}>
                  <label className={labelCls}>Body (texto)</label>
                  <textarea
                    className={textareaCls}
                    rows={4}
                    placeholder="conteúdo raw…"
                    value={(payload.body_raw as string) ?? ''}
                    onChange={(e) => patchPayload({ body_raw: e.target.value })}
                  />
                </div>
              </>
            )}
          </>
        )}

        {/* Timeout */}
        <div className={fieldCls}>
          <label className={labelCls}>Timeout (segundos, 1–30)</label>
          <input
            className={inputCls}
            type="number"
            min={1}
            max={30}
            value={(payload.timeout_sec as number) ?? 10}
            onChange={(e) => patchPayload({ timeout_sec: Number(e.target.value) })}
          />
        </div>
      </>
    )
  }

  // ai_agent + chat
  if (resource === 'ai_agent' && operation === 'chat') {
    return (
      <AiAgentConfigPanel
        node={{ id: nodeId, data: { payload } }}
        onChangeData={onChangeData}
        vars={contextVars}
        flowId={flowId}
      />
    )
  }

  return null
}

// ============================================================
// IfPanel
// ============================================================

type IfPanelProps = {
  data: import('./types').IfNodeData
  patch: (partial: Partial<FlowNode['data']>) => void
}

const OPERATORS_WITHOUT_VALUE: IfOperator[] = ['is_empty', 'is_not_empty']

function IfPanel({ data, patch }: IfPanelProps) {
  const operator = data.operator as IfOperator | undefined
  const needsValue = operator ? !OPERATORS_WITHOUT_VALUE.includes(operator) : true
  const isIncomplete = !data.field || !data.operator

  return (
    <>
      {isIncomplete && (
        <p className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700/50 rounded-lg px-3 py-2">
          Configure campo e operador para que a condição funcione na execução.
        </p>
      )}
      <div className={fieldCls}>
        <label className={labelCls}>Campo</label>
        <CustomSelect
          value={data.field ?? ''}
          onValueChange={(val) => patch({ field: val })}
          options={LEAD_FIELDS}
          placeholder="Selecione…"
          size="sm"
        />
      </div>
      <div className={fieldCls}>
        <label className={labelCls}>Operador</label>
        <CustomSelect
          value={operator ?? ''}
          onValueChange={(val) => patch({ operator: val as IfOperator })}
          options={IF_OPERATORS}
          placeholder="Selecione…"
          size="sm"
        />
      </div>
      {needsValue && (
        <div className={fieldCls}>
          <label className={labelCls}>Valor</label>
          <input
            className={inputCls}
            type="text"
            value={String(data.value ?? '')}
            onChange={(e) => patch({ value: e.target.value })}
          />
        </div>
      )}
    </>
  )
}

// ============================================================
// SwitchPanel
// ============================================================

type SwitchPanelProps = {
  data: import('./types').SwitchNodeData
  patch: (partial: Partial<FlowNode['data']>) => void
}

function SwitchPanel({ data, patch }: SwitchPanelProps) {
  const cases = data.cases ?? []
  const isIncomplete = !data.field || cases.length === 0

  function updateCase(index: number, field: 'value' | 'label', val: string) {
    const next = cases.map((c, i) => (i === index ? { ...c, [field]: val } : c))
    patch({ cases: next })
  }

  function addCase() {
    if (cases.length >= MAX_SWITCH_CASES) return
    patch({ cases: [...cases, { id: crypto.randomUUID(), value: '', label: '' }] })
  }

  function removeCase(index: number) {
    if (cases.length <= 1) return
    patch({ cases: cases.filter((_, i) => i !== index) })
  }

  return (
    <>
      {isIncomplete && (
        <p className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700/50 rounded-lg px-3 py-2">
          Configure o campo e ao menos um case para que o Switch funcione na execução.
        </p>
      )}
      <div className={fieldCls}>
        <label className={labelCls}>Campo</label>
        <CustomSelect
          value={data.field ?? ''}
          onValueChange={(val) => patch({ field: val })}
          options={LEAD_FIELDS}
          placeholder="Selecione…"
          size="sm"
        />
      </div>

      <div className="flex flex-col gap-2">
        <p className={labelCls}>Cases</p>
        {cases.map((c, i) => (
          <div key={`case_${i}`} className="flex gap-1 items-center">
            <input
              className={`${inputCls} flex-1`}
              type="text"
              placeholder="Valor"
              value={c.value}
              onChange={(e) => updateCase(i, 'value', e.target.value)}
            />
            <input
              className={`${inputCls} flex-1`}
              type="text"
              placeholder="Label"
              value={c.label}
              onChange={(e) => updateCase(i, 'label', e.target.value)}
            />
            <button
              type="button"
              onClick={() => removeCase(i)}
              className="text-slate-400 dark:text-slate-500 hover:text-red-500 dark:hover:text-red-400 shrink-0 p-1"
              title="Remover case"
            >
              ✕
            </button>
          </div>
        ))}

        {cases.length < MAX_SWITCH_CASES ? (
          <button
            type="button"
            onClick={addCase}
            className="text-xs text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 border border-dashed border-slate-300 dark:border-slate-600 rounded-lg py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
          >
            + Adicionar case
          </button>
        ) : (
          <p className="text-xs text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/20 rounded-lg px-3 py-1.5">
            Máximo de {MAX_SWITCH_CASES} cases atingido.
          </p>
        )}

        <p className="text-xs text-slate-400 dark:text-slate-500 bg-slate-50 dark:bg-slate-800/60 rounded-lg px-3 py-2">
          Sempre há um branch <strong>default</strong> automático para os casos não cobertos.
        </p>
      </div>
    </>
  )
}

// ============================================================
// DelayPanel
// ============================================================

type DelayPanelProps = {
  data: import('./types').DelayNodeData
  patch: (partial: Partial<FlowNode['data']>) => void
}

function DelayPanel({ data, patch }: DelayPanelProps) {
  return (
    <>
      <div className={fieldCls}>
        <label className={labelCls}>Aguardar</label>
        <input
          className={inputCls}
          type="number"
          min={1}
          value={data.amount ?? 1}
          onChange={(e) => patch({ amount: Math.max(1, Number(e.target.value)) })}
        />
      </div>
      <div className={fieldCls}>
        <label className={labelCls}>Unidade</label>
        <CustomSelect
          value={data.unit ?? 'min'}
          onValueChange={(val) => patch({ unit: val as 'min' | 'hour' | 'day' })}
          options={[
            { value: 'min', label: 'Minutos' },
            { value: 'hour', label: 'Horas' },
            { value: 'day', label: 'Dias' },
          ]}
          size="sm"
        />
      </div>
    </>
  )
}
