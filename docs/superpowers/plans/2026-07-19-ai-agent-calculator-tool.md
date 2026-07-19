# Ferramenta Calculadora (Agente de IA) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O usuário pode conectar uma ferramenta "Calculadora" na porta "tools" de um Agente de IA; a IA chama essa ferramenta com uma expressão matemática e recebe o resultado calculado, sem risco de execução de código arbitrário.

**Architecture:** Generaliza o pipeline de ferramentas do agente (hoje assume que toda ferramenta é `HttpToolNode`) para uma união discriminada por `type`, adiciona `calculator_tool` como segundo membro dessa união, com um parser matemático seguro escrito à mão (sem `eval`/lib externa).

**Tech Stack:** Deno (Edge Function `supabase/functions/flow-processor`), React + TypeScript (frontend `src/components/features/flow-editor`).

## Global Constraints

- Zero `eval`/`Function()`/lib externa no parser matemático — só dígitos, `.`, `+-*/^()`, espaço são aceitos; qualquer outro caractere é erro.
- `http_tool` continua funcionando exatamente como hoje — zero regressão nos 3 providers (OpenAI/Anthropic/Gemini).
- `calculator_tool` não recebe `alias` nem participa do sistema de tokens `{no:alias.campo}` (mesmo tratamento de `http_tool`/`llm_model`/`simple_memory`).
- Sem painel de configuração dedicado para `calculator_tool` — nome/descrição fixos.
- Deploy do `flow-processor` é manual via SSH; deploy do frontend é `git push` + "Implantar" no Easypanel — última tarefa é um roteiro guiado.
- `npm run build` é a checagem de tipo autoritativa do frontend.

---

### Task 1: Backend — parser matemático seguro + `CalculatorToolNode`

**Files:**
- Modify: `supabase/functions/flow-processor/ai-agent-handler.ts` (adicionar ao final do arquivo, ou logo após a seção "HTTP Tool types")
- Create: `supabase/functions/flow-processor/mathEval.test.ts`

**Interfaces:**
- Produces: `evaluateMathExpression(expr: string): number` (lança `Error` em expressão inválida) e `executeCalculatorTool(tool: CalculatorToolNode, toolArgs: Record<string, unknown>): Promise<string>` — consumidos pela Task 2 (dispatch) e reaproveitáveis isoladamente.
- Consumes: nada de tarefas anteriores.

- [ ] **Step 1: Escrever os testes do parser (RED)**

Crie `supabase/functions/flow-processor/mathEval.test.ts`:

```ts
import { assertEquals, assertThrows } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { evaluateMathExpression } from './ai-agent-handler.ts'

Deno.test('evaluateMathExpression - aritmética básica', () => {
  assertEquals(evaluateMathExpression('2 + 2'), 4)
  assertEquals(evaluateMathExpression('10 - 3'), 7)
  assertEquals(evaluateMathExpression('4 * 5'), 20)
  assertEquals(evaluateMathExpression('10 / 4'), 2.5)
})

Deno.test('evaluateMathExpression - precedência de operadores', () => {
  assertEquals(evaluateMathExpression('2 + 3 * 4'), 14)
  assertEquals(evaluateMathExpression('(2 + 3) * 4'), 20)
  assertEquals(evaluateMathExpression('2 * 3 ^ 2'), 18)
  assertEquals(evaluateMathExpression('2 ^ 3 ^ 2'), 512) // ^ associa à direita: 2^(3^2) = 2^9
})

Deno.test('evaluateMathExpression - parênteses aninhados', () => {
  assertEquals(evaluateMathExpression('((2 + 3) * (4 - 1)) / 3'), 5)
})

Deno.test('evaluateMathExpression - unário menos', () => {
  assertEquals(evaluateMathExpression('-5 + 3'), -2)
  assertEquals(evaluateMathExpression('-(2 + 3)'), -5)
  assertEquals(evaluateMathExpression('3 * -2'), -6)
})

Deno.test('evaluateMathExpression - percentual de uso real (15% de 340 + 23.90)', () => {
  assertEquals(evaluateMathExpression('340 * 0.15 + 23.90'), 74.9)
})

Deno.test('evaluateMathExpression - divisão por zero lança erro', () => {
  assertThrows(() => evaluateMathExpression('5 / 0'), Error)
})

Deno.test('evaluateMathExpression - parênteses desbalanceados lança erro', () => {
  assertThrows(() => evaluateMathExpression('(2 + 3'), Error)
  assertThrows(() => evaluateMathExpression('2 + 3)'), Error)
})

Deno.test('evaluateMathExpression - caractere não permitido lança erro', () => {
  assertThrows(() => evaluateMathExpression('2 + a'), Error)
  assertThrows(() => evaluateMathExpression('alert(1)'), Error)
  assertThrows(() => evaluateMathExpression('2; console.log(1)'), Error)
})

Deno.test('evaluateMathExpression - expressão vazia lança erro', () => {
  assertThrows(() => evaluateMathExpression(''), Error)
  assertThrows(() => evaluateMathExpression('   '), Error)
})
```

