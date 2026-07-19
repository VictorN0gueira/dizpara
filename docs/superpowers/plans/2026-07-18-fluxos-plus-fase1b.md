# Fluxos Plus — Fase 1b: Redesenho visual de cada tipo de nó Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Aplicar a fundação visual construída na Fase 1a (tokens de `theme.ts`, classes de `canvas.css`, `NodeCard.tsx` redesenhado) a cada tipo de nó individual do editor, substituindo constantes de cor hardcoded locais pelos tokens centralizados e trocando o feedback visual de "em execução" (que hoje ainda usa o anel estático antigo em 4 sub-nós) pela classe `.flow-node-running` já usada pelo `NodeCard`.

**Architecture:** Nenhuma mudança estrutural — cada arquivo de nó continua sendo um componente `NodeProps` isolado. O padrão é: onde um arquivo já tem uma constante local `const ACCENT = '#hex'` (ou um `Record` de cores por resource), ela passa a ser derivada de `NODE_ACCENT` (de `./theme` ou `../theme`, conforme a profundidade do arquivo) em vez de repetir o hex. Onde um sub-nó usa `nodeRunRing(runStatus)` também para o estado `running`, ele passa a usar a classe `.flow-node-running` (de `canvas.css`, já importado globalmente por `FlowEditor.tsx` na Fase 1a) para esse estado específico, igual ao que `NodeCard.tsx` já faz.

**Tech Stack:** React 18 + TypeScript, `@xyflow/react` v12.11, Tailwind CSS, Vitest.

## Global Constraints

- Não adicionar nenhum tipo de nó novo — só redesenho visual do que já existe.
- Não mudar a lógica de negócio, os campos de configuração, nem o layout interno de nenhum nó além da fonte da cor de destaque e do tratamento do estado "running" — isso é puramente visual/consolidação, não uma reforma de conteúdo.
- Framework de teste: Vitest (`npm run test` = `vitest run`). Não há eslint configurado neste repositório (sem `eslint.config.js`/`.eslintrc*` na raiz) — `npm run lint` não roda; não é preciso rodá-lo.
- **`npm run build` (que roda `tsc -b && vite build`) é a verificação de tipos autoritativa** — `npx tsc --noEmit` sozinho já demonstrou nesta mesma feature (Fase 1a, Task 5) não pegar tudo que `tsc -b` pega. Rode sempre os três: `npx tsc --noEmit && npm run test && npm run build`.
- Os arquivos-fonte dos tokens já existem e não devem ser modificados por este plano: `src/components/features/flow-editor/theme.ts` (exporta `NODE_ACCENT`, `RUN_STATE_COLOR`, `NODE_RADIUS`, `TRIGGER_RADIUS`, `SELECTED_RING_ALPHA`) e `src/components/features/flow-editor/canvas.css` (define as classes `.flow-node-running` e `.flow-node-trigger-shape`, já importado globalmente em `FlowEditor.tsx`).
- `NODE_ACCENT`'s valores exatos (de `theme.ts`): `trigger: '#f59e0b'`, `lead: '#3b82f6'`, `tag: '#3b82f6'`, `group: '#3b82f6'`, `campaign: '#8b5cf6'`, `whatsapp: '#22c55e'`, `email: '#0ea5e9'`, `http: '#06b6d4'`, `ai_agent: '#8b5cf6'`, `logic_if: '#7c3aed'`, `logic_switch: '#7c3aed'`, `logic_delay: '#64748b'`.

---

## Task 1: TriggerNode — token de cor + formato assimétrico de trigger

**Files:**
- Modify: `src/components/features/flow-editor/nodes/TriggerNode.tsx` (72 linhas)

**Interfaces:**
- Consumes: `NODE_ACCENT` de `../theme` (produzido na Fase 1a); prop `shape` de `NodeCard` (produzida na Fase 1a, `Task 6`, aceita `'default' | 'trigger'`).
- Produces: nenhuma interface nova — o componente `TriggerNode` continua com a mesma assinatura `NodeProps`.

- [ ] **Step 1: Importar `NODE_ACCENT` e trocar a fonte da constante `ACCENT`**

Em `src/components/features/flow-editor/nodes/TriggerNode.tsx`, o arquivo hoje começa com:

