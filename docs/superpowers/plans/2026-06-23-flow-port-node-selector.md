# Flow Port Node Selector (N8N UX) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace drag-to-canvas workflow for child nodes with a click-to-select UX: clicking "+" on any AiAgentNode port opens an in-canvas overlay that auto-creates and connects the child node.

**Architecture:** A React Context (`FlowEditorContext`) carries a single `onPortClick` callback down to every `AiAgentNode` without prop-drilling. `FlowEditor` owns the selector state and node-creation logic. `PortNodeSelectorPanel` is a pure overlay component rendered on top of the ReactFlow canvas. `ProviderIcon` renders SVG logos from `simple-icons` with a text fallback.

**Tech Stack:** React 18, @xyflow/react, @phosphor-icons/react, simple-icons (to install), TypeScript, Tailwind CSS

---

## File Map

| Path | Action | Responsibility |
|------|--------|---------------|
| `src/components/features/flow-editor/FlowNodePalette.tsx` | Modify | Remove the `llm_model` PaletteItem |
| `src/components/features/flow-editor/FlowEditorContext.ts` | Create | Context + hook for port-click callback |
| `src/components/features/flow-editor/ProviderIcon.tsx` | Create | SVG icon component using simple-icons |
| `src/components/features/flow-editor/PortNodeSelectorPanel.tsx` | Create | In-canvas overlay modal for node selection |
| `src/components/features/flow-editor/nodes/AiAgentNode.tsx` | Modify | Replace static port indicators with "+" buttons |
| `src/components/features/flow-editor/nodes/LlmModelNode.tsx` | Modify | Replace text initials with `ProviderIcon` |
| `src/components/features/flow-editor/FlowEditor.tsx` | Modify | Wire context, selector state, and node-creation handler |

---

## Task 1: Remove `llm_model` from the palette sidebar

**Files:**
- Modify: `src/components/features/flow-editor/FlowNodePalette.tsx`

- [ ] **Step 1: Edit FlowNodePalette.tsx — remove the llm_model PaletteItem**

  In the "Agente de IA" `<Section>`, delete the second `<PaletteItem>` block. Keep only the first one (`type="ai_agent"`). The `Cpu` icon import and the `Cpu` entry in `PHOSPHOR_ICONS` can also be removed since nothing will reference them anymore.

  The section should become:
  ```tsx
  <Section title="Agente de IA">
    <PaletteItem
      type="ai_agent"
      label="Agente de IA"
      description="Orquestrador"
      icon="Robot"
      color="text-violet-600"
      bgColor="bg-violet-50"
      borderColor="border-violet-200"
    />
  </Section>
  ```

  Also remove `Cpu` from the import at line 5 and from the `PHOSPHOR_ICONS` record at line 13.

- [ ] **Step 2: Verify the file compiles with no errors (type-check is done at the end, just make sure the JSX looks correct)**

- [ ] **Step 3: Commit**

  ```bash
  git add src/components/features/flow-editor/FlowNodePalette.tsx
  git commit -m "feat(flow): remove Modelo de IA from palette sidebar"
  ```

---

## Task 2: Create `FlowEditorContext.ts`

**Files:**
- Create: `src/components/features/flow-editor/FlowEditorContext.ts`

- [ ] **Step 1: Create the context file**

  ```typescript
  // src/components/features/flow-editor/FlowEditorContext.ts
  import { createContext, useContext } from 'react'

  export type PortType = 'model' | 'memory' | 'tools'

  interface FlowEditorCtx {
    onPortClick: (nodeId: string, portType: PortType) => void
  }

  export const FlowEditorContext = createContext<FlowEditorCtx>({
    onPortClick: () => {},
  })

  export function useFlowEditorCtx(): FlowEditorCtx {
    return useContext(FlowEditorContext)
  }
  ```

  Note: `PortType` is exported so `AiAgentNode`, `PortNodeSelectorPanel`, and `FlowEditor` all share the same type without re-declaration.

- [ ] **Step 2: Commit**

  ```bash
  git add src/components/features/flow-editor/FlowEditorContext.ts
  git commit -m "feat(flow): add FlowEditorContext for port-click delegation"
  ```

