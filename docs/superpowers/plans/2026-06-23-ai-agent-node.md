# AI Agent Node — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an AI Agent node (`resource: 'ai_agent'`) to the flow editor that lets the user configure any AI provider (Anthropic, OpenAI, Gemini, Groq, OpenRouter, DeepSeek, Grok) with their own API key, execute prompts per lead, maintain conversation history per lead+node, and expose `{ai_response}` as a flow variable for downstream nodes.

**Architecture:** The AI Agent is a new resource type inside the existing `action` node framework — it re-uses the ReactFlow `action` node type and `executeActionNode` in the flow-processor, adding a new `else if (resource === 'ai_agent')` branch. History is stored in a new `ai_agent_messages` table keyed by `(org_id, flow_id, node_id, lead_id)`, guaranteeing complete isolation between different agent nodes in the same flow. API keys are stored in Supabase Vault via a new `ai_agent_credentials` table. Each node execution is completely stateless and independent — no shared state between calls.

**Tech Stack:** Deno + Supabase Edge Functions (flow-processor), React + TypeScript + TanStack Query + @xyflow/react (frontend), Supabase Vault (secret storage), direct fetch to AI provider APIs (no SDK).

---

## File Map

| File | Action | Responsibility |
|------|--------|----------------|
| `supabase/migrations/232_ai_agent.sql` | Create | Tables ai_agent_credentials + ai_agent_messages, RLS, indexes |
| `src/components/features/flow-editor/ai-providers.ts` | Create | AI_PROVIDERS constant with all models |
| `src/components/features/flow-editor/AiAgentConfigPanel.tsx` | Create | Full config form for AI Agent node |
| `src/components/features/flow-editor/nodes/AiAgentNode.tsx` | Create | Purple visual node component |
| `src/components/features/flow-editor/types.ts` | Modify | Add AiAgentNodeData type, 'ai_agent' to ACTION_RESOURCES |
| `src/components/features/flow-editor/FlowEditor.tsx` | Modify | Register action_ai_agent nodeType |
| `src/components/features/flow-editor/FlowNodePalette.tsx` | Modify | Add "Agente de IA" section to palette |
| `src/components/features/flow-editor/FlowConfigPanel.tsx` | Modify | Show AiAgentConfigPanel when resource === 'ai_agent' |
| `src/types/database.ts` | Modify | Add DbAiAgentCredential, DbAiAgentMessage interfaces |
| `supabase/functions/flow-processor/ai-agent-handler.ts` | Create | All provider API logic (callAiProvider, loadHistory, saveHistory) |
| `supabase/functions/flow-processor/index.ts` | Modify | Add 'ai_agent' case in executeActionNode |

---

## Task 1: Database Migration

**Files:**
- Create: `supabase/migrations/232_ai_agent.sql`

- [ ] **Step 1: Create the migration file**

```sql
-- 232_ai_agent.sql

-- Credentials: stores API key metadata per org
-- The actual key is in Supabase Vault (vault.secrets)
CREATE TABLE public.ai_agent_credentials (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  created_by  uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  provider    text NOT NULL CHECK (provider IN (
                'anthropic','openai','gemini','groq','openrouter','deepseek','grok'
              )),
  name        text NOT NULL,
  vault_key   text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ai_agent_credentials ENABLE ROW LEVEL SECURITY;
CREATE POLICY "ai_creds_isolation" ON public.ai_agent_credentials
  FOR ALL USING (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());

CREATE INDEX idx_ai_creds_org ON public.ai_agent_credentials(org_id);

-- Messages: per-lead per-node conversation history
CREATE TABLE public.ai_agent_messages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL,
  flow_id     uuid NOT NULL REFERENCES public.flow_automations(id) ON DELETE CASCADE,
  node_id     text NOT NULL,
  lead_id     uuid REFERENCES public.leads(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('user','assistant')),
  content     text NOT NULL,
  tokens_used integer,
  created_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ai_agent_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY "ai_messages_isolation" ON public.ai_agent_messages
  FOR ALL USING (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());

-- Critical: this index powers both loadHistory() and cleanup
CREATE INDEX idx_ai_messages_lookup
  ON public.ai_agent_messages(org_id, flow_id, node_id, lead_id, created_at DESC);

-- RPC to get AI API key from Vault (same pattern as get_evolution_key)
CREATE OR REPLACE FUNCTION public.get_ai_agent_key(
  p_credential_id uuid,
  p_org_id        uuid
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
AS $$
DECLARE
  v_vault_key text;
  v_secret    text;
BEGIN
  SELECT vault_key INTO v_vault_key
  FROM public.ai_agent_credentials
  WHERE id = p_credential_id AND org_id = p_org_id;

  IF v_vault_key IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT decrypted_secret INTO v_secret
  FROM vault.decrypted_secrets
  WHERE name = v_vault_key;

  RETURN v_secret;
END;
$$;
```

- [ ] **Step 2: Apply migration**

Run: `supabase db push` (or paste into Supabase SQL Editor if preferred)

Expected: Migration applied with no errors. Tables `ai_agent_credentials` and `ai_agent_messages` appear in the schema.

- [ ] **Step 3: Verify tables exist**

Run in SQL Editor:
```sql
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('ai_agent_credentials', 'ai_agent_messages');
```
Expected: 2 rows returned.

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/232_ai_agent.sql
git commit -m "feat(db): tabelas ai_agent_credentials e ai_agent_messages com RLS"
```

---

## Task 2: TypeScript Types + DB Interface

**Files:**
- Modify: `src/types/database.ts` (add after existing interfaces)
- Modify: `src/components/features/flow-editor/types.ts` (add AiAgentNodeData)

- [ ] **Step 1: Add DB interfaces to `src/types/database.ts`**

Add after the last interface in the file:

```typescript
export interface DbAiAgentCredential {
  id: string
  org_id: string
  created_by: string | null
  provider: 'anthropic' | 'openai' | 'gemini' | 'groq' | 'openrouter' | 'deepseek' | 'grok'
  name: string
  vault_key: string
  created_at: string
}

