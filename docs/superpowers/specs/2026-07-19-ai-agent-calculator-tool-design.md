# Ferramenta "Calculadora" para o Agente de IA — Design

## Contexto

O Agente de IA do Fluxos Plus (`ai_agent` node) já suporta ferramentas conectadas na porta "tools" — hoje só existe `http_tool` (requisição HTTP externa). O usuário quer expandir o catálogo de ferramentas, no estilo n8n, começando pela mais simples: uma calculadora (avaliação de expressão matemática básica). Este é o primeiro de uma série de sub-projetos (próximos: Wikipedia, Base de Conhecimento via Supabase, MCP com handshake completo) — cada um com seu próprio spec/plano.

**Fora de escopo deste spec**: Wikipedia, Base de Conhecimento, MCP — cada um decompõe em spec próprio quando chegar sua vez.

## Estado atual (mapa)

- `supabase/functions/flow-processor/ai-agent-handler.ts`: define `HttpToolNode`, `executeHttpTool` (o único executor de ferramenta hoje), `toolName`/`toolDesc` (sanitização de nome/descrição), `buildOpenAiTools`/`buildAnthropicTools`/`buildGeminiTools` (um schema fixo — `{body, query_params}` — por provider, igual pra todo `http_tool`), e 3 pontos de dispatch (um por provider, dentro do loop de function-calling) que casam `tool_name` retornado pela IA com o nó via `toolNodes.find(t => toolName(t) === nome)` e chamam `executeHttpTool(matchedTool, args)`.
- `supabase/functions/flow-processor/index.ts` (~linha 1047-1054): monta `toolNodes` filtrando as edges que chegam na porta `tools` do agente, aceitando hoje só `n.type === 'http_tool'`.
- Frontend: `PortNodeSelectorPanel.tsx` tem `TOOLS_AVAILABLE = [{id: 'http', label: 'HTTP Request', ...}]` (a modal "Selecionar Ferramenta" do screenshot do usuário); `FlowEditor.tsx`'s `handlePortNodeSelect` cria o nó `http_tool` quando o usuário escolhe essa opção; `HttpToolNode.tsx` é o componente visual do nó.
- Sub-nós (`http_tool`, `llm_model`, `simple_memory`) não recebem `alias` nem entram no sistema de tokens `{no:alias.campo}` (Fase 3) — são internos ao agente, não expõem output pro resto do fluxo.

## Arquitetura

Generalizar o pipeline de ferramentas de "assume que é sempre HTTP" para "despacha por tipo de nó", adicionando `calculator_tool` como segundo tipo.

### Backend

1. **Novo parser matemático seguro** (`ai-agent-handler.ts`): função pura `evaluateMathExpression(expr: string): number`, recursive-descent escrito à mão — tokeniza dígitos/`.`/`+-*/^()`/espaços, respeita precedência (`^` > `*,/` > `+,-`) e associatividade correta (`^` à direita, os demais à esquerda), suporta unário menos (`-5`, `-(2+3)`). Qualquer caractere fora do conjunto aceito, parênteses desbalanceados, ou divisão por zero → lança erro tratado (nunca `eval`/`Function`/lib externa — zero risco de execução de código arbitrário).
2. **`CalculatorToolNode` type**: `{ id: string; type: 'calculator_tool'; payload: { tool_name?: string; tool_description?: string } }` — mesmos 2 campos opcionais que `HttpToolNode` já tem, sem mais nada configurável.
3. **`executeCalculatorTool(tool, toolArgs)`**: lê `toolArgs.expression` (string), chama `evaluateMathExpression`; sucesso → `JSON.stringify({ result })`; erro → `JSON.stringify({ error: <mensagem> })` (mesmo padrão de retorno de `executeHttpTool`).
4. **Union de tipo**: `HttpToolNode` e `CalculatorToolNode` passam a compartilhar um discriminante `type`. `toolName`/`toolDesc` generalizam para aceitar a união (fallback de descrição do calculator: `"Calculadora — avalia expressões matemáticas"`).
5. **Schemas por provider**: novo `CALCULATOR_PARAMETERS_{OPENAI,ANTHROPIC,GEMINI}` — schema fixo `{expression: string}` (com descrição orientando a IA a montar só dígitos/operadores). Os 3 builders (`buildOpenAiTools` etc.) passam a gerar o schema certo por `t.type`.
6. **Dispatch**: os 3 pontos de chamada (`await executeHttpTool(matchedTool, args)`) viram `matchedTool.type === 'http_tool' ? await executeHttpTool(...) : await executeCalculatorTool(...)`.
7. **`index.ts`**: filtro de `toolNodes` (linha ~1047-1054) aceita `n.type === 'http_tool' || n.type === 'calculator_tool'`, e o mapeamento inclui `type: n.type` no objeto retornado.

