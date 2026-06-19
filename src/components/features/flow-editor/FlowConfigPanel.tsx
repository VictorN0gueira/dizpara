import { useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useOrg } from '@/contexts/OrgContext'
import { supabase } from '@/lib/supabase'
import {
  type FlowNode,
  type ActionResource,
  type ActionOperation,
  type LeadOperation,
  type IfOperator,
  TRIGGER_NODES,
  ACTION_RESOURCES,
  LEAD_FIELDS,
  IF_OPERATORS,
  LEAD_STATUSES,
  HTTP_METHODS,
  FLOW_VARS,
} from './types'

// ============================================================
// Props
// ============================================================

type Props = {
  selectedNode: FlowNode | null
  onChangeData: (nodeId: string, newData: Partial<FlowNode['data']>) => void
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
  { value: 'qualify_ai', label: 'Qualificar com IA' },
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
}

const LEAD_UPDATE_FIELDS = [
  { value: 'name', label: 'Nome' },
  { value: 'email', label: 'Email' },
  { value: 'phone', label: 'Telefone' },
  { value: 'status', label: 'Status' },
]

const SCORE_OPERATIONS = [
  { value: 'set', label: 'Definir' },
  { value: 'increment', label: 'Incrementar' },
  { value: 'decrement', label: 'Decrementar' },
]

// ============================================================
// Helpers de estilo
// ============================================================

const inputCls = 'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300'
const selectCls = 'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-slate-300'
const textareaCls = 'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-slate-300'
const labelCls = 'block text-xs font-medium text-slate-600 mb-1'
const fieldCls = 'flex flex-col'

// ============================================================
// VarChips — botões que inserem variáveis em textareas
// ============================================================

type VarChipsProps = {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>
  onInsert: (newValue: string) => void
}

function VarChips({ textareaRef, onInsert }: VarChipsProps) {
  function insert(token: string) {
    const el = textareaRef.current
    if (!el) return
    const start = el.selectionStart ?? el.value.length
    const end = el.selectionEnd ?? el.value.length
    const next = el.value.slice(0, start) + token + el.value.slice(end)
    onInsert(next)
    // restaurar foco e cursor depois do token
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(start + token.length, start + token.length)
    })
  }

  return (
    <div className="flex flex-wrap gap-1 mt-1">
      {FLOW_VARS.map((v) => (
        <button
          key={v.token}
          type="button"
          onClick={() => insert(v.token)}
          className="px-2 py-0.5 text-xs rounded bg-slate-100 text-slate-600 hover:bg-slate-200 border border-slate-200"
          title={v.label}
        >
          {v.token}
        </button>
      ))}
    </div>
  )
}

// ============================================================
// Componente principal
// ============================================================

