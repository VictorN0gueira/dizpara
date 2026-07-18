# Fluxos Plus — Redesign visual e funcional (estilo n8n)

**Data:** 2026-07-18
**Status:** Aprovado (brainstorming) — pronto para plano de implementação da Fase 1

## Contexto

O Fluxos Plus é o construtor de workflows visual do DizPara (editor em `src/components/features/flow-editor/`, motor de execução na edge function `supabase/functions/flow-processor/`), inspirado no n8n. A feature já funciona em produção, mas está aquém do padrão de qualidade que o produto quer atingir:

- **Visual inconsistente**: nós de IA em cartões escuros, gatilhos/ações em cartões claros, canvas sempre claro (`bg-slate-100` fixo) que quebra visualmente quando o app está em dark mode. Sem identidade visual única.
- **Zero capacidades de edição modernas**: não existe undo/redo, copy/paste, validação visual nos nós (só se descobre que falta configuração ao tentar executar), nem forma de inserir um nó no meio de uma conexão existente — tudo isso é básico em qualquer ferramenta estilo n8n.
- **Sistema de dados limitado**: variáveis disponíveis para os nós são só tokens fixos de lead (`{nome}`, `{telefone}`...) mais `{ai_response}`/`{ai_model}` quando há um Agente de IA a montante. Não é possível encadear o output de um nó HTTP, por exemplo, para um nó seguinte.
- **Código morto/quebrado exposto na UI**: a operação "Qualificar com IA" aparece no dropdown de ações de lead mas lança erro proposital em runtime (nunca foi implementada); opções de memória Postgres/Redis e ferramenta "Código" aparecem no seletor de sub-nós do Agente de IA mas estão desabilitadas ("Em breve"); o motor mantém um caminho de execução legado duplicado para IA que coexiste com o caminho moderno.

O pedido explícito do usuário foi: **melhorar o que já existe** (visual e funcionalmente), **sem adicionar novos tipos de nó**. A referência de qualidade é o editor do n8n — o usuário pediu explicitamente para consultar o repositório público `n8n-io/n8n` em busca de padrões de design e UX a reaproveitar (pesquisa despachada em paralelo a este documento; ver seção "Referência: padrões do n8n").

## Decisões de design (validadas em brainstorming)

Perguntas feitas ao usuário e respostas, na ordem:

1. **Áreas problemáticas**: todas as quatro — execução dos fluxos, Agente de IA, painel de configuração, canvas/edição.
2. **Direção visual**: estilo n8n — canvas com identidade própria, nós compactos e consistentes (ícone grande + label embaixo), edges com botão "+" para inserir nó, tema coeso em claro E escuro seguindo o tema do DizPara.
3. **Capacidades de edição prioritárias**: todas as quatro — undo/redo + copy/paste, validação visual nos nós, testar nó individual, inserir nó na conexão.
4. **Sistema de variáveis**: outputs encadeados — cada nó pode referenciar o output de qualquer nó anterior, com picker visual, mantendo compatibilidade com os tokens fixos atuais.
5. **Tratamento do código morto**: limpar tudo — remover "Qualificar com IA" do dropdown, esconder opções "Em breve", remover o caminho legado duplicado do Agente de IA no motor.
6. **Estrutura do trabalho**: fases incrementais entregáveis separadamente (não um esforço monolítico).

## Estado atual do código (mapa de referência)

### Frontend — `src/components/features/flow-editor/`

| Arquivo | Linhas | Papel |
|---|---|---|
| `FlowConfigPanel.tsx` | 1544 | Painel lateral de configuração; roteia por tipo/resource/operation |
| `FlowEditor.tsx` | 471 | Canvas ReactFlow, drag&drop, auto-save (debounce 2s), animação de execução |
| `types.ts` | 417 | Tipos + metadados dos nós (`TRIGGER_NODES`, `ACTION_RESOURCES`, `LOGIC_NODES`) |
| `FlowAutomationsList.tsx` | 394 | Lista/CRUD de fluxos |
| `LlmModelConfigPanel.tsx` | 338 | Config do sub-nó "Modelo de IA" |
| `FlowRunsLog.tsx` | 308 | Aba "Logs" — histórico de execuções |
| `HttpToolConfigPanel.tsx` | 294 | Config do sub-nó "HTTP Tool" |
| `FlowManualRunModal.tsx` | 291 | Modal de execução manual |
| `nodes/ActionNode.tsx` | 194 | Renderização do nó de ação |
| `AiAgentConfigPanel.tsx` | 173 | Config do nó "Agente de IA" |
| `PortNodeSelectorPanel.tsx` | 141 | Seletor Modelo/Memória/Ferramenta ao clicar nas portas do Agente |
| `nodes/AiAgentNode.tsx` | 133 | Nó do Agente de IA (3 portas) |
| `nodes/{LlmModelNode,TriggerNode,SwitchNode,IfNode,HttpToolNode,DelayNode,SimpleMemoryNode}.tsx` | 72–124 | Renderização por tipo |
| `validateFlow.ts` | 83 (+ testes) | Validação do grafo antes de rodar |
| `nodes/NodeCard.tsx` | 50 | Wrapper visual compartilhado |
| `nodes/NodeRunOverlay.tsx` | 50 | Overlay de status de execução |
| `FlowNodePalette.tsx` | 126 | Paleta lateral de nós arrastáveis |
| `FlowEditorToolbar.tsx` | 81 | Toolbar (voltar, salvar, ativar, executar) |