```typescript
import { Handle, Position, type NodeProps } from '@xyflow/react'
import {
  UserPlus, ArrowsLeftRight, Tag, ChatCircle, ClipboardText,
  UsersThree, MegaphoneSimple, ArrowBendUpLeft, Clock, Play,
} from '@phosphor-icons/react'
import type { TriggerNodeData } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun } from '../FlowRunContext'
import { NodeCard } from './NodeCard'

const ACCENT = '#f59e0b'
```

Troque para:

```typescript
import { Handle, Position, type NodeProps } from '@xyflow/react'
import {
  UserPlus, ArrowsLeftRight, Tag, ChatCircle, ClipboardText,
  UsersThree, MegaphoneSimple, ArrowBendUpLeft, Clock, Play,
} from '@phosphor-icons/react'
import type { TriggerNodeData } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun } from '../FlowRunContext'
import { NodeCard } from './NodeCard'
import { NODE_ACCENT } from '../theme'

const ACCENT = NODE_ACCENT.trigger
```

Nenhum outro uso de `ACCENT` no arquivo muda — todos continuam lendo a mesma constante local, agora vinda do token em vez de um hex duplicado.

- [ ] **Step 2: Passar `shape="trigger"` para o `NodeCard`**

Ainda em `TriggerNode.tsx`, a chamada ao `NodeCard` hoje é:

```typescript
    <NodeCard accentColor={ACCENT} selected={selected} runStatus={runStatus}>
```

Troque para:

```typescript
    <NodeCard accentColor={ACCENT} selected={selected} runStatus={runStatus} shape="trigger">
```

- [ ] **Step 3: Verificação completa**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: PASS em todos os três (83 testes existentes continuam passando; nenhum deles importa `TriggerNode` diretamente).

- [ ] **Step 4: Verificação visual manual**

Run: `npm run dev`. Abra um fluxo com um gatilho no canvas.
Expected: o nó de gatilho agora tem o canto esquerdo bem mais arredondado que o direito (formato "meio-pílula"), mesma cor âmbar de antes.

- [ ] **Step 5: Commit**

```bash
git add src/components/features/flow-editor/nodes/TriggerNode.tsx
git commit -m "feat(fluxos-plus): TriggerNode usa token de tema e formato assimetrico de gatilho"
```

---

## Task 2: ActionNode — mapa de cores por resource vindo do tema

**Files:**
- Modify: `src/components/features/flow-editor/nodes/ActionNode.tsx` (198 linhas após a limpeza da Fase 1a, que já removeu `qualify_ai`/`Lightning`)

**Interfaces:**
- Consumes: `NODE_ACCENT` de `../theme`.
- Produces: nenhuma interface nova.

- [ ] **Step 1: Importar `NODE_ACCENT` e derivar `RESOURCE_ACCENT` dele**

Em `src/components/features/flow-editor/nodes/ActionNode.tsx`, o bloco hoje é:

```typescript
import type { ActionNodeData, ActionResource } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun } from '../FlowRunContext'
import { NodeCard } from './NodeCard'

const RESOURCE_ICONS: Record<ActionResource, React.ElementType> = {
  lead: User,
  tag: Tag,
  group: UsersThree,
  campaign: MegaphoneSimple,
  whatsapp: WhatsappLogo,
  email: Envelope,
  http: Globe,
  ai_agent: Robot,
}

const RESOURCE_LABELS: Record<ActionResource, string> = {
  lead: 'Lead',
  tag: 'Tag',
  group: 'Grupo',
  campaign: 'Campanha',
  whatsapp: 'WhatsApp',
  email: 'Email',
  http: 'HTTP',
  ai_agent: 'Agente de IA',
}

const RESOURCE_ACCENT: Record<ActionResource, string> = {
  lead:     '#3b82f6',
  tag:      '#3b82f6',
  group:    '#3b82f6',
  campaign: '#8b5cf6',
  whatsapp: '#22c55e',
  email:    '#0ea5e9',
  http:     '#06b6d4',
  ai_agent: '#8b5cf6',
}
```

Troque para:

```typescript
import type { ActionNodeData, ActionResource } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun } from '../FlowRunContext'
import { NodeCard } from './NodeCard'
import { NODE_ACCENT } from '../theme'

const RESOURCE_ICONS: Record<ActionResource, React.ElementType> = {
  lead: User,
  tag: Tag,
  group: UsersThree,
  campaign: MegaphoneSimple,
  whatsapp: WhatsappLogo,
  email: Envelope,
  http: Globe,
  ai_agent: Robot,
}

const RESOURCE_LABELS: Record<ActionResource, string> = {
  lead: 'Lead',
  tag: 'Tag',
  group: 'Grupo',
  campaign: 'Campanha',
  whatsapp: 'WhatsApp',
  email: 'Email',
  http: 'HTTP',
  ai_agent: 'Agente de IA',
}

const RESOURCE_ACCENT: Record<ActionResource, string> = NODE_ACCENT
```

`NODE_ACCENT` (de `theme.ts`) tem o tipo `Record<ActionResource | 'trigger' | 'logic_if' | 'logic_switch' | 'logic_delay', string>` — um superconjunto de `Record<ActionResource, string>` com os mesmos valores hex que estavam hardcoded aqui, então a atribuição type-checa sem cast e sem mudar nenhuma cor visualmente.

- [ ] **Step 2: Verificação completa**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: PASS em todos os três.

- [ ] **Step 3: Verificação visual manual**

Run: `npm run dev`. Abra um fluxo com ações de recursos diferentes (Lead, WhatsApp, HTTP).
Expected: as cores de cada resource continuam exatamente as mesmas de antes (é uma consolidação, não uma mudança visual).

- [ ] **Step 4: Commit**

```bash
git add src/components/features/flow-editor/nodes/ActionNode.tsx
git commit -m "feat(fluxos-plus): ActionNode deriva cores de resource do token de tema"
```

---

## Task 3: Nós de lógica (IF, Switch, Delay) — tokens de cor

**Files:**
- Modify: `src/components/features/flow-editor/nodes/IfNode.tsx` (105 linhas)
- Modify: `src/components/features/flow-editor/nodes/SwitchNode.tsx` (115 linhas)
- Modify: `src/components/features/flow-editor/nodes/DelayNode.tsx` (81 linhas)

Os três arquivos recebem exatamente a mesma mudança mecânica (trocar a fonte de uma constante `ACCENT` local), por isso agrupados numa única task.

**Interfaces:**
- Consumes: `NODE_ACCENT` de `../theme`.
- Produces: nenhuma interface nova.

- [ ] **Step 1: `IfNode.tsx`**

O início do arquivo hoje é:

```typescript
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { GitBranch } from '@phosphor-icons/react'
import type { IfNodeData, IfOperator } from '../types'
import { IF_OPERATORS } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun } from '../FlowRunContext'
import { NodeCard } from './NodeCard'

const ACCENT = '#7c3aed'
```

Troque para:

```typescript
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { GitBranch } from '@phosphor-icons/react'
import type { IfNodeData, IfOperator } from '../types'
import { IF_OPERATORS } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun } from '../FlowRunContext'
import { NodeCard } from './NodeCard'
import { NODE_ACCENT } from '../theme'

const ACCENT = NODE_ACCENT.logic_if
```

- [ ] **Step 2: `SwitchNode.tsx`**

O início do arquivo hoje é:

```typescript
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { ArrowsSplit } from '@phosphor-icons/react'
import type { SwitchNodeData } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun } from '../FlowRunContext'
import { NodeCard } from './NodeCard'

const ACCENT = '#7c3aed'
```

Troque para:

```typescript
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { ArrowsSplit } from '@phosphor-icons/react'
import type { SwitchNodeData } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun } from '../FlowRunContext'
import { NodeCard } from './NodeCard'
import { NODE_ACCENT } from '../theme'

const ACCENT = NODE_ACCENT.logic_switch
```

- [ ] **Step 3: `DelayNode.tsx`**

O início do arquivo hoje é:

```typescript
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Timer } from '@phosphor-icons/react'
import type { DelayNodeData } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun } from '../FlowRunContext'
import { NodeCard } from './NodeCard'

const ACCENT = '#64748b'
```

Troque para:

```typescript
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Timer } from '@phosphor-icons/react'
import type { DelayNodeData } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun } from '../FlowRunContext'
import { NodeCard } from './NodeCard'
import { NODE_ACCENT } from '../theme'

const ACCENT = NODE_ACCENT.logic_delay
```