- [ ] **Step 2: Rodar e confirmar falha**

Run: `deno test --allow-none supabase/functions/flow-processor/mathEval.test.ts` (se `--allow-none` não existir na versão instalada do Deno, use `deno test supabase/functions/flow-processor/mathEval.test.ts` sem essa flag — já observado nesta sessão que a flag mudou de nome em versões recentes)
Expected: FAIL — `evaluateMathExpression` não existe/não é exportada ainda.

- [ ] **Step 3: Implementar o parser e `executeCalculatorTool`**

Adicione ao final de `supabase/functions/flow-processor/ai-agent-handler.ts`:

```ts
// ============================================================
// Calculator Tool — parser matemático seguro (sem eval/Function/lib externa)
// ============================================================

export type CalculatorToolPayload = {
  tool_name?: string
  tool_description?: string
}

export type CalculatorToolNode = {
  id: string
  type: 'calculator_tool'
  payload: CalculatorToolPayload
}

type Token = { kind: 'num' | 'op' | 'lparen' | 'rparen'; value: string }

const MATH_ALLOWED_CHARS = /^[0-9+\-*/^().\s]+$/

function tokenizeMathExpression(expr: string): Token[] {
  if (!MATH_ALLOWED_CHARS.test(expr)) {
    throw new Error('Expressão contém caracteres não permitidos — só dígitos e + - * / ^ ( ) são aceitos')
  }
  const tokens: Token[] = []
  let i = 0
  while (i < expr.length) {
    const c = expr[i]
    if (/\s/.test(c)) { i++; continue }
    if (/[0-9.]/.test(c)) {
      let numStr = ''
      while (i < expr.length && /[0-9.]/.test(expr[i])) { numStr += expr[i]; i++ }
      if ((numStr.match(/\./g) ?? []).length > 1) throw new Error(`Número malformado: "${numStr}"`)
      tokens.push({ kind: 'num', value: numStr })
      continue
    }
    if (c === '(') { tokens.push({ kind: 'lparen', value: c }); i++; continue }
    if (c === ')') { tokens.push({ kind: 'rparen', value: c }); i++; continue }
    if ('+-*/^'.includes(c)) { tokens.push({ kind: 'op', value: c }); i++; continue }
    throw new Error(`Caractere inesperado: "${c}"`)
  }
  if (tokens.length === 0) throw new Error('Expressão vazia')
  return tokens
}

// Recursive-descent parser. Gramática (precedência crescente):
//   expr   := term (('+' | '-') term)*
//   term   := power (('*' | '/') power)*
//   power  := unary ('^' power)?        -- associa à direita
//   unary  := '-' unary | primary
//   primary := NUMBER | '(' expr ')'
function parseMathTokens(tokens: Token[]): number {
  let pos = 0

  function peek(): Token | undefined { return tokens[pos] }
  function consume(): Token {
    const t = tokens[pos]
    if (!t) throw new Error('Expressão incompleta')
    pos++
    return t
  }

  function parseExpr(): number {
    let value = parseTerm()
    while (peek() && peek()!.kind === 'op' && (peek()!.value === '+' || peek()!.value === '-')) {
      const op = consume().value
      const rhs = parseTerm()
      value = op === '+' ? value + rhs : value - rhs
    }
    return value
  }

  function parseTerm(): number {
    let value = parsePower()
    while (peek() && peek()!.kind === 'op' && (peek()!.value === '*' || peek()!.value === '/')) {
      const op = consume().value
      const rhs = parsePower()
      if (op === '/') {
        if (rhs === 0) throw new Error('Divisão por zero')
        value = value / rhs
      } else {
        value = value * rhs
      }
    }
    return value
  }

  function parsePower(): number {
    const base = parseUnary()
    if (peek() && peek()!.kind === 'op' && peek()!.value === '^') {
      consume()
      const exponent = parsePower() // associa à direita: recursão, não loop
      return Math.pow(base, exponent)
    }
    return base
  }

  function parseUnary(): number {
    if (peek() && peek()!.kind === 'op' && peek()!.value === '-') {
      consume()
      return -parseUnary()
    }
    return parsePrimary()
  }

  function parsePrimary(): number {
    const t = peek()
    if (!t) throw new Error('Expressão incompleta')
    if (t.kind === 'num') {
      consume()
      return parseFloat(t.value)
    }
    if (t.kind === 'lparen') {
      consume()
      const value = parseExpr()
      const closing = peek()
      if (!closing || closing.kind !== 'rparen') throw new Error('Parênteses desbalanceados')
      consume()
      return value
    }
    throw new Error(`Token inesperado: "${t.value}"`)
  }

  const result = parseExpr()
  if (pos < tokens.length) throw new Error(`Token inesperado após o fim da expressão: "${tokens[pos].value}"`)
  return result
}

export function evaluateMathExpression(expr: string): number {
  const tokens = tokenizeMathExpression(expr)
  return parseMathTokens(tokens)
}

export async function executeCalculatorTool(
  _tool: CalculatorToolNode,
  toolArgs: Record<string, unknown>,
): Promise<string> {
  const expression = String(toolArgs.expression ?? '')
  try {
    const result = evaluateMathExpression(expression)
    return JSON.stringify({ result })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return JSON.stringify({ error: msg })
  }
}
```