Estado do grafo vive em `useNodesState`/`useEdgesState` do próprio React Flow (`FlowEditor.tsx`). Não há Zustand/Redux — só dois React Contexts pequenos (`FlowRunContext`, `FlowEditorContext`).

### Host — `src/pages/Automations.tsx`

Aba "Fluxos PLUS" restrita a admin (`isAdmin`). `handleSaveFlow` (:955) faz `update` direto no Supabase client (sem edge function dedicada, cast `as never` para contornar tipos). `handleOpenFlow` (:976) carrega o fluxo validando `org_id`. `viewport` existe na tabela/tipo mas **não é persistido** hoje — a câmera sempre reabre com `fitView`.

### Motor — `supabase/functions/flow-processor/index.ts` (1479L) + `ai-agent-handler.ts` (578L)

Modos de entrada: `flow_id` (execução manual/direta), `trigger_type` (só token interno, dispara para todos os fluxos habilitados), `resume_pending` (cron, retoma delays vencidos), `resume_run_id`. `traverseGraph` (DFS, profundidade máx. 10, proteção contra ciclos) executa: `executeActionNode`, `executeAiAgentNode`, `logic_if`/`logic_switch` (roteiam por `sourceHandle`), `logic_delay` (sleep ou agenda retomada via cron). Hardening: allowlist de campos de lead, bloqueio de SSRF, sanitização de headers CRLF, limite de resposta 1MB, segredos via Supabase Vault.

Logs em `flow_automation_runs.nodes_log` (JSONB por nó: `node_id, type, status, duration_ms, input, output, error`), sanitizados (`sanitizeIO` oculta chaves sensíveis, trunca strings). UI anima o status nó-a-nó no canvas após execução manual.

### Nó "Agente de IA"

Orquestrador com 3 portas de entrada (`model` obrigatória, `memory` e `tools` opcionais) que abrem sub-nós conectados (`llm_model`, `simple_memory`, `http_tool`). Credenciais no Supabase Vault (nunca a chave crua na tabela). Execução moderna em `executeAiAgentNode` suporta 3 formatos de API (OpenAI-compat, Anthropic, Gemini) com loop de tool-calling (máx. 8 iterações).

### React Flow

`@xyflow/react` v12.11 (pacote moderno, não o `reactflow` legado). Já usa `Background` (dots), `Controls`, `MiniMap` com cor por tipo, edges `smoothstep`, `Panel` para hint de canvas vazio, drag&drop da paleta via `dataTransfer`.

### Dívidas técnicas identificadas

- `qualify_ai`: listado em `LEAD_OPERATIONS` (`FlowConfigPanel.tsx`) e no tipo `LeadOperation` (`types.ts`), mas `flow-processor/index.ts` lança erro proposital (`'qualify_ai: funcionalidade não disponível neste plano'`) — selecionável na UI, sempre falha em runtime.
- Opções "Em breve" mortas (memória Postgres/Redis, ferramenta Código) em `PortNodeSelectorPanel.tsx` (desabilitadas, sem handler).
- Branch legado `resource==='ai_agent'` em `executeActionNode` (`flow-processor/index.ts`, ~:870-956) coexiste com o caminho moderno `executeAiAgentNode` — dívida de compatibilidade.
- `viewport` não persistido no save.
- Sem testes para a UI do editor nem para o motor além de `validateFlow.test.ts`.

## Referência: padrões do n8n

*(Seção preenchida a partir da pesquisa dedicada do repositório `n8n-io/n8n` — atualizada assim que a pesquisa em andamento retornar. Direção geral já validada com o usuário: nós compactos com ícone grande, formato distinto para triggers, edges com botão "+" de inserção, badges de erro/validação no nó, painel de execução com input/output lado a lado.)*

## Plano de implementação — visão geral em 4 fases