- [ ] **Step 4: Verificação completa**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: PASS em todos os três (as cores `logic_if`/`logic_switch`/`logic_delay` no `theme.ts` já têm os mesmos valores hex hardcoded antes — `#7c3aed` e `#64748b` — então nada muda visualmente).

- [ ] **Step 5: Verificação visual manual**

Run: `npm run dev`. Abra um fluxo com um nó IF, um Switch e um Aguardar (Delay).
Expected: cores idênticas às de antes da mudança.

- [ ] **Step 6: Commit**

```bash
git add src/components/features/flow-editor/nodes/IfNode.tsx src/components/features/flow-editor/nodes/SwitchNode.tsx src/components/features/flow-editor/nodes/DelayNode.tsx
git commit -m "feat(fluxos-plus): nos de logica (IF/Switch/Delay) derivam cor do token de tema"
```

---

## Task 4: Sub-nós de IA — consistência do anel de execução + tokens onde aplicável

**Files:**
- Modify: `src/components/features/flow-editor/nodes/LlmModelNode.tsx` (137 linhas)
- Modify: `src/components/features/flow-editor/nodes/HttpToolNode.tsx` (96 linhas)
- Modify: `src/components/features/flow-editor/nodes/SimpleMemoryNode.tsx` (78 linhas)
- Modify: `src/components/features/flow-editor/nodes/AiAgentNode.tsx` (145 linhas)

Estes 4 sub-nós do Agente de IA (Modelo, Ferramenta HTTP, Memória, e o próprio Agente) ainda usam `nodeRunRing(runStatus)` também para o estado `'running'`, diferente do `NodeCard.tsx` (que na Fase 1a passou a usar a classe `.flow-node-running` — o anel de gradiente girando — só para esse estado, mantendo `nodeRunRing` para os demais). Esta task alinha os 4 sub-nós ao mesmo padrão, e aproveita para trocar os hex hardcoded de `HttpToolNode` e `AiAgentNode` pelos tokens equivalentes (eles já têm o mesmo valor).

**Interfaces:**
- Consumes: `NODE_ACCENT` de `../theme` (para `HttpToolNode`/`AiAgentNode`); classe CSS `.flow-node-running` de `canvas.css` (já importado globalmente, nenhum import necessário nos arquivos — é uma classe global).
- Produces: nenhuma interface nova.

- [ ] **Step 1: `LlmModelNode.tsx` — anel de execução consistente**

O trecho relevante hoje é:

```typescript
      <div
        className={`
          rounded-full flex items-center justify-center
          transition-all duration-200 cursor-default
          ${runStatus
            ? nodeRunRing(runStatus)
            : selected
              ? 'ring-2 ring-blue-400 ring-offset-2 ring-offset-[#0d1117]'
              : 'hover:scale-[1.05] hover:brightness-110'
          }
        `}
```

Troque para:

```typescript
      <div
        className={`
          rounded-full flex items-center justify-center
          transition-all duration-200 cursor-default
          ${runStatus === 'running'
            ? 'flow-node-running'
            : runStatus
              ? nodeRunRing(runStatus)
              : selected
                ? 'ring-2 ring-blue-400 ring-offset-2 ring-offset-[#0d1117]'
                : 'hover:scale-[1.05] hover:brightness-110'
          }
        `}
```

Este nó é circular (`rounded-full`), então o `border-radius: inherit` do `::after` de `.flow-node-running` (definido em `canvas.css`) herda o raio computado do elemento pai normalmente — não precisa de nenhum ajuste adicional. Não há troca de token de cor neste arquivo: as cores são por provedor de IA (`PROVIDER_BG`/`PROVIDER_RING`), não por categoria de node, e não têm equivalente em `theme.ts`.

- [ ] **Step 2: `HttpToolNode.tsx` — anel de execução consistente + token de cor**

O início do arquivo hoje é:

```typescript
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Globe } from '@phosphor-icons/react'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'
import type { HttpToolPayload } from '../types'

const ACCENT = '#06b6d4'
```

Troque para:

```typescript
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Globe } from '@phosphor-icons/react'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'
import type { HttpToolPayload } from '../types'
import { NODE_ACCENT } from '../theme'

const ACCENT = NODE_ACCENT.http
```