Nota: `executeCalculatorTool` é `async` (retorna `Promise<string>`) só para manter a mesma assinatura de `executeHttpTool` — o cálculo em si é síncrono, não há nenhuma chamada de I/O real.

- [ ] **Step 4: Rodar e confirmar sucesso**

Run: `deno test supabase/functions/flow-processor/mathEval.test.ts`
Expected: `ok | 9 passed | 0 failed`

- [ ] **Step 5: Verificar tipos**

Run: `deno check supabase/functions/flow-processor/ai-agent-handler.ts`
Expected: nenhum erro novo introduzido (compare a contagem de erros pré-existentes antes/depois via `git stash`/`git stash pop`, mesmo procedimento já usado em tarefas anteriores deste projeto).

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/flow-processor/ai-agent-handler.ts supabase/functions/flow-processor/mathEval.test.ts
git commit -m "feat(ai-agent): parser matematico seguro e CalculatorToolNode"
```

---

### Task 2: Backend — generalizar `HttpToolNode` para união `ToolNode` e rotear os 3 dispatches

**Files:**
- Modify: `supabase/functions/flow-processor/ai-agent-handler.ts` (tipos, `toolName`/`toolDesc`, os 3 `build*Tools`, os 3 pontos de dispatch, assinatura de `callAiProvider`)
- Modify: `supabase/functions/flow-processor/index.ts` (~linha 1047-1054, filtro de `toolNodes`)

**Interfaces:**
- Consumes: `CalculatorToolNode`, `evaluateMathExpression`, `executeCalculatorTool` (Task 1).
- Produces: `ToolNode = HttpToolNode | CalculatorToolNode` — não consumida por nenhuma tarefa futura além da Task 3 (frontend, que usa os tipos de `types.ts`, não os deste arquivo diretamente).

- [ ] **Step 1: Adicionar o discriminante `type` a `HttpToolNode`**

Em `ai-agent-handler.ts`, troque:

```ts
export type HttpToolNode = {
  id: string
  payload: HttpToolPayload
}
```

por:

```ts
export type HttpToolNode = {
  id: string
  type: 'http_tool'
  payload: HttpToolPayload
}