---

## Task 3: Install simple-icons and create `ProviderIcon.tsx`

**Files:**
- Create: `src/components/features/flow-editor/ProviderIcon.tsx`

- [ ] **Step 1: Install simple-icons**

  ```bash
  cd "c:\Users\santo\Documents\Github\diz-para" && pnpm add simple-icons
  ```

  Expected output: something like `+ simple-icons X.Y.Z`.

- [ ] **Step 2: Discover available icon keys for the installed version**

  ```bash
  node -e "const si = require('simple-icons'); const keys = Object.keys(si).filter(k => k.startsWith('si')); console.log(keys.filter(k => /anthropic|openai|google|groq|deepseek|xai/i.test(k)).join('\n'))"
  ```

  This tells you the exact casing to use in the `keyMap`. Common results depending on version:
  - `siAnthropic`, `siOpenai`, `siGooglegemini`, `siGroq`, `siDeepseek`, `siXai`
  - If a key doesn't appear, that provider stays on the text-fallback path — that's fine.

- [ ] **Step 3: Create `ProviderIcon.tsx` using the exact keys found in step 2**

  ```tsx
  // src/components/features/flow-editor/ProviderIcon.tsx
  import * as SimpleIcons from 'simple-icons'
  import type { SimpleIcon } from 'simple-icons'

  interface Props {
    provider: string
    size?: number
  }

  const PROVIDER_CONFIG: Record<string, { color: string; fallback: string }> = {
    anthropic:  { color: '#d4a27f', fallback: 'AN' },
    openai:     { color: '#74aa9c', fallback: 'AI' },
    gemini:     { color: '#4285f4', fallback: 'GM' },
    groq:       { color: '#f55036', fallback: 'GQ' },
    openrouter: { color: '#6c47ff', fallback: 'OR' },
    deepseek:   { color: '#4d9bff', fallback: 'DS' },
    grok:       { color: '#e0e0e0', fallback: 'XA' },
  }

  // Update these keys based on `node -e "..."` output in Step 2 above.
  // If a key is absent in your installed version, remove it — the fallback handles it.
  const ICON_KEY_MAP: Record<string, string> = {
    anthropic:  'siAnthropic',
    openai:     'siOpenai',
    gemini:     'siGooglegemini',
    groq:       'siGroq',
    deepseek:   'siDeepseek',
    openrouter: 'siOpenrouter',
    grok:       'siXai',
  }

  export function ProviderIcon({ provider, size = 24 }: Props) {
    const config = PROVIDER_CONFIG[provider] ?? { color: '#94a3b8', fallback: '?' }
    const iconKey = ICON_KEY_MAP[provider]
    const icon = iconKey
      ? (SimpleIcons as Record<string, SimpleIcon>)[iconKey]
      : undefined

    if (icon) {
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill={config.color}
          xmlns="http://www.w3.org/2000/svg"
          aria-label={provider}
        >
          <path d={icon.path} />
        </svg>
      )
    }

    return (
      <span
        style={{
          fontSize: size * 0.42,
          fontWeight: 800,
          color: config.color,
          letterSpacing: '-0.02em',
          fontFamily: 'system-ui, sans-serif',
          lineHeight: 1,
        }}
        aria-label={provider}
      >
        {config.fallback}
      </span>
    )
  }
  ```

  IMPORTANT: If step 2 shows `siGoogleGemini` (capital G) instead of `siGooglegemini`, update the `ICON_KEY_MAP` accordingly. The key is case-sensitive.

- [ ] **Step 4: Commit**

  ```bash
  git add src/components/features/flow-editor/ProviderIcon.tsx
  git commit -m "feat(flow): add ProviderIcon component using simple-icons"
  ```

---

## Task 4: Create `PortNodeSelectorPanel.tsx`

**Files:**
- Create: `src/components/features/flow-editor/PortNodeSelectorPanel.tsx`