O trecho do anel, hoje:

```typescript
export function HttpToolNode({ data, selected, id }: NodeProps) {
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id] ?? null
  const ringClass = runStatus ? nodeRunRing(runStatus) : ''
```

Troque para:

```typescript
export function HttpToolNode({ data, selected, id }: NodeProps) {
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id] ?? null
  const isRunning = runStatus === 'running'
  const ringClass = runStatus && !isRunning ? nodeRunRing(runStatus) : ''
```

E o `className` do container, hoje:

```typescript
    <div
      className={`rounded-xl overflow-hidden ${ringClass}`}
```

Troque para:

```typescript
    <div
      className={`rounded-xl overflow-hidden ${ringClass} ${isRunning ? 'flow-node-running' : ''}`}
```

- [ ] **Step 3: `SimpleMemoryNode.tsx` — anel de execução consistente**

O trecho relevante hoje é:

```typescript
export function SimpleMemoryNode({ data, selected, id }: NodeProps) {
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id] ?? null
  const ringClass = runStatus ? nodeRunRing(runStatus) : ''
```

Troque para:

```typescript
export function SimpleMemoryNode({ data, selected, id }: NodeProps) {
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id] ?? null
  const isRunning = runStatus === 'running'
  const ringClass = runStatus && !isRunning ? nodeRunRing(runStatus) : ''
```

E o `className` do container, hoje:

```typescript
    <div
      className={`rounded-xl overflow-hidden ${ringClass}`}
```

Troque para:

```typescript
    <div
      className={`rounded-xl overflow-hidden ${ringClass} ${isRunning ? 'flow-node-running' : ''}`}
```

Não há token de cor equivalente para "memória" em `theme.ts` — o `ACCENT = '#8b5cf6'` deste arquivo permanece hardcoded (é uma ausência legítima, não um esquecimento).

- [ ] **Step 4: `AiAgentNode.tsx` — anel de execução consistente + token de cor**

O início do arquivo hoje é:

```typescript
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Robot, Brain, Wrench } from '@phosphor-icons/react'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'
import { useFlowEditorCtx } from '../FlowEditorContext'
import type { PortType } from '../FlowEditorContext'
import type { AiAgentPayload } from '../types'

const ACCENT = '#8b5cf6'
```

Troque para:

```typescript
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Robot, Brain, Wrench } from '@phosphor-icons/react'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'
import { useFlowEditorCtx } from '../FlowEditorContext'
import type { PortType } from '../FlowEditorContext'
import type { AiAgentPayload } from '../types'
import { NODE_ACCENT } from '../theme'

const ACCENT = NODE_ACCENT.ai_agent
```

O trecho do anel, hoje:

```typescript
      <div
        className={`
          rounded-xl overflow-hidden
          bg-[#16213e] dark:bg-[#0f172a]
          transition-all duration-150
          ${runStatus
            ? nodeRunRing(runStatus)
            : selected
              ? 'shadow-[0_0_20px_rgba(139,92,246,0.35)]'
              : 'shadow-[0_4px_20px_rgba(0,0,0,0.5)] hover:shadow-[0_6px_28px_rgba(0,0,0,0.6)]'
          }
        `}
```

Troque para:

```typescript
      <div
        className={`
          rounded-xl overflow-hidden
          bg-[#16213e] dark:bg-[#0f172a]
          transition-all duration-150
          ${runStatus === 'running'
            ? 'flow-node-running'
            : runStatus
              ? nodeRunRing(runStatus)
              : selected
                ? 'shadow-[0_0_20px_rgba(139,92,246,0.35)]'
                : 'shadow-[0_4px_20px_rgba(0,0,0,0.5)] hover:shadow-[0_6px_28px_rgba(0,0,0,0.6)]'
          }
        `}
```

- [ ] **Step 5: Verificação completa**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: PASS em todos os três.

- [ ] **Step 6: Verificação visual manual**

Run: `npm run dev`. Monte um fluxo com um Agente de IA + Modelo + Memória + Ferramenta HTTP conectados, execute manualmente o fluxo.
Expected: durante a execução, os 4 sub-nós mostram o anel de gradiente girando (igual ao resto do canvas) em vez do anel estático antigo; cores de destaque inalteradas.

- [ ] **Step 7: Commit**

```bash
git add src/components/features/flow-editor/nodes/LlmModelNode.tsx src/components/features/flow-editor/nodes/HttpToolNode.tsx src/components/features/flow-editor/nodes/SimpleMemoryNode.tsx src/components/features/flow-editor/nodes/AiAgentNode.tsx
git commit -m "feat(fluxos-plus): sub-nos de IA usam o anel de execucao girando (canvas.css)"
```

---

## Task 5: PortNodeSelectorPanel — cor da ferramenta HTTP vinda do token

**Files:**
- Modify: `src/components/features/flow-editor/PortNodeSelectorPanel.tsx` (112 linhas após a limpeza da Fase 1a, que já removeu as opções "Em breve")

**Interfaces:**
- Consumes: `NODE_ACCENT` de `./theme` (note: este arquivo está em `flow-editor/`, não em `flow-editor/nodes/`, então o import é `./theme`, não `../theme`).
- Produces: nenhuma interface nova.

- [ ] **Step 1: Importar `NODE_ACCENT` e trocar o hex hardcoded do ícone da ferramenta HTTP**

O início do arquivo hoje é:

```typescript
import { X, Globe, Brain } from '@phosphor-icons/react'
import { ProviderIcon } from './ProviderIcon'
import { AI_PROVIDERS } from './ai-providers'
import type { PortType } from './FlowEditorContext'
```

Troque para:

```typescript
import { X, Globe, Brain } from '@phosphor-icons/react'
import { ProviderIcon } from './ProviderIcon'
import { AI_PROVIDERS } from './ai-providers'
import type { PortType } from './FlowEditorContext'
import { NODE_ACCENT } from './theme'
```

O ícone da ferramenta HTTP hoje é renderizado assim (dentro do `{portType === 'tools' && (...)}`):

```typescript
                  <div className="w-10 h-10 rounded-full shrink-0 flex items-center justify-center bg-slate-900 border border-cyan-700/40">
                    <Globe size={20} color="#06b6d4" weight="bold" />
                  </div>
```

Troque para:

```typescript
                  <div className="w-10 h-10 rounded-full shrink-0 flex items-center justify-center bg-slate-900 border border-cyan-700/40">
                    <Globe size={20} color={NODE_ACCENT.http} weight="bold" />
                  </div>
```

(A classe Tailwind `border-cyan-700/40` permanece — é uma classe utilitária estática, não uma variável JS, e já corresponde visualmente ao mesmo tom cyan de `NODE_ACCENT.http`; não há ganho em convertê-la.)

- [ ] **Step 2: Verificação completa**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: PASS em todos os três (o valor de `NODE_ACCENT.http` é exatamente `'#06b6d4'`, idêntico ao hex substituído — sem mudança visual).

- [ ] **Step 3: Verificação visual manual**

Run: `npm run dev`. Abra o seletor de ferramentas de um nó Agente de IA (clique no "+" da porta "Ferramentas").
Expected: ícone do HTTP Request continua na mesma cor cyan de antes.

- [ ] **Step 4: Commit**

```bash
git add src/components/features/flow-editor/PortNodeSelectorPanel.tsx
git commit -m "feat(fluxos-plus): PortNodeSelectorPanel deriva cor da ferramenta HTTP do token de tema"
```

---

## Verificação final da Fase 1b

- [ ] **Step 1: Suíte completa**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: PASS em tudo — nenhuma regressão nas 5 tasks.

- [ ] **Step 2: Fumaça manual completa**

Run: `npm run dev`. Percorra: abrir um fluxo com um exemplar de cada tipo de nó (gatilho, ação, IF, switch, delay, agente de IA com modelo/memória/ferramenta conectados) → confirmar que as cores continuam as mesmas de antes em todos → confirmar o formato assimétrico do gatilho → executar manualmente o fluxo e confirmar que TODOS os nós (incluindo os 4 sub-nós de IA) mostram o mesmo anel de gradiente girando durante a execução, não mais o anel estático antigo nos sub-nós.

Após essa verificação, a Fase 1b está completa. Próxima fase do spec: Fase 2 (UX de edição — undo/redo, copy/paste, validação visual, inserir nó na conexão).