export type ToolNode = HttpToolNode | CalculatorToolNode
```

(A linha `export type ToolNode = ...` deve vir DEPOIS da definição de `CalculatorToolNode` da Task 1 no arquivo — se `CalculatorToolNode` estiver mais abaixo no arquivo, mova esta declaração de `ToolNode` para logo após ela, ou adicione um `export type ToolNode = HttpToolNode | CalculatorToolNode` junto da seção "Calculator Tool" da Task 1 em vez daqui — o importante é que `ToolNode` exista uma única vez, referenciando ambos os tipos já definidos antes dela no arquivo.)

- [ ] **Step 2: Generalizar `toolName`/`toolDesc`/`assertUniqueToolNames`/`buildToolAwareSystemPrompt` para `ToolNode[]`**

Troque as 4 assinaturas (mantendo o corpo de cada função igual, só o tipo do parâmetro muda):

```ts
function toolName(t: ToolNode): string {
```

```ts
function toolDesc(t: ToolNode): string {
  if (t.payload.tool_description) return sanitizeToolText(t.payload.tool_description)
  if (t.type === 'calculator_tool') return 'Calculadora — avalia expressões matemáticas'
  return `Ferramenta HTTP ${(t as HttpToolNode).payload.method ?? 'GET'}`
}
```

```ts
function assertUniqueToolNames(toolNodes: ToolNode[]): void {
```

```ts
function buildToolAwareSystemPrompt(systemPrompt: string, toolNodes: ToolNode[]): string {
```

- [ ] **Step 3: Adicionar schemas fixos do calculator e generalizar os 3 builders**

Logo após as constantes `TOOL_PARAMETERS_OPENAI`/`_ANTHROPIC`/`_GEMINI` já existentes, adicione:

```ts
const CALCULATOR_PARAMETERS_OPENAI = {
  type: 'object' as const,
  properties: {
    expression: { type: 'string', description: 'Expressão matemática usando apenas dígitos e os operadores + - * / ^ ( ). Ex: "340 * 0.15 + 23.9"' },
  },
  required: ['expression'],
}

const CALCULATOR_PARAMETERS_ANTHROPIC = {
  type: 'object' as const,
  properties: {
    expression: { type: 'string', description: 'Expressão matemática usando apenas dígitos e os operadores + - * / ^ ( ). Ex: "340 * 0.15 + 23.9"' },
  },
  required: ['expression'],
}

const CALCULATOR_PARAMETERS_GEMINI = {
  type: 'OBJECT' as const,
  properties: {
    expression: { type: 'STRING', description: 'Expressão matemática usando apenas dígitos e os operadores + - * / ^ ( ). Ex: "340 * 0.15 + 23.9"' },
  },
  required: ['expression'],
}
```

Troque os 3 builders:

```ts
function buildOpenAiTools(toolNodes: ToolNode[]): OpenAiTool[] {
  return toolNodes.map(t => ({
    type: 'function',
    function: {
      name: toolName(t),
      description: toolDesc(t),
      parameters: t.type === 'calculator_tool' ? CALCULATOR_PARAMETERS_OPENAI : TOOL_PARAMETERS_OPENAI,
    },
  }))
}

function buildAnthropicTools(toolNodes: ToolNode[]): AnthropicTool[] {
  return toolNodes.map(t => ({
    name: toolName(t),
    description: toolDesc(t),
    input_schema: t.type === 'calculator_tool' ? CALCULATOR_PARAMETERS_ANTHROPIC : TOOL_PARAMETERS_ANTHROPIC,
  }))
}

function buildGeminiTools(toolNodes: ToolNode[]): GeminiTool[] {
  return [{
    function_declarations: toolNodes.map(t => ({
      name: toolName(t),
      description: toolDesc(t),
      parameters: t.type === 'calculator_tool' ? CALCULATOR_PARAMETERS_GEMINI : TOOL_PARAMETERS_GEMINI,
    })),
  }]
}
```

- [ ] **Step 4: Generalizar `callAiProvider`'s `toolNodes` param**

Troque a linha (dentro do bloco de opções de `callAiProvider`):

```ts
  toolNodes?: HttpToolNode[]
```

por:

```ts
  toolNodes?: ToolNode[]
```

- [ ] **Step 5: Rotear os 3 pontos de dispatch por `type`**

**OpenAI** (dentro do loop `for (const tc of choice.message.tool_calls)`), troque:

```ts
        const matchedTool = toolNodes!.find(t => toolName(t) === tc.function.name)
        const toolResult = matchedTool
          ? await executeHttpTool(matchedTool, args)
          : JSON.stringify({ error: `Ferramenta '${tc.function.name}' não encontrada` })
```

por:

```ts
        const matchedTool = toolNodes!.find(t => toolName(t) === tc.function.name)
        const toolResult = matchedTool
          ? matchedTool.type === 'calculator_tool'
            ? await executeCalculatorTool(matchedTool, args)
            : await executeHttpTool(matchedTool, args)
          : JSON.stringify({ error: `Ferramenta '${tc.function.name}' não encontrada` })
```

**Anthropic** (dentro de `toolUseBlocks.map(async (tuBlock) => {...})`), troque:

```ts
          const matchedTool = toolNodes!.find(t => toolName(t) === tuBlock.name)
          const toolResult = matchedTool
            ? await executeHttpTool(matchedTool, args)
            : JSON.stringify({ error: `Ferramenta '${tuBlock.name!}' não encontrada` })
```

por:

```ts
          const matchedTool = toolNodes!.find(t => toolName(t) === tuBlock.name)
          const toolResult = matchedTool
            ? matchedTool.type === 'calculator_tool'
              ? await executeCalculatorTool(matchedTool, args)
              : await executeHttpTool(matchedTool, args)
            : JSON.stringify({ error: `Ferramenta '${tuBlock.name!}' não encontrada` })
```

**Gemini** (dentro de `fcParts.map(async (part) => {...})`), troque:

```ts
          const matchedTool = toolNodes!.find(t => toolName(t) === fc.name)
          const toolResult = matchedTool
            ? await executeHttpTool(matchedTool, fc.args ?? {})
            : JSON.stringify({ error: `Ferramenta '${fc.name}' não encontrada` })
```

por:

```ts
          const matchedTool = toolNodes!.find(t => toolName(t) === fc.name)
          const toolResult = matchedTool
            ? matchedTool.type === 'calculator_tool'
              ? await executeCalculatorTool(matchedTool, fc.args ?? {})
              : await executeHttpTool(matchedTool, fc.args ?? {})
            : JSON.stringify({ error: `Ferramenta '${fc.name}' não encontrada` })
```

- [ ] **Step 6: Ampliar o filtro de `toolNodes` em `index.ts`**

Localize (por conteúdo — a linha pode ter deslocado) o bloco:

```ts
    // Find connected http_tool nodes via edges (targetHandle === 'tools')
    const toolEdges = edges.filter(
      (e: FlowEdge) => e.target === node.id && e.targetHandle === 'tools'
    )
    const toolNodes = toolEdges
      .map((e: FlowEdge) => nodes.find((n: FlowNode) => n.id === e.source && n.type === 'http_tool'))
      .filter(Boolean)
      .map((n: FlowNode) => ({ id: n.id, payload: (n.data?.payload ?? {}) as Record<string, unknown> }))
```

Troque por:

```ts
    // Find connected tool nodes via edges (targetHandle === 'tools') — http_tool ou calculator_tool
    const toolEdges = edges.filter(
      (e: FlowEdge) => e.target === node.id && e.targetHandle === 'tools'
    )
    const toolNodes = toolEdges
      .map((e: FlowEdge) => nodes.find((n: FlowNode) => n.id === e.source && (n.type === 'http_tool' || n.type === 'calculator_tool')))
      .filter(Boolean)
      .map((n: FlowNode) => ({ id: n.id, type: n.type as 'http_tool' | 'calculator_tool', payload: (n.data?.payload ?? {}) as Record<string, unknown> }))
```

- [ ] **Step 7: Rodar os testes e verificar tipos**

Run: `deno test supabase/functions/flow-processor/mathEval.test.ts`
Expected: `ok | 9 passed | 0 failed`

Run: `deno check supabase/functions/flow-processor/ai-agent-handler.ts supabase/functions/flow-processor/index.ts`
Expected: nenhum erro novo (compare contagem antes/depois via `git stash`).

- [ ] **Step 8: Commit**

```bash
git add supabase/functions/flow-processor/ai-agent-handler.ts supabase/functions/flow-processor/index.ts
git commit -m "feat(ai-agent): generalizar ferramentas para uniao de tipos, rotear calculator_tool"
```

---

### Task 3: Frontend — nó visual, seletor de ferramenta, wiring

**Files:**
- Modify: `src/components/features/flow-editor/types.ts`
- Create: `src/components/features/flow-editor/nodes/CalculatorToolNode.tsx`
- Modify: `src/components/features/flow-editor/PortNodeSelectorPanel.tsx`
- Modify: `src/components/features/flow-editor/FlowEditor.tsx` (`NODE_TYPES`, `handlePortNodeSelect`)

**Interfaces:**
- Consumes: nenhuma interface de tarefas anteriores (o frontend não importa nada de `ai-agent-handler.ts`/`index.ts` — comunicação é só via o payload JSON salvo em `nodes`).
- Produces: nenhuma interface nova consumida por outra tarefa — último componente da cadeia.

- [ ] **Step 1: Adicionar o tipo `calculator_tool` em `types.ts`**

Leia `src/components/features/flow-editor/types.ts` e localize a definição de `FlowNodeType` (union de strings) e de `HttpToolNodeData`/`HttpToolPayload` para replicar o mesmo padrão. Adicione `'calculator_tool'` ao union de `FlowNodeType`, e adicione:

```ts
export type CalculatorToolPayload = {
  tool_name?: string
  tool_description?: string
}

export type CalculatorToolNodeData = {
  label: string
  payload: CalculatorToolPayload
}
```

(Siga exatamente o mesmo padrão estrutural de `HttpToolNodeData`/`HttpToolPayload` já existentes no arquivo — mesma posição relativa, mesmo estilo de exportação.)

- [ ] **Step 2: Criar `CalculatorToolNode.tsx`**

Crie `src/components/features/flow-editor/nodes/CalculatorToolNode.tsx`:

```tsx
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Calculator } from '@phosphor-icons/react'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'
import type { CalculatorToolPayload } from '../types'

const ACCENT = '#eab308'

export function CalculatorToolNode({ data, selected, id }: NodeProps) {
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id] ?? null
  const isRunning = runStatus === 'running'
  const ringClass = runStatus && !isRunning ? nodeRunRing(runStatus) : ''

  const payload = ((data as Record<string, unknown>).payload ?? {}) as CalculatorToolPayload
  const toolName = payload.tool_name ?? ((data as Record<string, unknown>).label as string | undefined) ?? 'Calculadora'

  return (
    <div
      className={`rounded-xl ${ringClass} ${isRunning ? 'flow-node-running' : ''}`}
      style={{ minWidth: 140, maxWidth: 180 }}
    >
      <div
        className="rounded-xl overflow-hidden"
        style={{
          background: '#0a1628',
          border: selected
            ? `2px solid ${ACCENT}`
            : `1px solid rgba(234,179,8,0.25)`,
          boxShadow: selected
            ? `0 0 0 1px ${ACCENT}33, 0 8px 24px rgba(0,0,0,0.5)`
            : '0 4px 16px rgba(0,0,0,0.35)',
        }}
      >
        <Handle
          type="source"
          position={Position.Top}
          id="tool-out"
          style={{
            top: -5,
            width: 10,
            height: 10,
            background: ACCENT,
            border: '2px solid #1e293b',
            boxShadow: `0 0 6px ${ACCENT}80`,
          }}
        />

        <div className="flex items-center gap-2 px-3 pt-3 pb-2">
          <div
            className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
            style={{
              background: 'rgba(234,179,8,0.12)',
              border: '1px solid rgba(234,179,8,0.25)',
            }}
          >
            <Calculator size={14} color={ACCENT} weight="bold" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[9px] font-medium uppercase tracking-wider" style={{ color: 'rgba(234,179,8,0.6)' }}>
              Ferramenta
            </div>
            <div className="text-[11px] font-semibold text-white truncate">{toolName}</div>
          </div>
        </div>

        <div className="px-3 pb-3">
          <span className="text-[10px] text-slate-400">Aritmética básica</span>
        </div>
      </div>
    </div>
  )
}
```

- [ ] **Step 3: Adicionar a opção "Calculadora" em `PortNodeSelectorPanel.tsx`**

Adicione `Calculator` ao import de `@phosphor-icons/react` no topo do arquivo:

```ts
import { X, Globe, Brain, Calculator } from '@phosphor-icons/react'
```

Troque:

```ts
const TOOLS_AVAILABLE: Array<{ id: string; label: string; description: string }> = [
  { id: 'http', label: 'HTTP Request', description: 'Requisição HTTP externa' },
]
```

por:

```ts
const TOOLS_AVAILABLE: Array<{ id: string; label: string; description: string }> = [
  { id: 'http', label: 'HTTP Request', description: 'Requisição HTTP externa' },
  { id: 'calculator', label: 'Calculadora', description: 'Avalia expressões matemáticas (+ − × ÷)' },
]

const TOOL_ICON: Record<string, React.ElementType> = { http: Globe, calculator: Calculator }
const TOOL_ACCENT: Record<string, string> = { http: NODE_ACCENT.http, calculator: '#eab308' }
```

Localize o bloco de render `{portType === 'tools' && (...)}`, que hoje usa `<Globe size={20} color={NODE_ACCENT.http} weight="bold" />` fixo para todas as ferramentas da lista — troque por um lookup dinâmico por `tool.id`:

```tsx
{portType === 'tools' && (
  <div className="space-y-2">
    {TOOLS_AVAILABLE.map((tool) => {
      const Icon = TOOL_ICON[tool.id] ?? Globe
      const accent = TOOL_ACCENT[tool.id] ?? NODE_ACCENT.http
      return (
        <button
          key={tool.id}
          className="w-full flex items-center gap-3 p-3 rounded-xl bg-slate-800/60 border border-cyan-700/40 hover:border-cyan-500/60 hover:bg-slate-800 transition-all text-left"
          onClick={() => onSelect(tool.id)}
        >
          <div className="w-10 h-10 rounded-full shrink-0 flex items-center justify-center bg-slate-900 border border-cyan-700/40">
            <Icon size={20} color={accent} weight="bold" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-medium text-white truncate">{tool.label}</p>
            <p className="text-[10px] text-slate-400 truncate">{tool.description}</p>
          </div>
        </button>
      )
    })}
  </div>
)}
```

(Leia o arquivo antes de editar para confirmar a estrutura exata do bloco atual — ele pode ter atributos/classes levemente diferentes do mostrado aqui; troque só o `.map` interno mantendo o `<div className="space-y-2">` externo.)

- [ ] **Step 4: Wire em `FlowEditor.tsx`**

Importe o novo componente junto aos outros imports de `./nodes/`:

```ts
import { CalculatorToolNode } from './nodes/CalculatorToolNode'
```

Adicione `calculator_tool: CalculatorToolNode` em `NODE_TYPES`, logo ao lado de `http_tool: HttpToolNode`:

```ts
  http_tool: HttpToolNode,
  calculator_tool: CalculatorToolNode,
```

Em `handlePortNodeSelect`, adicione um branch para `provider === 'calculator'` logo após o branch existente `if (portType === 'tools' && provider === 'http') { ... }`:

```ts
    } else if (portType === 'tools' && provider === 'calculator') {
      newNodeType = 'calculator_tool'
      newNodeData = {
        label: 'Calculadora',
        payload: {
          tool_name: 'calculadora',
          tool_description: 'Avalia expressões matemáticas básicas (+ − × ÷ e parênteses)',
        },
      }
      edgeSourceHandle = 'tool-out'
      edgeColor = '#eab308'
```

(Este `else if` entra ENTRE o branch `http` existente e o branch `simple_memory` existente — a estrutura final deve ser `if (http) {...} else if (calculator) {...} else if (simple_memory) {...} else {...(llm_model)}`.)

- [ ] **Step 5: Confirmar que `calculator_tool` fica fora de `ALIAS_ELIGIBLE_TYPES`**

Leia `src/components/features/flow-editor/nodeDefaults.ts` e confirme que `ALIAS_ELIGIBLE_TYPES` (`new Set(['action', 'logic_if', 'logic_switch', 'logic_delay', 'ai_agent'])`) já não inclui `calculator_tool` — não precisa editar nada, é só uma confirmação (mesmo tratamento que `http_tool`/`llm_model`/`simple_memory` já recebem, nenhum deles está nesse Set).

- [ ] **Step 6: Rodar build+testes**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: tudo verde (mesmos 139 testes reais + suítes Deno-only pré-existentes já documentadas e não relacionadas).

- [ ] **Step 7: Commit**

```bash
git add src/components/features/flow-editor/types.ts src/components/features/flow-editor/nodes/CalculatorToolNode.tsx src/components/features/flow-editor/PortNodeSelectorPanel.tsx src/components/features/flow-editor/FlowEditor.tsx
git commit -m "feat(fluxos-plus): no Calculadora como ferramenta do agente de IA"
```

---

### Task 4: Deploy manual guiado

**Files:** nenhum (tarefa operacional).

- [ ] **Step 1: Deploy do backend**

Copiar `supabase/functions/flow-processor/index.ts` e `ai-agent-handler.ts` atualizados pro servidor via SFTP (mesmo procedimento já usado nesta sessão), reiniciar o container `functions` com o comando dos 3 arquivos compose, confirmar `docker inspect ... Status` = `running`, grep nos logs por `flow-processor`/erros de import (esperado: nenhum), smoke test via HTTPS público sem JWT (esperado: `401 Unauthorized` estruturado).

- [ ] **Step 2: Deploy do frontend**

`git push origin main`, depois clicar "Implantar" no serviço `dizpara-front` do Easypanel — confirmar no log de build que termina com `### Success` e que `https://dizpara.com/` responde 200.

- [ ] **Step 3: Teste manual funcional**

Pedir ao usuário (ou, se uma sessão de browser autenticada estiver disponível, fazer diretamente): abrir um Agente de IA num fluxo, conectar uma "Calculadora" na porta de ferramentas, perguntar algo que exija cálculo (ex: "quanto é 15% de 340 mais 23,90 de frete") e confirmar que a IA chama a ferramenta e responde com o valor certo (74.9).

- [ ] **Step 4: Atualizar o ledger**

Registrar em `.superpowers/sdd/progress.md` a conclusão da ferramenta Calculadora — primeira de uma série (Wikipedia, Base de Conhecimento, MCP ficam para specs/planos futuros).