- [ ] **Step 1: Create the file**

  ```tsx
  // src/components/features/flow-editor/PortNodeSelectorPanel.tsx
  import { X } from '@phosphor-icons/react'
  import { AI_PROVIDERS } from './ai-providers'
  import { ProviderIcon } from './ProviderIcon'
  import type { PortType } from './FlowEditorContext'

  interface Props {
    portType: PortType
    onSelect: (provider: string) => void
    onClose: () => void
  }

  const MEMORY_OPTIONS = [
    { id: 'supabase', label: 'Supabase / Postgres', description: 'Armazena histórico no Postgres' },
    { id: 'redis',    label: 'Redis',                description: 'Armazena histórico no Redis' },
  ]

  const TOOL_OPTIONS = [
    { id: 'http', label: 'HTTP Request', description: 'Faz uma requisição HTTP externa' },
    { id: 'code', label: 'Código',       description: 'Executa código JavaScript' },
  ]

  const PANEL_TITLE: Record<PortType, string> = {
    model:  'Selecionar Modelo de IA',
    memory: 'Selecionar Memória',
    tools:  'Selecionar Ferramenta',
  }

  export function PortNodeSelectorPanel({ portType, onSelect, onClose }: Props) {
    return (
      <div
        className="absolute inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm"
        onClick={onClose}
      >
        <div
          className="bg-[#1a1a2e] border border-slate-700 rounded-2xl shadow-2xl w-[480px] max-h-[520px] overflow-hidden"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-700/60">
            <h3 className="text-sm font-semibold text-white">{PANEL_TITLE[portType]}</h3>
            <button
              type="button"
              className="nodrag nopan w-7 h-7 rounded-full bg-slate-800 hover:bg-slate-700 flex items-center justify-center text-slate-400 hover:text-white transition-colors"
              onClick={onClose}
            >
              <X size={14} />
            </button>
          </div>

          {/* Content */}
          <div className="p-4 overflow-y-auto max-h-[432px]">
            {portType === 'model' && (
              <div className="grid grid-cols-2 gap-2">
                {AI_PROVIDERS.map((provider) => (
                  <button
                    key={provider.key}
                    type="button"
                    className="nodrag nopan flex items-center gap-3 p-3 rounded-xl bg-slate-800/60 border border-slate-700/50 hover:border-slate-500 hover:bg-slate-800 transition-all text-left group"
                    onClick={() => onSelect(provider.key)}
                  >
                    <div className="w-10 h-10 rounded-full shrink-0 flex items-center justify-center bg-slate-900 border border-slate-700">
                      <ProviderIcon provider={provider.key} size={24} />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-white truncate">{provider.label}</p>
                      <p className="text-[10px] text-slate-400 truncate">
                        {provider.models[0]?.id ?? ''}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            )}

            {portType === 'memory' && (
              <div className="space-y-2">
                {MEMORY_OPTIONS.map((opt) => (
                  <div
                    key={opt.id}
                    className="flex items-center gap-3 p-3 rounded-xl bg-slate-800/40 border border-slate-700/30 opacity-50"
                  >
                    <div className="text-left flex-1">
                      <p className="text-sm font-medium text-white">{opt.label}</p>
                      <p className="text-[10px] text-slate-400">{opt.description}</p>
                    </div>
                    <span className="text-[9px] text-slate-500 uppercase tracking-wider shrink-0">
                      Em breve
                    </span>
                  </div>
                ))}
              </div>
            )}

            {portType === 'tools' && (
              <div className="space-y-2">
                {TOOL_OPTIONS.map((opt) => (
                  <div
                    key={opt.id}
                    className="flex items-center gap-3 p-3 rounded-xl bg-slate-800/40 border border-slate-700/30 opacity-50"
                  >
                    <div className="text-left flex-1">
                      <p className="text-sm font-medium text-white">{opt.label}</p>
                      <p className="text-[10px] text-slate-400">{opt.description}</p>
                    </div>
                    <span className="text-[9px] text-slate-500 uppercase tracking-wider shrink-0">
                      Em breve
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    )
  }
  ```

- [ ] **Step 2: Commit**

  ```bash
  git add src/components/features/flow-editor/PortNodeSelectorPanel.tsx
  git commit -m "feat(flow): add PortNodeSelectorPanel overlay component"
  ```

---

## Task 5: Update `AiAgentNode.tsx` with clickable "+" buttons