Cada fase é entregável e implantável isoladamente. Ordem definida com o usuário: fundação visual primeiro (impacto percebido imediato + limpeza do que está quebrado), depois UX de edição, depois o sistema de dados encadeados (que exige mudança no motor), e por último testar nó individual (que depende do sistema de dados encadeados para ser útil).

### Fase 1 — Limpeza + Fundação visual

**Limpeza de código morto/quebrado:**
1. Remover `qualify_ai` de `LEAD_OPERATIONS` (`FlowConfigPanel.tsx`) e do tipo `LeadOperation` (`types.ts`). O motor mantém o erro explícito para não quebrar fluxos salvos antigos que ainda tenham essa operação configurada.
2. Remover as opções "Em breve" (Postgres, Redis, Código) de `PortNodeSelectorPanel.tsx` — só ficam visíveis as opções que funcionam.
3. Remover o branch legado `resource==='ai_agent'` de `executeActionNode` no `flow-processor` — o caminho moderno `executeAiAgentNode` é o único suportado.

**Fundação visual:**
4. Criar `flow-editor/theme.ts` com os tokens de design únicos do editor: cor por categoria de nó (gatilho, ação, lógica, IA, e sub-categorias como WhatsApp/Email/HTTP), cor por estado (default, hover, selected, running, success, error, disabled, configuração incompleta), dimensões padrão de nó, espessura/estilo de edge. Consolidar as cores hoje espalhadas e hardcoded em cada arquivo de nó.
5. Redesenhar a renderização dos nós seguindo o padrão n8n: cartão compacto (quase quadrado) com ícone grande centralizado, label e subtítulo (operação/resource) posicionados fora do cartão, embaixo — não mais dentro dele. Gatilhos ganham formato visualmente distinto (pílula/borda arredondada assimétrica) para se diferenciarem de ações à primeira vista. O nó Agente de IA mantém as 3 portas, mas os sub-nós (Modelo/Memória/Ferramenta) ficam visualmente menores e subordinados. Refatorar `NodeCard.tsx` (wrapper compartilhado) e todos os `nodes/*.tsx`.
6. Padronizar edges: curva bezier padrão do React Flow (`type: 'default'`), 2px, cor neutra que ganha destaque no hover/seleção. A animação tracejada passa a ocorrer **somente durante a execução real** do fluxo (hoje fica ligada o tempo todo quando o fluxo está `enabled`, o que é enganoso).
7. Canvas com suporte a dark mode: fundo, dots, `Controls`, `MiniMap` e paleta lateral passam a seguir o tema do app (hoje fixos em tons claros). Paleta lateral ganha campo de busca no topo e nós agrupados por categoria.
8. Persistir `viewport` (posição/zoom da câmera) no save — a coluna já existe na tabela `flow_automations` e no tipo `FlowAutomation`; falta só `handleSaveFlow` gravar e `handleOpenFlow`/`FlowEditor` restaurar em vez de sempre chamar `fitView`.
9. Incorporar os tokens de design e padrões de interação extraídos da pesquisa do repositório n8n (dimensões de nó, paleta de cores por estado, comportamento do botão de inserção na edge) como referência direta para os itens 4–7 acima.

### Fase 2 — UX de edição (mudança só no frontend)

1. **Validação declarativa visual**: novo `flow-editor/nodeValidation.ts` com a lista de campos obrigatórios por tipo de nó / resource / operation. `getNodeIssues(node, edges)` retorna as pendências; um badge de alerta aparece diretamente no nó (sem precisar abrir o painel), a lista de pendências aparece no painel de configuração, e os botões "Executar"/"Ativar" ficam bloqueados com o motivo explícito. Expande o `validateFlow.ts` existente (mantendo os testes atuais válidos).
2. **Undo/redo**: hook `useFlowHistory` baseado em snapshots de `{nodes, edges}` (histórico limitado, ~50 entradas), capturando pontos de mudança significativos (adicionar/remover nó, conectar/desconectar, fim de um arrasto, edição de configuração já debounced) — não cada frame de movimento. Atalhos Ctrl+Z / Ctrl+Shift+Z (e Ctrl+Y).
3. **Copy/paste/duplicar**: Ctrl+C/V/X/D geram nós com IDs novos e leve deslocamento de posição, preservando as edges internas da seleção copiada. Seleção múltipla via selection-box do próprio React Flow e Shift+clique.
4. **Inserir nó na conexão**: botão "+" que aparece no ponto médio de uma edge ao passar o mouse, abrindo um popover de busca rápida de nós (reaproveitando a paleta existente) — selecionar um nó o insere no meio, reconectando as duas pontas automaticamente. Um "×" no mesmo hover remove a edge. Arrastar uma nova conexão e soltar no vazio do canvas abre a mesma busca (drop-to-add), criando o nó já conectado.
5. Atalhos adicionais: Ctrl+A (selecionar tudo), F (fit view), setas do teclado para ajuste fino de posição.