export function FlowConfigPanel({ selectedNode, onChangeData }: Props) {
  const { org } = useOrg()
  const orgId = org?.id

  // ---- queries ----

  const { data: groups = [] } = useQuery({
    queryKey: ['flow-groups', orgId],
    queryFn: async () => {
      const { data } = await supabase
        .from('groups')
        .select('id, name')
        .eq('org_id', orgId!)
        .order('name')
      return data ?? []
    },
    enabled: !!orgId,
    staleTime: 60_000,
  })

  const { data: campaigns = [] } = useQuery({
    queryKey: ['flow-campaigns', orgId],
    queryFn: async () => {
      const { data } = await supabase
        .from('campaigns')
        .select('id, name')
        .eq('org_id', orgId!)
        .order('name')
      return data ?? []
    },
    enabled: !!orgId,
    staleTime: 60_000,
  })

  const { data: waInstances = [] } = useQuery({
    queryKey: ['flow-wa-instances', orgId],
    queryFn: async () => {
      const { data } = await supabase
        .from('whatsapp_instances')
        .select('id, name, status')
        .eq('org_id', orgId!)
        .order('name')
      return data ?? []
    },
    enabled: !!orgId,
    staleTime: 60_000,
  })

  const { data: emailConfigs = [] } = useQuery({
    queryKey: ['flow-email-configs', orgId],
    queryFn: async () => {
      const { data } = await supabase
        .from('email_configs')
        .select('id, name')
        .eq('org_id', orgId!)
        .order('name')
      return data ?? []
    },
    enabled: !!orgId,
    staleTime: 60_000,
  })

  // ---- estado vazio ----

  if (!selectedNode) {
    return (
      <aside className="w-72 bg-white border-l border-slate-200 flex items-center justify-center p-4">
        <p className="text-sm text-slate-400 text-center">
          Selecione um node para configurar
        </p>
      </aside>
    )
  }

  const { id, type, data } = selectedNode

  function patch(partial: Partial<FlowNode['data']>) {
    onChangeData(id, partial)
  }

  // ---- header ----

  const meta =
    TRIGGER_NODES.find((n) => n.type === type) ??
    (type === 'action' ? { label: 'Ação', color: 'text-blue-700' } : null) ??
    [...[{ type: 'logic_if', label: 'IF / Condição', color: 'text-violet-700' },
          { type: 'logic_switch', label: 'Switch', color: 'text-violet-700' },
          { type: 'logic_delay', label: 'Aguardar', color: 'text-slate-600' }]].find((n) => n.type === type)

  const nodeLabel = meta?.label ?? type ?? 'Node'
  const nodeColor = (meta as { color?: string })?.color ?? 'text-slate-700'

  return (
    <aside className="w-72 bg-white border-l border-slate-200 flex flex-col overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-200">
        <p className="text-xs font-medium text-slate-400 uppercase tracking-wide mb-0.5">
          Configurar node
        </p>
        <p className={`text-sm font-semibold ${nodeColor}`}>{nodeLabel}</p>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-4">
        {/* ---- TRIGGER nodes ---- */}
        {typeof type === 'string' && type.startsWith('trigger_') && (
          <TriggerPanel
            nodeId={id}
            type={type}
            data={data as import('./types').TriggerNodeData}
            groups={groups as { id: string; name: string }[]}
            campaigns={campaigns as { id: string; name: string }[]}
            patch={patch}
          />
        )}

        {/* ---- ACTION node ---- */}
        {type === 'action' && (
          <ActionPanel
            nodeId={id}
            data={data as import('./types').ActionNodeData}
            groups={groups as { id: string; name: string }[]}
            campaigns={campaigns as { id: string; name: string }[]}
            waInstances={waInstances as { id: string; name: string; status: string }[]}
            emailConfigs={emailConfigs as { id: string; name: string }[]}
            patch={patch}
          />
        )}

        {/* ---- LOGIC IF ---- */}
        {type === 'logic_if' && (
          <IfPanel
            data={data as import('./types').IfNodeData}
            patch={patch}
          />
        )}

        {/* ---- LOGIC SWITCH ---- */}
        {type === 'logic_switch' && (
          <SwitchPanel
            data={data as import('./types').SwitchNodeData}
            patch={patch}
          />
        )}

        {/* ---- LOGIC DELAY ---- */}
        {type === 'logic_delay' && (
          <DelayPanel
            data={data as import('./types').DelayNodeData}
            patch={patch}
          />
        )}
      </div>
    </aside>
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
  patch: (partial: Partial<FlowNode['data']>) => void
}

function TriggerPanel({ type, data, groups, campaigns, patch }: TriggerPanelProps) {
  if (type === 'trigger_lead_status_changed') {
    return (
      <>
        <div className={fieldCls}>
          <label className={labelCls}>De status</label>
          <select
            className={selectCls}
            value={data.from_status ?? ''}
            onChange={(e) => patch({ from_status: e.target.value || undefined })}
          >
            <option value="">Qualquer status</option>
            {LEAD_STATUSES.map((s) => (
              <option key={s.value} value={s.value}>{s.label}</option>
            ))}
          </select>
        </div>
        <div className={fieldCls}>
          <label className={labelCls}>Para status</label>
          <select
            className={selectCls}
            value={data.to_status ?? ''}
            onChange={(e) => patch({ to_status: e.target.value || undefined })}
          >
            <option value="">Qualquer status</option>
            {LEAD_STATUSES.map((s) => (
              <option key={s.value} value={s.value}>{s.label}</option>
            ))}
          </select>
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
        <label className={labelCls}>ID do formulário (opcional)</label>
        <input
          className={inputCls}
          type="text"
          placeholder="Ex: form_abc123"
          value={data.form_id ?? ''}
          onChange={(e) => patch({ form_id: e.target.value })}
        />
      </div>
    )
  }

  if (type === 'trigger_lead_in_group') {
    return (
      <div className={fieldCls}>
        <label className={labelCls}>Grupo</label>
        <select
          className={selectCls}
          value={data.group_id ?? ''}
          onChange={(e) => patch({ group_id: e.target.value || undefined })}
        >
          <option value="">Qualquer grupo</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>{g.name}</option>
          ))}
        </select>
      </div>
    )
  }

  if (type === 'trigger_campaign_sent' || type === 'trigger_campaign_replied') {
    return (
      <div className={fieldCls}>
        <label className={labelCls}>Campanha</label>
        <select
          className={selectCls}
          value={data.campaign_id ?? ''}
          onChange={(e) => patch({ campaign_id: e.target.value || undefined })}
        >
          <option value="">Qualquer campanha</option>
          {campaigns.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
      </div>
    )
  }

  if (type === 'trigger_scheduled') {
    return (
      <>
        <div className={fieldCls}>
          <label className={labelCls}>Data e hora</label>
          <input
            className={inputCls}
            type="datetime-local"
            value={data.run_at ?? ''}
            onChange={(e) => patch({ run_at: e.target.value })}
          />
        </div>
        <div className={fieldCls}>
          <label className={labelCls}>Repetição</label>
          <select
            className={selectCls}
            value={data.repeat ?? 'once'}
            onChange={(e) => patch({ repeat: e.target.value as 'once' | 'daily' | 'weekly' })}
          >
            <option value="once">Uma vez</option>
            <option value="daily">Diariamente</option>
            <option value="weekly">Semanalmente</option>
          </select>
        </div>
      </>
    )
  }

  if (type === 'trigger_manual') {
    return (
      <p className="text-sm text-slate-500 bg-slate-50 rounded-lg px-3 py-2">
        Este fluxo será executado manualmente pelo admin.
      </p>
    )
  }

  return (
    <p className="text-sm text-slate-500 bg-slate-50 rounded-lg px-3 py-2">
      Sem configuração necessária para este gatilho.
    </p>
  )
}