**Files:**
- Modify: `src/components/features/flow-editor/nodes/AiAgentNode.tsx`

- [ ] **Step 1: Read the current file** (already done above; the port labels grid is lines 46–61)

- [ ] **Step 2: Replace the port labels grid section with interactive "+" buttons**

  Add these two imports at the top of the file:
  ```tsx
  import { useFlowEditorCtx } from '../FlowEditorContext'
  import type { PortType } from '../FlowEditorContext'
  ```

  Inside the component body, add this line right after the existing hooks:
  ```tsx
  const { onPortClick } = useFlowEditorCtx()
  ```

  Replace the entire `{/* Port labels row */}` section (lines 46–61 in the current file) with:
  ```tsx
  {/* Port buttons row */}
  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', padding: '8px 0 20px' }}>
    {([
      { id: 'model'  as PortType, label: 'Modelo de IA', required: true,  color: '#3b82f6', dimColor: 'rgba(37,99,235,0.4)' },
      { id: 'memory' as PortType, label: 'Memória',      required: false, color: '#10b981', dimColor: 'rgba(4,120,87,0.3)' },
      { id: 'tools'  as PortType, label: 'Ferramentas',  required: false, color: '#f59e0b', dimColor: 'rgba(120,53,15,0.3)' },
    ] as const).map((port) => (
      <div key={port.id} className="flex flex-col items-center gap-1 px-1">
        <p className="text-[9px] font-medium text-center leading-tight" style={{ color: port.color }}>
          {port.label}{port.required && <span className="text-red-400">*</span>}
        </p>
        <button
          type="button"
          className="nodrag nopan w-5 h-5 rounded-full flex items-center justify-center text-white text-xs font-bold hover:opacity-90 active:scale-95 transition-all mt-0.5"
          style={{ background: port.dimColor, border: `1px solid ${port.color}60` }}
          onClick={(e) => {
            e.stopPropagation()
            onPortClick(id, port.id)
          }}
        >
          +
        </button>
      </div>
    ))}
  </div>
  ```

  The `nodrag nopan` class names prevent @xyflow from treating the button click as a canvas pan/drag gesture.

- [ ] **Step 3: Commit**

  ```bash
  git add src/components/features/flow-editor/nodes/AiAgentNode.tsx
  git commit -m "feat(flow): replace static port indicators with clickable + buttons"
  ```

---

## Task 6: Update `LlmModelNode.tsx` to use `ProviderIcon`

**Files:**
- Modify: `src/components/features/flow-editor/nodes/LlmModelNode.tsx`