export interface DbAiAgentMessage {
  id: string
  org_id: string
  flow_id: string
  node_id: string
  lead_id: string | null
  role: 'user' | 'assistant'
  content: string
  tokens_used: number | null
  created_at: string
}
```

Also add to `Database.Tables` (inside the existing `Tables` object):

```typescript
ai_agent_credentials: TableDef<
  DbAiAgentCredential,
  Omit<DbAiAgentCredential, 'id' | 'created_at'>,
  Partial<Pick<DbAiAgentCredential, 'name' | 'provider'>>
>
ai_agent_messages: TableDef<
  DbAiAgentMessage,
  Omit<DbAiAgentMessage, 'id' | 'created_at'>,
  Partial<Omit<DbAiAgentMessage, 'id' | 'org_id' | 'flow_id' | 'node_id'>>
>
```

- [ ] **Step 2: Add `AiAgentNodeData` and `ai_agent` resource to `src/components/features/flow-editor/types.ts`**

Add to the `ActionResource` union:
```typescript
export type ActionResource =
  | 'lead'
  | 'tag'
  | 'group'
  | 'campaign'
  | 'whatsapp'
  | 'email'
  | 'http'
  | 'ai_agent'   // ← add this
```

Add to `ActionOperation` union:
```typescript
export type AiAgentOperation = 'chat'

export type ActionOperation =
  | LeadOperation
  | TagOperation
  | GroupOperation
  | CampaignOperation
  | WhatsappOperation
  | EmailOperation
  | HttpOperation
  | AiAgentOperation   // ← add this
```

Add new interface:
```typescript
export interface AiAgentNodeData {
  label: string
  resource: 'ai_agent'
  operation: 'chat'
  payload: {
    credential_id?: string
    provider?: string
    model_id?: string
    system_prompt?: string
    user_message?: string
    max_history_turns?: number
    max_tokens?: number
    temperature?: number
    timeout_sec?: number
  }
}
```

Add to `ACTION_RESOURCES` array (at the end):
```typescript
{
  resource: 'ai_agent' as ActionResource,
  label: 'Agente de IA',
  icon: 'Robot',
  color: 'text-violet-700',
  bgColor: 'bg-violet-50',
  borderColor: 'border-violet-300',
},
```

Add to `FLOW_VARS` array:
```typescript
{ token: '{ai_response}', label: 'Resposta do Agente de IA' },
{ token: '{ai_model}', label: 'Modelo IA usado' },
```

- [ ] **Step 3: Verify TypeScript builds**

Run: `pnpm build 2>&1 | head -30`
Expected: No new type errors.

- [ ] **Step 4: Commit**

```bash
git add src/types/database.ts src/components/features/flow-editor/types.ts
git commit -m "feat(types): AiAgentNodeData e ai_agent resource no flow editor"
```

---

## Task 3: AI Providers Constant

**Files:**
- Create: `src/components/features/flow-editor/ai-providers.ts`

- [ ] **Step 1: Create the file**

```typescript
// src/components/features/flow-editor/ai-providers.ts

export type ProviderFormat = 'openai' | 'anthropic' | 'gemini'

export interface AiModel {
  id: string
  label: string
}

export interface AiProvider {
  key: string
  label: string
  baseUrl: string
  format: ProviderFormat
  models: AiModel[]
}