// ============================================================
// ActionPanel
// ============================================================

type ActionPanelProps = {
  nodeId: string
  data: import('./types').ActionNodeData
  groups: { id: string; name: string }[]
  campaigns: { id: string; name: string }[]
  waInstances: { id: string; name: string; status: string }[]
  emailConfigs: { id: string; name: string }[]
  patch: (partial: Partial<FlowNode['data']>) => void
}

function ActionPanel({ data, groups, campaigns, waInstances, emailConfigs, patch }: ActionPanelProps) {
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
    patch({ operation: op, payload: {} })
  }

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
              className={`flex flex-col items-center gap-0.5 py-2 px-1 rounded-lg border text-xs font-medium transition-colors ${
                resource === r.resource
                  ? 'border-slate-400 bg-slate-100 text-slate-800'
                  : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
              }`}
            >
              <span className="text-base">{resourceEmoji(r.resource)}</span>
              <span>{r.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Operation selector */}
      {resource && (
        <div className={fieldCls}>
          <label className={labelCls}>Operação</label>
          <select
            className={selectCls}
            value={operation ?? ''}
            onChange={(e) => setOperation(e.target.value as ActionOperation)}
          >
            <option value="">Selecione…</option>
            {operations.map((op) => (
              <option key={op.value} value={op.value}>{op.label}</option>
            ))}
          </select>
        </div>
      )}

      {/* Payload fields */}
      {resource && operation && (
        <ActionPayloadFields
          resource={resource}
          operation={operation}
          payload={payload}
          groups={groups}
          campaigns={campaigns}
          waInstances={waInstances}
          emailConfigs={emailConfigs}
          patchPayload={patchPayload}
        />
      )}
    </>
  )
}

function resourceEmoji(r: ActionResource) {
  const map: Record<ActionResource, string> = {
    lead: '👤',
    tag: '🏷',
    group: '👥',
    campaign: '📣',
    whatsapp: '💬',
    email: '✉️',
    http: '🌐',
  }
  return map[r] ?? '⚡'
}

// ============================================================
// ActionPayloadFields
// ============================================================

type PayloadFieldsProps = {
  resource: ActionResource
  operation: ActionOperation
  payload: Record<string, unknown>
  groups: { id: string; name: string }[]
  campaigns: { id: string; name: string }[]
  waInstances: { id: string; name: string; status: string }[]
  emailConfigs: { id: string; name: string }[]
  patchPayload: (p: Record<string, unknown>) => void
}