- [ ] **Step 1: Add the ProviderIcon import**

  Add to existing imports:
  ```tsx
  import { ProviderIcon } from '../ProviderIcon'
  ```

  Remove the `Robot` import from `@phosphor-icons/react` if the only remaining use was the fallback circle (verify it isn't used elsewhere in the file first).

- [ ] **Step 2: Replace the provider logo circle content**

  The `PROVIDER_STYLES` record has `bg`, `text`, `initials`, and `ring` keys. We want to keep `bg` and `ring` for the circle styling, but replace the text initials with `ProviderIcon`.

  Find the block that renders the provider logo:
  ```tsx
  {providerStyle ? (
    <div className={`w-10 h-10 rounded-full flex items-center justify-center font-bold text-sm ${providerStyle.bg} ${providerStyle.text} border ${providerStyle.ring}`}>
      {providerStyle.initials}
    </div>
  ) : (
    <div className="w-10 h-10 rounded-full flex items-center justify-center bg-slate-800 border border-slate-600">
      <Robot size={18} weight="bold" className="text-slate-400" />
    </div>
  )}
  ```

  Replace it with:
  ```tsx
  <div
    className={`w-10 h-10 rounded-full flex items-center justify-center border ${
      providerStyle ? `${providerStyle.bg} ${providerStyle.ring}` : 'bg-slate-800 border-slate-600'
    }`}
  >
    <ProviderIcon provider={payload.provider ?? ''} size={22} />
  </div>
  ```

  This single block covers both the "provider set" and "no provider" cases because `ProviderIcon` handles the fallback internally.

- [ ] **Step 3: Remove unused `Robot` import if it's no longer needed**

  Check if `Robot` appears anywhere else in `LlmModelNode.tsx`. If not, remove `import { Robot } from '@phosphor-icons/react'`.

- [ ] **Step 4: Commit**

  ```bash
  git add src/components/features/flow-editor/nodes/LlmModelNode.tsx
  git commit -m "feat(flow): use ProviderIcon in LlmModelNode instead of text initials"
  ```

---

## Task 7: Wire everything up in `FlowEditor.tsx`

**Files:**
- Modify: `src/components/features/flow-editor/FlowEditor.tsx`

- [ ] **Step 1: Add new imports at the top of FlowEditor.tsx**

  The file already imports `useCallback`, `useState` — confirm they're present.
  Add these new imports after the existing import block:
  ```tsx
  import { FlowEditorContext } from './FlowEditorContext'
  import { PortNodeSelectorPanel } from './PortNodeSelectorPanel'
  import type { PortType } from './FlowEditorContext'
  ```

- [ ] **Step 2: Add portSelector state inside the component body**

  After the existing `useState` calls (around line 68), add:
  ```tsx
  const [portSelector, setPortSelector] = useState<{
    nodeId: string
    portType: PortType
  } | null>(null)
  ```

- [ ] **Step 3: Add the handlePortClick callback**

  After the `onConnect` callback (around line 103), add:
  ```tsx
  const handlePortClick = useCallback((nodeId: string, portType: PortType) => {
    setPortSelector({ nodeId, portType })
  }, [])
  ```

- [ ] **Step 4: Add the handlePortNodeSelect callback**

  After `handlePortClick`, add:
  ```tsx
  const handlePortNodeSelect = useCallback((provider: string) => {
    if (!portSelector) return
    const { nodeId, portType } = portSelector

    const agentNode = nodes.find((n) => n.id === nodeId)
    if (!agentNode) return

    // Column offsets match the 3-column grid layout in AiAgentNode (220px wide)
    const portOffsets: Record<PortType, number> = { model: 36, memory: 110, tools: 184 }
    const nodeWidth = 108  // LlmModelNode circle diameter
    const portOffset = portOffsets[portType]

    const newNodeId = `llm-${Date.now()}`
    const newNode: FlowNode = {
      id: newNodeId,
      type: 'llm_model',
      position: {
        x: agentNode.position.x + portOffset - nodeWidth / 2,
        y: (agentNode.position.y as number) + 200,
      },
      data: {
        label: provider,
        payload: {
          provider,
          credential_id: '',
          model_id: '',
          temperature: 0.7,
          max_tokens: 1000,
          timeout_sec: 30,
        },
      },
    }

    const newEdge: FlowEdge = {
      id: `e-${newNodeId}-${nodeId}`,
      source: newNodeId,
      sourceHandle: 'model-out',
      target: nodeId,
      targetHandle: portType,
      type: 'smoothstep',
      style: { stroke: '#3b82f6', strokeWidth: 1.5 },
    }

    setNodes((nds) => [...nds, newNode])
    setEdges((eds) => [...eds, newEdge])
    setPortSelector(null)
  }, [portSelector, nodes, setNodes, setEdges])
  ```

- [ ] **Step 5: Wrap the JSX with the context provider and add the overlay**

  Currently the component returns:
  ```tsx
  return (
    <FlowRunProvider value={flowRunCtx}>
    <div className="flex flex-col h-full">
      ...
    </div>
    </FlowRunProvider>
  )
  ```

  Change it to wrap with `FlowEditorContext.Provider` and add the overlay inside the canvas `<div>`:

  The outermost return becomes:
  ```tsx
  return (
    <FlowEditorContext.Provider value={{ onPortClick: handlePortClick }}>
      <FlowRunProvider value={flowRunCtx}>
        <div className="flex flex-col h-full">
          <FlowEditorToolbar ... />

          <div className="flex flex-1 overflow-hidden">
            {/* Paleta de nodes */}
            <FlowNodePalette />

            {/* Canvas */}
            <div ref={reactFlowWrapper} className="flex-1 relative bg-slate-100">
              <ReactFlow ...>
                {/* keep all existing ReactFlow children unchanged */}
              </ReactFlow>

              {/* Port selector overlay — rendered outside ReactFlow to avoid z-index issues */}
              {portSelector && (
                <PortNodeSelectorPanel
                  portType={portSelector.portType}
                  onSelect={handlePortNodeSelect}
                  onClose={() => setPortSelector(null)}
                />
              )}
            </div>

            {/* Painel de configuração */}
            <FlowConfigPanel ... />
          </div>

          {showRunModal && <FlowManualRunModal ... />}
        </div>
      </FlowRunProvider>
    </FlowEditorContext.Provider>
  )
  ```

  The overlay goes INSIDE the `<div ref={reactFlowWrapper}>` div but AFTER `<ReactFlow>` so it sits on top with `absolute inset-0 z-50`.

- [ ] **Step 6: Commit**

  ```bash
  git add src/components/features/flow-editor/FlowEditor.tsx
  git commit -m "feat(flow): wire FlowEditorContext, port selector state, and node-creation handler"
  ```

---

## Task 8: Build verification and final commit

**Files:**
- All files above

- [ ] **Step 1: Run the production build**

  ```bash
  cd "c:\Users\santo\Documents\Github\diz-para" && pnpm build 2>&1 | tail -30
  ```

  Expected: `✓ built in X.Xs` with no TypeScript errors.

- [ ] **Step 2: Fix any TypeScript errors that appear**

  Common issues and fixes:

  **`simple-icons` ESM type error** — If TypeScript complains about `import * as SimpleIcons from 'simple-icons'`, check that `tsconfig.json` has `"moduleResolution": "bundler"` or `"node16"`. If the issue persists, use a type assertion:
  ```tsx
  const allIcons = SimpleIcons as unknown as Record<string, SimpleIcon>
  const icon = allIcons[iconKey]
  ```

  **`FlowNode` type missing `llm_model`** — Open `src/components/features/flow-editor/types.ts` and verify `'llm_model'` is in the `FlowNode['type']` union. If missing, add it.

  **`portOffset` possibly undefined** — The `portOffsets` object is typed `Record<PortType, number>` which is exhaustive, so TypeScript knows it can't be undefined. If you get an error, add a non-null assertion: `portOffsets[portType]!`.

  **`agentNode.position.y as number`** — If TypeScript errors on this, change to:
  ```tsx
  const agentY = typeof agentNode.position.y === 'number' ? agentNode.position.y : 0
  ```
  Then use `agentY + 200`.

- [ ] **Step 3: Re-run the build to confirm green**

  ```bash
  cd "c:\Users\santo\Documents\Github\diz-para" && pnpm build 2>&1 | tail -10
  ```

  Expected: exit 0 with no errors.

- [ ] **Step 4: Final commit**

  ```bash
  git add -A
  git commit -m "feat(flow): seletor de nó ao clicar em porta + ícones de providers melhorados"
  ```

---

## Self-Review Checklist

**Spec coverage:**
- [x] Palette: `llm_model` PaletteItem removed — Task 1
- [x] Context: `FlowEditorContext` + `useFlowEditorCtx` — Task 2
- [x] `PortType` exported so all files share one declaration — Task 2
- [x] `ProviderIcon` with simple-icons + text fallback — Task 3
- [x] `PortNodeSelectorPanel` overlay with model grid + memory/tools "soon" — Task 4
- [x] AiAgentNode "+" buttons with `nodrag nopan` + `stopPropagation` — Task 5
- [x] LlmModelNode uses `ProviderIcon` instead of text initials — Task 6
- [x] FlowEditor wired: context, state, handlers, overlay — Task 7
- [x] Build verification — Task 8

**Type consistency:**
- `PortType` is declared once in `FlowEditorContext.ts` and imported by `AiAgentNode`, `PortNodeSelectorPanel`, and `FlowEditor`
- `onPortClick(nodeId: string, portType: PortType)` — same signature everywhere
- `handlePortNodeSelect(provider: string)` matches `PortNodeSelectorPanel.onSelect` prop type
- `FlowNode` and `FlowEdge` are imported from `./types` in `FlowEditor` — already correct