### Frontend

1. **`types.ts`**: `'calculator_tool'` entra no union `FlowNodeType`; novo `CalculatorToolPayload = { tool_name?: string; tool_description?: string }` e `CalculatorToolNodeData`.
2. **`CalculatorToolNode.tsx`** (novo): componente visual mínimo — ícone de calculadora, label fixo "Calculadora", handle de saída `tool-out` igual ao `HttpToolNode` usa pra conectar na porta do agente. Sem campos de configuração (comportamento fixo).
3. **`PortNodeSelectorPanel.tsx`**: adiciona `{ id: 'calculator', label: 'Calculadora', description: 'Avalia expressões matemáticas (+ − × ÷)' }` na lista `TOOLS_AVAILABLE`, ao lado de "HTTP Request".
4. **`FlowEditor.tsx`**: `NODE_TYPES` ganha `calculator_tool: CalculatorToolNode`; `handlePortNodeSelect` ganha um branch `provider === 'calculator'` que cria um nó `calculator_tool` (mesmo padrão de posicionamento/edge do branch `http`/`simple_memory` já existentes).
5. **Sem alias**: `calculator_tool` não entra em `ALIAS_ELIGIBLE_TYPES` (mesmo tratamento que `http_tool`/`llm_model`/`simple_memory` já recebem — sub-nó interno, sem output exposto ao resto do fluxo).
6. **`FlowConfigPanel.tsx`**: sem painel de configuração dedicado — o header genérico (nome do node, sem alias) já é suficiente; nenhum campo extra precisa aparecer.

## Segurança

O parser é escrito à mão e só reconhece um alfabeto fechado (dígitos, `.`, `+-*/^()`, espaço) — qualquer outro caractere (letras, `;`, backticks, etc.) é rejeitado antes de qualquer avaliação. Não há `eval`, `Function()`, nem chamada a biblioteca externa de terceiros — elimina a classe inteira de risco de execução de código arbitrário que uma calculadora "esperta" poderia introduzir.

## Testes

- **Backend**: `supabase/functions/flow-processor/mathEval.test.ts` (Deno test) cobrindo `evaluateMathExpression` — aritmética básica, precedência, parênteses aninhados, unário menos, divisão por zero, expressão malformada, caractere não permitido.
- **Frontend**: nenhum teste automatizado dedicado (mesmo padrão já usado para `HttpToolNode`/`TestNodeModal` — componentes de UI simples deste projeto não têm suíte própria; a verificação é `tsc`/`vitest`/`build` do projeto como um todo).
- **Manual**: após deploy, testar de verdade — conectar uma Calculadora num Agente de IA, perguntar algo tipo "quanto é 15% de 340 mais 23,90 de frete" e confirmar que a IA chama a ferramenta e responde com o valor certo.

## Deploy

Só toca o backend `flow-processor` (deploy manual via SSH, mesmo procedimento já usado nesta sessão) e o frontend (`git push` + "Implantar" no Easypanel). Nenhuma migration de banco necessária.

## Escopo explicitamente fora deste projeto

- Funções matemáticas avançadas (sqrt, sin, cos, log, etc.) — decisão do usuário: só aritmética básica por enquanto.
- Wikipedia, Base de Conhecimento, MCP — sub-projetos futuros, specs próprios.
- Alias/token `{no:alias.campo}` para o resultado da calculadora — sub-nó não expõe output ao resto do fluxo, mesmo tratamento dos demais sub-nós.