### Fase 3 — Dados encadeados (motor + frontend)

1. No motor, `traverseGraph` já produz o output de cada nó (usado hoje só para os logs) — passa a manter esse mapa `outputs[nodeId]` disponível durante toda a travessia do fluxo.
2. Novo formato de token `{no:<apelido>.<campo.aninhado>}`, resolvido no mesmo ponto onde os tokens de lead são resolvidos hoje, com a mesma sanitização de segurança. Cada nó ganha um apelido curto e editável (`node.data.alias`, com um valor automático tipo "http1", "agente1"). Os tokens de lead existentes (`{nome}`, `{ai_response}`...) continuam funcionando sem qualquer alteração — zero risco de quebrar fluxos salvos.
3. No frontend, o painel de configuração ganha um picker de variáveis em árvore (dados do lead + outputs dos nós a montante, reaproveitando o BFS reverso que já existe em `buildContextVars`), mostrando ao usuário o valor real de exemplo vindo do último run daquele nó.

### Fase 4 — Testar nó individual (motor + frontend)

1. Novo modo de entrada `test_node` na mesma edge function `flow-processor`: recebe `{flow_id, node_id, lead_id}`, executa **apenas aquele nó**, resolvendo os tokens com o lead real informado e os outputs do último run para os nós a montante, e retorna `{input, output, error}` sem gravar uma linha em `flow_automation_runs`.
2. **Modo dry-run** para ações de efeito externo real (envio de WhatsApp/Email, início/pausa de campanha, mutações de lead): o teste monta o payload/mensagem já com as variáveis renderizadas e retorna exatamente o que seria feito, sem executar de verdade. Chamadas HTTP e ao provedor de IA continuam executando de verdade (são as únicas formas de saber se a integração está correta). O resultado indica claramente se foi "simulado" ou "executado".
3. No frontend, botão "Testar nó" no painel de configuração, reaproveitando o `FlowNodeIOPanel` já existente para mostrar input/output. O resultado do teste também alimenta o picker de variáveis da Fase 3 com valores reais.
4. Autenticação e proteções seguem o modelo já existente no `flow-processor` (JWT, `org_id` derivado do profile do usuário, nunca confiado no payload; validações cross-org reaproveitadas).

## Arquivos que serão modificados

- `src/components/features/flow-editor/` — praticamente todos os arquivos (FlowEditor, FlowConfigPanel, NodeCard, cada `nodes/*.tsx`, FlowNodePalette, validateFlow, types)
- `src/pages/Automations.tsx` (save/load, persistência de viewport)
- `supabase/functions/flow-processor/index.ts` (remoção do branch legado, contexto de outputs encadeados, novo modo `test_node`)
- Novos arquivos: `flow-editor/theme.ts`, `flow-editor/nodeValidation.ts`, `flow-editor/useFlowHistory.ts`, componente de picker de variáveis, componente de busca rápida de nós para inserção em edge

## Deploy

O ambiente é self-hosted: deploy de migrations/Edge Functions é 100% manual via SSH (runbook em `Acessos/Servidor VPS.md`), sem CLI/pipeline automatizado — nunca clicar "Implantar" no serviço Supabase do Easypanel sem avisar antes. Fases 1–2 são majoritariamente frontend (deploy web normal). Fases 3–4 exigem redeploy manual do `flow-processor`.

## Verificação

- Testes unitários: `validateFlow` expandido (Fase 2), `useFlowHistory` (Fase 2), resolução dos tokens `{no:...}` extraída como função pura testável (Fase 3).
- Testes E2E via Playwright contra o dev server: montar um fluxo do zero no canvas, testar undo/redo, copy/paste, inserir nó no meio de uma conexão, ver o badge de validação aparecer/desaparecer, capturar screenshots do canvas em claro e escuro.
- Teste manual do motor em ambiente de staging: fluxo real HTTP → IF → WhatsApp usando um token `{no:http1.body.campo}`; chamar `test_node` em modo dry-run sobre o nó de WhatsApp e confirmar que nada é enviado de fato.
- Cada fase deve passar build, lint e testes antes de a próxima fase começar — não se acumula dívida entre fases.

## Escopo explicitamente fora deste projeto

- Nenhum tipo de nó novo é adicionado — o pedido do usuário foi melhorar os existentes.
- Sistema de expressões completo estilo `{{ $json.campo }}` foi considerado e descartado em favor do formato de token mais simples `{no:apelido.campo}` — menor complexidade e risco, atende ao caso de uso real.