export const AI_PROVIDERS: AiProvider[] = [
  {
    key: 'anthropic',
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
    format: 'anthropic',
    models: [
      { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku (rápido, econômico)' },
      { id: 'claude-sonnet-4-6',          label: 'Claude Sonnet (recomendado) ★' },
      { id: 'claude-opus-4-8',            label: 'Claude Opus (poderoso)' },
    ],
  },
  {
    key: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com',
    format: 'openai',
    models: [
      { id: 'gpt-4.1-mini', label: 'GPT-4.1 Mini (rápido, econômico)' },
      { id: 'gpt-4o',       label: 'GPT-4o (recomendado) ★' },
      { id: 'gpt-4.1',      label: 'GPT-4.1 (poderoso)' },
    ],
  },
  {
    key: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    format: 'gemini',
    models: [
      { id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash (rápido)' },
      { id: 'gemini-2.5-pro',   label: 'Gemini 2.5 Pro (poderoso) ★' },
    ],
  },
  {
    key: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai',
    format: 'openai',
    models: [
      { id: 'llama-3.1-8b-instant',    label: 'Llama 3.1 8B (ultra rápido)' },
      { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B (recomendado) ★' },
      { id: 'mixtral-8x7b-32768',      label: 'Mixtral 8x7B (contexto longo)' },
    ],
  },
  {
    key: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api',
    format: 'openai',
    models: [
      { id: 'anthropic/claude-sonnet-4-6',       label: 'Claude Sonnet via OR ★' },
      { id: 'google/gemini-2.5-pro',              label: 'Gemini 2.5 Pro via OR' },
      { id: 'meta-llama/llama-3.3-70b-instruct',  label: 'Llama 3.3 70B via OR' },
    ],
  },
  {
    key: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    format: 'openai',
    models: [
      { id: 'deepseek-chat',     label: 'DeepSeek V3 (balanceado) ★' },
      { id: 'deepseek-reasoner', label: 'DeepSeek R1 (raciocínio)' },
    ],
  },
  {
    key: 'grok',
    label: 'Grok (xAI)',
    baseUrl: 'https://api.x.ai',
    format: 'openai',
    models: [
      { id: 'grok-3-mini', label: 'Grok 3 Mini (rápido)' },
      { id: 'grok-3',      label: 'Grok 3 (poderoso) ★' },
    ],
  },
]

export function getProvider(key: string): AiProvider | undefined {
  return AI_PROVIDERS.find(p => p.key === key)
}
```

- [ ] **Step 2: Commit**

```bash
git add src/components/features/flow-editor/ai-providers.ts
git commit -m "feat(flow): constante AI_PROVIDERS com todos os modelos curados"
```

---

## Task 4: AiAgentNode Visual Component

**Files:**
- Create: `src/components/features/flow-editor/nodes/AiAgentNode.tsx`
- Modify: `src/components/features/flow-editor/FlowEditor.tsx` (register nodeType)

- [ ] **Step 1: Add Robot icon import check**

Run: `grep -r "Robot" src/components/features/flow-editor/ | head -5`

If Robot is not imported anywhere, it's available from `@phosphor-icons/react` — no install needed.

- [ ] **Step 2: Create `AiAgentNode.tsx`**

```tsx
// src/components/features/flow-editor/nodes/AiAgentNode.tsx
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Robot } from '@phosphor-icons/react'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'
import { getProvider } from '../ai-providers'

type AiAgentData = {
  label?: string
  payload?: {
    provider?: string
    model_id?: string
    system_prompt?: string
  }
}

export function AiAgentNode({ id, data }: NodeProps) {
  const d = data as AiAgentData
  const { nodeStatuses } = useFlowRun()
  const status = nodeStatuses[id]
  const provider = getProvider(d.payload?.provider ?? '')
  const modelId = d.payload?.model_id ?? ''
  const prompt = d.payload?.system_prompt ?? ''
  const promptPreview = prompt.length > 40 ? prompt.slice(0, 40) + '…' : prompt

  return (
    <div
      className={`
        relative bg-violet-50 border-2 border-violet-300 rounded-xl shadow-sm
        min-w-[180px] max-w-[220px] overflow-hidden
        ${nodeRunRing(status)}
      `}
    >
      <NodeRunOverlay status={status} />

      <Handle
        type="target"
        position={Position.Top}
        className="!bg-violet-400 !w-2.5 !h-2.5 !border-white !border-2"
      />

      {/* Header */}
      <div className="flex items-center gap-2 px-3 pt-2.5 pb-1.5 border-b border-violet-200">
        <div className="flex-shrink-0 w-6 h-6 rounded-md bg-violet-200 flex items-center justify-center">
          <Robot size={13} weight="fill" className="text-violet-700" />
        </div>
        <span className="text-[11px] font-bold text-violet-900 truncate">Agente de IA</span>
      </div>

      {/* Body */}
      <div className="px-3 py-2 space-y-0.5">
        {provider && (
          <p className="text-[10px] text-violet-600 font-medium truncate">
            {provider.label}
            {modelId && ` · ${modelId.split('/').pop()?.split('-').slice(0, 2).join('-')}`}
          </p>
        )}
        {promptPreview && (
          <p className="text-[10px] text-violet-700 italic truncate">"{promptPreview}"</p>
        )}
        {!provider && !promptPreview && (
          <p className="text-[10px] text-violet-400 italic">Configurar provider…</p>
        )}
      </div>

      <Handle
        type="source"
        position={Position.Bottom}
        className="!bg-violet-400 !w-2.5 !h-2.5 !border-white !border-2"
      />
    </div>
  )
}
```

- [ ] **Step 3: Register `AiAgentNode` in `FlowEditor.tsx`**

In `src/components/features/flow-editor/FlowEditor.tsx`, add import:
```typescript
import { AiAgentNode } from './nodes/AiAgentNode'
```

Add to the `NODE_TYPES` object:
```typescript
const NODE_TYPES = {
  // Triggers
  trigger_lead_created: TriggerNode,
  // ... existing entries ...
  action: ActionNode,
  action_ai_agent: AiAgentNode,   // ← add this line
  // Logic
  logic_if: IfNode,
  logic_switch: SwitchNode,
  logic_delay: DelayNode,
}
```

- [ ] **Step 4: Build check**

Run: `pnpm build 2>&1 | head -30`
Expected: No errors.

- [ ] **Step 5: Commit**

```bash
git add src/components/features/flow-editor/nodes/AiAgentNode.tsx src/components/features/flow-editor/FlowEditor.tsx
git commit -m "feat(flow): AiAgentNode visual component (violet) + registro no FlowEditor"
```

---

## Task 5: Palette + Drag-and-Drop

**Files:**
- Modify: `src/components/features/flow-editor/FlowNodePalette.tsx`
- Modify: `src/components/features/flow-editor/FlowEditor.tsx` (onDrop handler)

- [ ] **Step 1: Add Robot to imports in `FlowNodePalette.tsx`**

```tsx
import {
  UserPlus, ArrowsLeftRight, Tag, ChatCircle, ClipboardText,
  UsersThree, MegaphoneSimple, ArrowBendUpLeft, Clock, Play,
  User, Envelope, Globe, WhatsappLogo,
  GitBranch, ArrowsSplit, Timer, Robot,  // ← add Robot
} from '@phosphor-icons/react'

const PHOSPHOR_ICONS: Record<string, React.ElementType> = {
  UserPlus, ArrowsLeftRight, Tag, ChatCircle, ClipboardText,
  UsersThree, MegaphoneSimple, ArrowBendUpLeft, Clock, Play,
  User, Envelope, Globe, WhatsappLogo,
  GitBranch, ArrowsSplit, Timer, Robot,  // ← add Robot
}
```

- [ ] **Step 2: Add "Agente de IA" section to the palette**

After the existing `<Section title="Lógica">` block in `FlowNodePalette.tsx`, add:

```tsx
<Section title="Agente de IA">
  <PaletteItem
    type="action_ai_agent"
    label="Agente de IA"
    icon="Robot"
    color="text-violet-700"
    bgColor="bg-violet-50"
    borderColor="border-violet-300"
  />
</Section>
```

- [ ] **Step 3: Handle `action_ai_agent` in `FlowEditor.tsx` onDrop**

In `FlowEditor.tsx`, find the `onDrop` handler. It reads `application/reactflow-type` and `application/reactflow-resource`. Currently it creates action nodes with a resource. The `action_ai_agent` type should create a node with preset AI Agent data.

Find the section where new nodes are created on drop (look for `rfInstanceRef.current?.screenToFlowPosition`). Add handling for the new type:

```typescript
const onDrop = useCallback((event: React.DragEvent) => {
  event.preventDefault()

  const type = event.dataTransfer.getData('application/reactflow-type')
  const resource = event.dataTransfer.getData('application/reactflow-resource')
  if (!type || !rfInstanceRef.current) return

  const position = rfInstanceRef.current.screenToFlowPosition({
    x: event.clientX,
    y: event.clientY,
  })

  let newNode: FlowNode

  if (type === 'action_ai_agent') {
    newNode = {
      id: crypto.randomUUID(),
      type: 'action_ai_agent',
      position,
      data: {
        label: 'Agente de IA',
        payload: {
          provider: 'anthropic',
          model_id: 'claude-sonnet-4-6',
          system_prompt: '',
          user_message: '{nome}',
          max_history_turns: 10,
          max_tokens: 1000,
          temperature: 0.7,
          timeout_sec: 30,
        },
      },
    } as unknown as FlowNode
  } else if (type === 'action') {
    newNode = {
      id: crypto.randomUUID(),
      type: 'action',
      position,
      data: {
        label: resource || 'Ação',
        resource: resource || 'lead',
        operation: '',
        payload: {},
      },
    } as unknown as FlowNode
  } else {
    newNode = {
      id: crypto.randomUUID(),
      type: type as FlowNode['type'],
      position,
      data: { label: type },
    } as unknown as FlowNode
  }

  setNodes(nds => [...nds, newNode])
}, [setNodes])
```

Note: Read the existing `onDrop` implementation first and modify it — do not overwrite any existing logic.

- [ ] **Step 4: Build check**

Run: `pnpm build 2>&1 | head -30`
Expected: No errors.

- [ ] **Step 5: Commit**

```bash
git add src/components/features/flow-editor/FlowNodePalette.tsx src/components/features/flow-editor/FlowEditor.tsx
git commit -m "feat(flow): paleta com seção Agente de IA + drag-and-drop handler"
```

---

## Task 6: AiAgentConfigPanel (Frontend)

**Files:**
- Create: `src/components/features/flow-editor/AiAgentConfigPanel.tsx`
- Modify: `src/components/features/flow-editor/FlowConfigPanel.tsx`

- [ ] **Step 1: Create `AiAgentConfigPanel.tsx`**

```tsx
// src/components/features/flow-editor/AiAgentConfigPanel.tsx
import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Plus, Eye, EyeSlash, Trash, Robot } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { supabase } from '@/lib/supabase'
import { useOrg } from '@/contexts/OrgContext'
import { AI_PROVIDERS, getProvider } from './ai-providers'
import type { FlowNode } from './types'

type Props = {
  node: FlowNode
  onChangeData: (nodeId: string, newData: Partial<FlowNode['data']>) => void
}

type Credential = { id: string; provider: string; name: string }

type AddCredentialState = {
  open: boolean
  provider: string
  name: string
  apiKey: string
  showKey: boolean
  saving: boolean
}

export function AiAgentConfigPanel({ node, onChangeData }: Props) {
  const { org } = useOrg()
  const orgId = org?.id ?? ''
  const qc = useQueryClient()

  const payload = (node.data as { payload?: Record<string, unknown> }).payload ?? {}

  const [addCred, setAddCred] = useState<AddCredentialState>({
    open: false,
    provider: 'anthropic',
    name: '',
    apiKey: '',
    showKey: false,
    saving: false,
  })

  const { data: credentials = [] } = useQuery<Credential[]>({
    queryKey: ['ai-credentials', orgId],
    enabled: !!orgId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('ai_agent_credentials')
        .select('id, provider, name')
        .eq('org_id', orgId)
        .order('created_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as Credential[]
    },
  })

  function update(field: string, value: unknown) {
    onChangeData(node.id, {
      payload: { ...payload, [field]: value },
    })
  }

  const selectedProvider = getProvider(String(payload.provider ?? 'anthropic'))
  const selectedCredential = credentials.find(c => c.id === payload.credential_id)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [customModel, setCustomModel] = useState('')

  async function handleSaveCredential() {
    if (!addCred.name.trim() || !addCred.apiKey.trim()) {
      toast.error('Preencha o nome e a API key')
      return
    }
    setAddCred(prev => ({ ...prev, saving: true }))
    try {
      const { data: sessionData } = await supabase.auth.getSession()
      const token = sessionData.session?.access_token
      if (!token) throw new Error('Sessão expirada')

      const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string
      const res = await fetch(`${SUPABASE_URL}/functions/v1/save-ai-credential`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          provider: addCred.provider,
          name: addCred.name.trim(),
          api_key: addCred.apiKey,
        }),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        throw new Error((err as { error?: string }).error ?? 'Erro ao salvar')
      }
      const result = await res.json() as { id: string }
      toast.success('Credencial salva com segurança')
      qc.invalidateQueries({ queryKey: ['ai-credentials', orgId] })
      update('credential_id', result.id)
      update('provider', addCred.provider)
      setAddCred({ open: false, provider: 'anthropic', name: '', apiKey: '', showKey: false, saving: false })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao salvar credencial')
      setAddCred(prev => ({ ...prev, saving: false }))
    }
  }

  const label = `text-[11px] font-medium text-slate-600 block mb-1`
  const input = `w-full text-[12px] border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-violet-500 bg-white`
  const select = `${input} appearance-none`

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 mb-3">
        <div className="w-6 h-6 rounded-md bg-violet-100 flex items-center justify-center flex-shrink-0">
          <Robot size={13} weight="fill" className="text-violet-600" />
        </div>
        <p className="text-[12px] font-semibold text-violet-900">Agente de IA</p>
      </div>

      {/* Provider */}
      <div>
        <label className={label}>Provider</label>
        <select
          className={select}
          value={String(payload.provider ?? 'anthropic')}
          onChange={e => {
            const p = getProvider(e.target.value)
            update('provider', e.target.value)
            update('credential_id', '')
            update('model_id', p?.models[0]?.id ?? '')
          }}
        >
          {AI_PROVIDERS.map(p => (
            <option key={p.key} value={p.key}>{p.label}</option>
          ))}
        </select>
      </div>

      {/* Credential */}
      <div>
        <label className={label}>Credencial (API Key)</label>
        {credentials.filter(c => c.provider === payload.provider).length === 0 ? (
          <p className="text-[11px] text-slate-400 italic mb-1">
            Nenhuma credencial para {selectedProvider?.label}
          </p>
        ) : (
          <select
            className={select}
            value={String(payload.credential_id ?? '')}
            onChange={e => update('credential_id', e.target.value)}
          >
            <option value="">Selecionar…</option>
            {credentials
              .filter(c => c.provider === payload.provider)
              .map(c => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
          </select>
        )}
        {!addCred.open && (
          <button
            type="button"
            onClick={() => setAddCred(prev => ({ ...prev, open: true, provider: String(payload.provider ?? 'anthropic') }))}
            className="mt-1 flex items-center gap-1 text-[11px] text-violet-600 hover:text-violet-800 transition-colors"
          >
            <Plus size={11} /> Adicionar credencial
          </button>
        )}
        {addCred.open && (
          <div className="mt-2 p-2.5 border border-violet-200 rounded-xl bg-violet-50 space-y-2">
            <p className="text-[11px] font-semibold text-violet-700">Nova credencial — {selectedProvider?.label}</p>
            <input
              className={input}
              placeholder="Nome ex: Minha key Groq prod"
              value={addCred.name}
              onChange={e => setAddCred(prev => ({ ...prev, name: e.target.value }))}
            />
            <div className="relative">
              <input
                className={`${input} pr-8`}
                placeholder="API Key…"
                type={addCred.showKey ? 'text' : 'password'}
                value={addCred.apiKey}
                onChange={e => setAddCred(prev => ({ ...prev, apiKey: e.target.value }))}
              />
              <button
                type="button"
                onClick={() => setAddCred(prev => ({ ...prev, showKey: !prev.showKey }))}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                {addCred.showKey ? <EyeSlash size={13} /> : <Eye size={13} />}
              </button>
            </div>
            <p className="text-[10px] text-slate-500">
              Chave armazenada com segurança (Vault). Nunca aparece nos logs.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleSaveCredential}
                disabled={addCred.saving}
                className="flex-1 py-1 text-[11px] font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700 disabled:opacity-50 transition-colors"
              >
                {addCred.saving ? 'Salvando…' : 'Salvar'}
              </button>
              <button
                type="button"
                onClick={() => setAddCred({ open: false, provider: 'anthropic', name: '', apiKey: '', showKey: false, saving: false })}
                className="px-3 py-1 text-[11px] text-slate-500 hover:text-slate-700 border border-slate-200 rounded-lg"
              >
                Cancelar
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Model */}
      <div>
        <label className={label}>Modelo</label>
        <select
          className={select}
          value={String(payload.model_id ?? '')}
          onChange={e => {
            update('model_id', e.target.value === '__custom__' ? customModel : e.target.value)
          }}
        >
          {selectedProvider?.models.map(m => (
            <option key={m.id} value={m.id}>{m.label}</option>
          ))}
          <option value="__custom__">Outro (inserir ID…)</option>
        </select>
        {(payload.model_id === '__custom__' || !selectedProvider?.models.find(m => m.id === payload.model_id)) && (
          <input
            className={`${input} mt-1`}
            placeholder="ID do modelo ex: gpt-4-turbo"
            value={customModel}
            onChange={e => {
              setCustomModel(e.target.value)
              update('model_id', e.target.value)
            }}
          />
        )}
      </div>

      {/* System Prompt */}
      <div>
        <label className={label}>System Prompt</label>
        <textarea
          className={`${input} resize-none h-28 font-mono text-[11px]`}
          placeholder="Você é um assistente especializado em…&#10;&#10;Suporta variáveis: {nome} {email} {status} {score} {tags}"
          value={String(payload.system_prompt ?? '')}
          maxLength={4000}
          onChange={e => update('system_prompt', e.target.value)}
        />
        <p className="text-[10px] text-slate-400 mt-0.5">
          {String(payload.system_prompt ?? '').length}/4000 chars
        </p>
      </div>

      {/* User message */}
      <div>
        <label className={label}>Mensagem do lead</label>
        <input
          className={input}
          placeholder="{last_message} ou texto fixo"
          value={String(payload.user_message ?? '')}
          onChange={e => update('user_message', e.target.value)}
        />
        <p className="text-[10px] text-slate-400 mt-0.5">
          Resposta disponível como <code className="bg-slate-100 px-1 rounded">{'{ai_response}'}</code>
        </p>
      </div>

      {/* Advanced */}
      <div>
        <button
          type="button"
          onClick={() => setShowAdvanced(v => !v)}
          className="text-[11px] text-slate-500 hover:text-slate-700 flex items-center gap-1"
        >
          {showAdvanced ? '▾' : '▸'} Configurações avançadas
        </button>
        {showAdvanced && (
          <div className="mt-2 space-y-3 pl-2 border-l-2 border-slate-100">
            <div>
              <label className={label}>Turns de histórico: {Number(payload.max_history_turns ?? 10)}</label>
              <input
                type="range" min={1} max={20} step={1}
                value={Number(payload.max_history_turns ?? 10)}
                onChange={e => update('max_history_turns', Number(e.target.value))}
                className="w-full accent-violet-500"
              />
            </div>
            <div>
              <label className={label}>Max tokens de saída: {Number(payload.max_tokens ?? 1000)}</label>
              <input
                type="range" min={100} max={4000} step={100}
                value={Number(payload.max_tokens ?? 1000)}
                onChange={e => update('max_tokens', Number(e.target.value))}
                className="w-full accent-violet-500"
              />
            </div>
            <div>
              <label className={label}>Temperatura: {Number(payload.temperature ?? 0.7).toFixed(1)}</label>
              <input
                type="range" min={0} max={1} step={0.1}
                value={Number(payload.temperature ?? 0.7)}
                onChange={e => update('temperature', Number(e.target.value))}
                className="w-full accent-violet-500"
              />
            </div>
            <div>
              <label className={label}>Timeout: {Number(payload.timeout_sec ?? 30)}s</label>
              <input
                type="range" min={10} max={60} step={5}
                value={Number(payload.timeout_sec ?? 30)}
                onChange={e => update('timeout_sec', Number(e.target.value))}
                className="w-full accent-violet-500"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
```

- [ ] **Step 2: Wire `AiAgentConfigPanel` into `FlowConfigPanel.tsx`**

In `src/components/features/flow-editor/FlowConfigPanel.tsx`, add import at top:
```typescript
import { AiAgentConfigPanel } from './AiAgentConfigPanel'
```

Find the section that renders the config for a selected node. Add a branch for `action_ai_agent`:

```tsx
// Near the top of the return (before or after the existing resource-based panels)
if (selectedNode.type === 'action_ai_agent') {
  return (
    <aside className="w-72 flex-shrink-0 bg-white border-l border-slate-200 overflow-y-auto p-4">
      <AiAgentConfigPanel node={selectedNode} onChangeData={onChangeData} />
    </aside>
  )
}
```

- [ ] **Step 3: Build check**

Run: `pnpm build 2>&1 | head -30`
Expected: No errors.

- [ ] **Step 4: Commit**

```bash
git add src/components/features/flow-editor/AiAgentConfigPanel.tsx src/components/features/flow-editor/FlowConfigPanel.tsx
git commit -m "feat(flow): AiAgentConfigPanel com providers, credenciais e histórico"
```

---

## Task 7: save-ai-credential Edge Function

**Files:**
- Create: `supabase/functions/save-ai-credential/index.ts`

This function receives `{ provider, name, api_key }`, stores the key in Vault, and creates an `ai_agent_credentials` row. The API key never touches the DB directly.

- [ ] **Step 1: Create the Edge Function**

```typescript
// supabase/functions/save-ai-credential/index.ts
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  const authHeader = req.headers.get('authorization') ?? ''
  if (!authHeader.startsWith('Bearer ')) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
  const jwt = authHeader.replace('Bearer ', '')
  const { data: { user }, error: userError } = await supabase.auth.getUser(jwt)
  if (userError || !user) {
    return new Response(JSON.stringify({ error: 'Token inválido' }), {
      status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  const { data: member } = await supabase
    .from('org_members')
    .select('org_id, role')
    .eq('user_id', user.id)
    .maybeSingle()

  if (!member?.org_id || !['owner', 'admin'].includes(member.role)) {
    return new Response(JSON.stringify({ error: 'Permissão insuficiente' }), {
      status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  const body = await req.json() as { provider?: string; name?: string; api_key?: string }
  const { provider, name, api_key } = body

  const VALID_PROVIDERS = new Set(['anthropic','openai','gemini','groq','openrouter','deepseek','grok'])
  if (!provider || !VALID_PROVIDERS.has(provider)) {
    return new Response(JSON.stringify({ error: 'Provider inválido' }), {
      status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
  if (!name || name.trim().length < 1 || name.length > 80) {
    return new Response(JSON.stringify({ error: 'Nome inválido (1–80 chars)' }), {
      status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
  if (!api_key || api_key.trim().length < 10) {
    return new Response(JSON.stringify({ error: 'API key muito curta' }), {
      status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  // Store key in Vault
  const vaultKeyName = `ai_agent_${member.org_id}_${crypto.randomUUID()}`
  const { error: vaultError } = await supabase.rpc('vault_create_secret', {
    p_name: vaultKeyName,
    p_secret: api_key.trim(),
  })
  if (vaultError) {
    console.error('[save-ai-credential] vault error:', vaultError)
    return new Response(JSON.stringify({ error: 'Erro ao armazenar chave' }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  // Create credential row (vault_key only — the actual key is in Vault)
  const { data: cred, error: credError } = await supabase
    .from('ai_agent_credentials')
    .insert({
      org_id: member.org_id,
      created_by: user.id,
      provider,
      name: name.trim(),
      vault_key: vaultKeyName,
    })
    .select('id')
    .single()

  if (credError || !cred) {
    return new Response(JSON.stringify({ error: 'Erro ao criar credencial' }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  return new Response(JSON.stringify({ id: cred.id }), {
    status: 201, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
})
```

Note: If `vault_create_secret` RPC doesn't exist, check existing vault patterns in the codebase (e.g., how `get_evolution_key` stores secrets) and use the same pattern.

- [ ] **Step 2: Deploy the function**

Run: `supabase functions deploy save-ai-credential`
Expected: Function deployed successfully.

- [ ] **Step 3: Commit**

```bash
git add supabase/functions/save-ai-credential/index.ts
git commit -m "feat(edge): save-ai-credential salva chave no Vault com validação de org/role"
```

---

## Task 8: AI Agent Handler in flow-processor

**Files:**
- Create: `supabase/functions/flow-processor/ai-agent-handler.ts`
- Modify: `supabase/functions/flow-processor/index.ts`

- [ ] **Step 1: Create `ai-agent-handler.ts`**

This module is imported by `index.ts`. It handles:
- History load/save (isolated per org+flow+node+lead)
- Provider API normalization (openai/anthropic/gemini formats)
- AbortController + timeout
- Variable interpolation

```typescript
// supabase/functions/flow-processor/ai-agent-handler.ts
// ISOLATION GUARANTEE: each call uses its own (flow_id, node_id, lead_id) key —
// different nodes never share history, even in the same flow with the same lead.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

export type AiMessage = { role: 'user' | 'assistant'; content: string }

const AI_BASE_URLS: Record<string, string> = {
  anthropic:  'https://api.anthropic.com',
  openai:     'https://api.openai.com',
  gemini:     'https://generativelanguage.googleapis.com',
  groq:       'https://api.groq.com/openai',
  openrouter: 'https://openrouter.ai/api',
  deepseek:   'https://api.deepseek.com',
  grok:       'https://api.x.ai',
}

const AI_FORMAT: Record<string, 'openai' | 'anthropic' | 'gemini'> = {
  anthropic:  'anthropic',
  openai:     'openai',
  gemini:     'gemini',
  groq:       'openai',
  openrouter: 'openai',
  deepseek:   'openai',
  grok:       'openai',
}

export async function loadAiHistory(
  supabase: ReturnType<typeof createClient>,
  orgId: string,
  flowId: string,
  nodeId: string,
  leadId: string | null,
  maxTurns: number,
): Promise<AiMessage[]> {
  if (!leadId) return []
  const { data } = await supabase
    .from('ai_agent_messages')
    .select('role, content')
    .eq('org_id', orgId)
    .eq('flow_id', flowId)
    .eq('node_id', nodeId)
    .eq('lead_id', leadId)
    .order('created_at', { ascending: false })
    .limit(maxTurns * 2) // user+assistant pairs
  if (!data) return []
  return (data as AiMessage[]).reverse()
}

export async function saveAiHistory(
  supabase: ReturnType<typeof createClient>,
  orgId: string,
  flowId: string,
  nodeId: string,
  leadId: string | null,
  userMessage: string,
  assistantReply: string,
  tokensUsed: number,
): Promise<void> {
  if (!leadId) return
  await supabase.from('ai_agent_messages').insert([
    { org_id: orgId, flow_id: flowId, node_id: nodeId, lead_id: leadId, role: 'user', content: userMessage, tokens_used: 0 },
    { org_id: orgId, flow_id: flowId, node_id: nodeId, lead_id: leadId, role: 'assistant', content: assistantReply, tokens_used: tokensUsed },
  ])
}

export async function callAiProvider(opts: {
  provider: string
  modelId: string
  apiKey: string
  systemPrompt: string
  history: AiMessage[]
  userMessage: string
  maxTokens: number
  temperature: number
  signal: AbortSignal
}): Promise<{ text: string; model: string; tokens: number }> {
  const { provider, modelId, apiKey, systemPrompt, history, userMessage, maxTokens, temperature, signal } = opts
  const baseUrl = AI_BASE_URLS[provider]
  const format = AI_FORMAT[provider]
  if (!baseUrl || !format) throw new Error(`Provider desconhecido: ${provider}`)

  if (format === 'openai') {
    const messages = [
      { role: 'system', content: systemPrompt },
      ...history,
      { role: 'user', content: userMessage },
    ]
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: modelId, messages, max_tokens: maxTokens, temperature }),
      signal,
      redirect: 'manual',
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`${provider} error ${res.status}: ${body.slice(0, 200)}`)
    }
    const data = await res.json() as {
      choices: Array<{ message: { content: string } }>
      model: string
      usage?: { total_tokens?: number }
    }
    return {
      text: data.choices[0]?.message?.content ?? '',
      model: data.model ?? modelId,
      tokens: data.usage?.total_tokens ?? 0,
    }
  }

  if (format === 'anthropic') {
    const res = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: modelId,
        system: systemPrompt,
        messages: [...history, { role: 'user', content: userMessage }],
        max_tokens: maxTokens,
      }),
      signal,
      redirect: 'manual',
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`Anthropic error ${res.status}: ${body.slice(0, 200)}`)
    }
    const data = await res.json() as {
      content: Array<{ text: string }>
      model: string
      usage?: { input_tokens?: number; output_tokens?: number }
    }
    return {
      text: data.content[0]?.text ?? '',
      model: data.model ?? modelId,
      tokens: (data.usage?.input_tokens ?? 0) + (data.usage?.output_tokens ?? 0),
    }
  }

  if (format === 'gemini') {
    const contents = [
      ...history.map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      { role: 'user', parts: [{ text: userMessage }] },
    ]
    const res = await fetch(
      `${baseUrl}/v1beta/models/${modelId}:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: systemPrompt }] },
          contents,
          generationConfig: { maxOutputTokens: maxTokens, temperature },
        }),
        signal,
        redirect: 'manual',
      }
    )
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`Gemini error ${res.status}: ${body.slice(0, 200)}`)
    }
    const data = await res.json() as {
      candidates: Array<{ content: { parts: Array<{ text: string }> } }>
      usageMetadata?: { totalTokenCount?: number }
    }
    return {
      text: data.candidates[0]?.content?.parts[0]?.text ?? '',
      model: modelId,
      tokens: data.usageMetadata?.totalTokenCount ?? 0,
    }
  }

  throw new Error(`Formato de API desconhecido: ${format}`)
}
```

- [ ] **Step 2: Add `'ai_agent'` case in `index.ts`**

In `supabase/functions/flow-processor/index.ts`, at the top, add import:
```typescript
import { loadAiHistory, saveAiHistory, callAiProvider } from './ai-agent-handler.ts'
```

Inside `executeActionNode()`, find the last `else if (resource === 'http')` block and after it, add:

```typescript
} else if (resource === 'ai_agent') {
  const credentialId = String(payload.credential_id ?? '')
  const provider = String(payload.provider ?? 'anthropic')
  const modelId = String(payload.model_id ?? '')
  const systemPrompt = interpolate(String(payload.system_prompt ?? ''))
  const userMessage = interpolate(String(payload.user_message ?? lead.name))
  const maxHistoryTurns = Math.min(Number(payload.max_history_turns ?? 10), 20)
  const maxTokens = Math.min(Number(payload.max_tokens ?? 1000), 4000)
  const temperature = Math.max(0, Math.min(1, Number(payload.temperature ?? 0.7)))
  const timeoutSec = Math.min(Number(payload.timeout_sec ?? 30), 60)

  if (!credentialId) throw new Error('Credencial de IA não configurada')
  if (!modelId) throw new Error('Modelo de IA não configurado')

  // Validate credential belongs to this org — prevents cross-org key use
  const { data: apiKeyData } = await supabase.rpc('get_ai_agent_key', {
    p_credential_id: credentialId,
    p_org_id: orgId,
  })
  if (!apiKeyData) throw new Error(`Credencial ${credentialId} não encontrada para esta org`)

  // Load history — isolated per (org, flow, node, lead)
  const flowId = node.data._flow_id as string | undefined ?? ''
  const history = await loadAiHistory(supabase, orgId, flowId, node.id, lead.id, maxHistoryTurns)

  // Call the AI provider with timeout
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutSec * 1000)

  try {
    const result = await callAiProvider({
      provider,
      modelId,
      apiKey: apiKeyData as string,
      systemPrompt,
      history,
      userMessage,
      maxTokens,
      temperature,
      signal: controller.signal,
    })

    // Save history (api key never stored — only messages)
    await saveAiHistory(supabase, orgId, flowId, node.id, lead.id, userMessage, result.text, result.tokens)

    // Expose output variables — api key NEVER in nodes_log
    nodesLog.push({
      node_id: node.id,
      type: 'action',
      status: 'success',
      duration_ms: Date.now() - nodeStart,
      output: {
        resource: 'ai_agent',
        model: result.model,
        tokens_used: result.tokens,
        ai_response_preview: result.text.slice(0, 100),
      },
    })
    return
  } catch (err) {
    clearTimeout(timer)
    if ((err as Error).name === 'AbortError') {
      throw new Error(`AI Agent timeout após ${timeoutSec}s — reduza o timeout ou use um modelo mais rápido`)
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}
```

**IMPORTANT — passing flowId to the node:** The `traverseGraph` function needs to pass the `flow_id` down so the handler can use it for history isolation. In `executeActionNode`, add `flowId` as a parameter, OR store it in `node.data._flow_id` when loading the flow (in the `executeFlow` function, before calling `traverseGraph`).

The simplest approach is to add `flow_id` as a parameter to `executeActionNode`:

Change the signature:
```typescript
async function executeActionNode(
  supabase: ReturnType<typeof createClient>,
  node: FlowNode,
  lead: Lead,
  orgId: string,
  flowId: string,     // ← add this
  nodesLog: NodeLog[],
  nodeStart: number,
)
```

And pass it in `traverseGraph`:
```typescript
// In traverseGraph, change the call from:
await executeActionNode(supabase, currentNode, lead, orgId, nodesLog, nodeStart)
// To:
await executeActionNode(supabase, currentNode, lead, orgId, flowId, nodesLog, nodeStart)
```

Add `flowId` as a parameter to `traverseGraph` as well, propagating it from `executeFlow`.

- [ ] **Step 3: Deploy flow-processor**

Run: `supabase functions deploy flow-processor`
Expected: Deployed successfully, no Deno compile errors.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/flow-processor/ai-agent-handler.ts supabase/functions/flow-processor/index.ts
git commit -m "feat(edge): AI Agent handler no flow-processor com isolamento por (flow, node, lead)"
```

---

## Task 9: Final Build + E2E Verification

- [ ] **Step 1: TypeScript build**

Run: `pnpm build`
Expected: Exit 0, no errors.

- [ ] **Step 2: Manual smoke test — Add credential**

1. Open the app, go to Automações → Fluxos PLUS
2. Abra um fluxo, drag "Agente de IA" from the palette
3. Node purple appears on canvas, click it
4. Config panel opens → select Anthropic → click "+ Adicionar credencial"
5. Fill name + API key → Save
6. Credential appears in select, model pre-selected

- [ ] **Step 3: Manual smoke test — Execute flow**

1. Configure system prompt "Responda apenas com 'ok'" + user message "teste"
2. Save flow, enable it
3. Click "▶ Executar" → select a lead → Execute
4. In Flow Runs Log, expand the run → AI Agent node shows `status: 'success'`
5. `output` in nodes_log shows `model`, `tokens_used`, `ai_response_preview` — NO api key

- [ ] **Step 4: Verify isolation**

Run two AI Agent nodes in the same flow (different node IDs). Run for the same lead.
Expected: Each node has separate history. Node A's response does not appear in node B's history.

- [ ] **Step 5: Verify timeout**

Set timeout to 10s and system prompt that will cause a slow response (or temporarily point to an unreachable URL to simulate).
Expected: node status = 'error', error message = "AI Agent timeout após 10s…", flow continues to next nodes.

- [ ] **Step 6: Final commit**

```bash
git add -A
git commit -m "feat: AI Agent node completo — providers, credenciais no Vault, histórico isolado por nó"
```

---

## Notes on Isolation Guarantee

The user explicitly asked that each AI Agent node executes independently and must not affect other nodes. This is guaranteed by:

1. **History key**: `(org_id, flow_id, node_id, lead_id)` — two different nodes in the same flow have different `node_id`s, so their histories are completely separate
2. **Stateless handler**: `callAiProvider` creates a fresh `AbortController` and makes a fresh HTTP call for each execution — no global state
3. **No shared variables**: The API key is fetched fresh from Vault per call — no caching
4. **Org isolation**: `get_ai_agent_key` verifies `org_id` in the query — org A can never use org B's key even if they somehow have the `credential_id`