function ActionPayloadFields({
  resource,
  operation,
  payload,
  groups,
  campaigns,
  waInstances,
  emailConfigs,
  patchPayload,
}: PayloadFieldsProps) {
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const waRef = useRef<HTMLTextAreaElement>(null)
  const emailBodyRef = useRef<HTMLTextAreaElement>(null)

  // lead + change_status
  if (resource === 'lead' && operation === 'change_status') {
    return (
      <div className={fieldCls}>
        <label className={labelCls}>Novo status</label>
        <select
          className={selectCls}
          value={(payload.status as string) ?? ''}
          onChange={(e) => patchPayload({ status: e.target.value })}
        >
          <option value="">Selecione…</option>
          {LEAD_STATUSES.map((s) => (
            <option key={s.value} value={s.value}>{s.label}</option>
          ))}
        </select>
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
        <p className="text-xs text-slate-400 mt-1">Variáveis disponíveis:</p>
        <VarChips
          textareaRef={noteRef}
          onInsert={(val) => patchPayload({ note: val })}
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
          <select
            className={selectCls}
            value={(payload.scoreOp as string) ?? 'set'}
            onChange={(e) => patchPayload({ scoreOp: e.target.value })}
          >
            {SCORE_OPERATIONS.map((s) => (
              <option key={s.value} value={s.value}>{s.label}</option>
            ))}
          </select>
        </div>
        <div className={fieldCls}>
          <label className={labelCls}>Valor (0–100)</label>
          <input
            className={inputCls}
            type="number"
            min={0}
            max={100}
            value={(payload.score as number) ?? 0}
            onChange={(e) => patchPayload({ score: Number(e.target.value) })}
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
          <select
            className={selectCls}
            value={(payload.field as string) ?? ''}
            onChange={(e) => patchPayload({ field: e.target.value })}
          >
            <option value="">Selecione…</option>
            {LEAD_UPDATE_FIELDS.map((f) => (
              <option key={f.value} value={f.value}>{f.label}</option>
            ))}
          </select>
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
        <select
          className={selectCls}
          value={(payload.group_id as string) ?? ''}
          onChange={(e) => patchPayload({ group_id: e.target.value })}
        >
          <option value="">Selecione…</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>{g.name}</option>
          ))}
        </select>
      </div>
    )
  }

  // lead + favorite / unfavorite / qualify_ai
  if (
    resource === 'lead' &&
    (operation === 'favorite' || operation === 'unfavorite' || operation === 'qualify_ai')
  ) {
    const msg: Record<string, string> = {
      favorite: 'O lead será marcado como favorito.',
      unfavorite: 'O lead terá o favorito removido.',
      qualify_ai: 'O lead será qualificado automaticamente pela IA.',
    }
    return (
      <p className="text-sm text-slate-500 bg-slate-50 rounded-lg px-3 py-2">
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
        <select
          className={selectCls}
          value={(payload.group_id as string) ?? ''}
          onChange={(e) => patchPayload({ group_id: e.target.value })}
        >
          <option value="">Selecione…</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>{g.name}</option>
          ))}
        </select>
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
        <select
          className={selectCls}
          value={(payload.campaign_id as string) ?? ''}
          onChange={(e) => patchPayload({ campaign_id: e.target.value })}
        >
          <option value="">Selecione…</option>
          {campaigns.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
      </div>
    )
  }

  // whatsapp + send_message
  if (resource === 'whatsapp' && operation === 'send_message') {
    return (
      <>
        <div className={fieldCls}>
          <label className={labelCls}>Instância WhatsApp</label>
          <select
            className={selectCls}
            value={(payload.instance_id as string) ?? ''}
            onChange={(e) => patchPayload({ instance_id: e.target.value })}
          >
            <option value="">Selecione…</option>
            {waInstances.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name} {w.status !== 'connected' ? '(desconectado)' : ''}
              </option>
            ))}
          </select>
        </div>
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
          <p className="text-xs text-slate-400 mt-1">Variáveis disponíveis:</p>
          <VarChips
            textareaRef={waRef}
            onInsert={(val) => patchPayload({ message: val })}
          />
        </div>
      </>
    )
  }

  // email + send_email
  if (resource === 'email' && operation === 'send_email') {
    return (
      <>
        <div className={fieldCls}>
          <label className={labelCls}>Configuração de email</label>
          <select
            className={selectCls}
            value={(payload.email_config_id as string) ?? ''}
            onChange={(e) => patchPayload({ email_config_id: e.target.value })}
          >
            <option value="">Selecione…</option>
            {emailConfigs.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </div>
        <div className={fieldCls}>
          <label className={labelCls}>Assunto</label>
          <input
            className={inputCls}
            type="text"
            placeholder="Assunto do email"
            value={(payload.subject as string) ?? ''}
            onChange={(e) => patchPayload({ subject: e.target.value })}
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
          <p className="text-xs text-slate-400 mt-1">Variáveis disponíveis:</p>
          <VarChips
            textareaRef={emailBodyRef}
            onInsert={(val) => patchPayload({ body: val })}
          />
        </div>
      </>
    )
  }

  // http + request
  if (resource === 'http' && operation === 'request') {
    const method = (payload.method as string) ?? 'POST'
    return (
      <>
        <div className={fieldCls}>
          <label className={labelCls}>Método</label>
          <select
            className={selectCls}
            value={method}
            onChange={(e) => patchPayload({ method: e.target.value })}
          >
            {HTTP_METHODS.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </div>
        <div className={fieldCls}>
          <label className={labelCls}>URL</label>
          <input
            className={inputCls}
            type="text"
            placeholder="https://api.exemplo.com/webhook"
            value={(payload.url as string) ?? ''}
            onChange={(e) => patchPayload({ url: e.target.value })}
          />
        </div>
        <div className={fieldCls}>
          <label className={labelCls}>Headers (JSON)</label>
          <textarea
            className={textareaCls}
            rows={3}
            placeholder={'{"Content-Type":"application/json"}'}
            value={(payload.headers as string) ?? ''}
            onChange={(e) => patchPayload({ headers: e.target.value })}
          />
        </div>
        {method !== 'GET' && (
          <div className={fieldCls}>
            <label className={labelCls}>Body (JSON)</label>
            <textarea
              className={textareaCls}
              rows={3}
              placeholder={'{"key":"value"}'}
              value={(payload.body as string) ?? ''}
              onChange={(e) => patchPayload({ body: e.target.value })}
            />
          </div>
        )}
        <div className={fieldCls}>
          <label className={labelCls}>Timeout (segundos, 1–30)</label>
          <input
            className={inputCls}
            type="number"
            min={1}
            max={30}
            value={(payload.timeout as number) ?? 10}
            onChange={(e) => patchPayload({ timeout: Number(e.target.value) })}
          />
        </div>
      </>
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

  return (
    <>
      <div className={fieldCls}>
        <label className={labelCls}>Campo</label>
        <select
          className={selectCls}
          value={data.field ?? ''}
          onChange={(e) => patch({ field: e.target.value })}
        >
          <option value="">Selecione…</option>
          {LEAD_FIELDS.map((f) => (
            <option key={f.value} value={f.value}>{f.label}</option>
          ))}
        </select>
      </div>
      <div className={fieldCls}>
        <label className={labelCls}>Operador</label>
        <select
          className={selectCls}
          value={operator ?? ''}
          onChange={(e) => patch({ operator: e.target.value as IfOperator })}
        >
          <option value="">Selecione…</option>
          {IF_OPERATORS.map((op) => (
            <option key={op.value} value={op.value}>{op.label}</option>
          ))}
        </select>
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

const MAX_SWITCH_CASES = 5

function SwitchPanel({ data, patch }: SwitchPanelProps) {
  const cases = data.cases ?? []

  function updateCase(index: number, field: 'value' | 'label', val: string) {
    const next = cases.map((c, i) => (i === index ? { ...c, [field]: val } : c))
    patch({ cases: next })
  }

  function addCase() {
    if (cases.length >= MAX_SWITCH_CASES) return
    patch({ cases: [...cases, { value: '', label: '' }] })
  }

  function removeCase(index: number) {
    patch({ cases: cases.filter((_, i) => i !== index) })
  }

  return (
    <>
      <div className={fieldCls}>
        <label className={labelCls}>Campo</label>
        <select
          className={selectCls}
          value={data.field ?? ''}
          onChange={(e) => patch({ field: e.target.value })}
        >
          <option value="">Selecione…</option>
          {LEAD_FIELDS.map((f) => (
            <option key={f.value} value={f.value}>{f.label}</option>
          ))}
        </select>
      </div>

      <div className="flex flex-col gap-2">
        <p className={labelCls}>Cases</p>
        {cases.map((c, i) => (
          <div key={i} className="flex gap-1 items-center">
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
              className="text-slate-400 hover:text-red-500 shrink-0 p-1"
              title="Remover case"
            >
              ✕
            </button>
          </div>
        ))}

        {cases.length < MAX_SWITCH_CASES && (
          <button
            type="button"
            onClick={addCase}
            className="text-xs text-slate-500 hover:text-slate-700 border border-dashed border-slate-300 rounded-lg py-1.5 hover:bg-slate-50 transition-colors"
          >
            + Adicionar case
          </button>
        )}

        <p className="text-xs text-slate-400 bg-slate-50 rounded-lg px-3 py-2">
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
        <select
          className={selectCls}
          value={data.unit ?? 'min'}
          onChange={(e) => patch({ unit: e.target.value as 'min' | 'hour' | 'day' })}
        >
          <option value="min">Minutos</option>
          <option value="hour">Horas</option>
          <option value="day">Dias</option>
        </select>
      </div>
    </>
  )
}
