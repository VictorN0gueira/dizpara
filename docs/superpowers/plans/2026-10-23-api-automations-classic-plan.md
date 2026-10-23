# Automações Clássicas na API/MCP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expor CRUD completo do motor clássico de gatilhos (`triggers`) pela API pública e pelo MCP — listar, ler, criar, editar, ativar/desativar e excluir automação, cobrindo os 6 tipos de evento e os 10 tipos de ação com seus schemas de condição/payload — replicando toda validação e todo gate de plano/segurança que a tela (`Automations.tsx`) já aplica. Fluxos PLUS (`flow_automations`) fica explicitamente FORA de escopo nesta rodada (decisão do dono).

**Architecture:** `triggers` é uma tabela comum com RLS (não há RPCs `SECURITY DEFINER` dedicadas para CRUD — a tela faz `insert`/`update`/`delete`/`select` direto via PostgREST, com RLS filtrando por `org_id = my_org_id()`). Como o gateway roda como `service_role`, RLS não se aplica — toda rota precisa filtrar `org_id` explicitamente. O limite de plano na CRIAÇÃO (`enforce_triggers_limit`, migration 417) é um trigger de banco `BEFORE INSERT`, que roda independente de role — não precisa de replicação, só mapear o erro pra 402. O gate de `ai_qualify_lead` (Pro/Business) é o oposto: 2 RLS policies RESTRICTIVE (migration 066) que o `service_role` ignora — esse precisa ser replicado EXPLICITAMENTE na validação da rota, é o achado de segurança central deste plano.

**Tech Stack:** Deno (Edge Functions, `supabase/functions/_shared/api/`), PL/pgSQL (migrations), TypeScript.

**Spec:** Nenhum spec separado. Decisão do dono: "em automacoes, vamos fazer apenas de Automações (gatilho clássico, fluxos plus pode deixar de fora, porem precisa ser bem completo o classico" — este plano cobre o motor clássico com profundidade total (todos os 6 eventos × 10 ações), excluindo Fluxos PLUS.

## Global Constraints

- Toda query/mutação filtra `org_id = ctx.orgId` explicitamente — `ctx.sb` é `service_role`, RLS nunca protege essa camada.
- `action_type === 'ai_qualify_lead'` em `POST`/`PATCH` precisa de uma checagem explícita na rota (plano da org é Pro ou Business) que replica a mesma regra das 2 policies RESTRICTIVE da migration 066 — ler a definição viva das policies (`pg_policies` ou a migration) antes de escrever a condição em TypeScript, para copiar a regra exata (qual coluna/valor de plano exatamente qualifica).
- Validação de `condition_json`/payload por tipo de evento/ação replica EXATAMENTE as regras de `Automations.tsx:542-628` (condições por `event_type`) e `:367-437` (payload por `action_type`), incluindo a restrição `ACTION_CONFIG.onlyEvents` (algumas ações só são válidas para certos eventos — ex. `ai_qualify_lead` só em determinado(s) `event_type`, confirmar exatamente quais na Task 0).
- `enforce_triggers_limit` (criação) e `claim_automation_send_volume_slot` (execução, fora do escopo de uma rota de CRUD) continuam no banco — não duplicar essa lógica em TypeScript; a rota de criação só precisa mapear o erro 402 do trigger de banco (`mapRpcError`/equivalente para erro de `INSERT` cru).
- Enums (`event_type`, `action_type`) e os valores exatos de CHECK constraint (migration 065) são a fonte de verdade — nunca inventar um valor que a UI não usa.

## Review Focus

- **`ai_qualify_lead` criado/editado via API para organização no plano Básico/Starter**: sem a checagem explícita, a API cria uma automação que a tela nunca deixaria existir (RLS-only bypassado pelo service_role) — precisa de teste que prove 402/403 nesse caso.
- **Ação não permitida para o tipo de evento escolhido** (`ACTION_CONFIG.onlyEvents`): criar/editar uma automação combinando um par evento/ação que a tela nunca permitiria precisa ser rejeitado com 400, não aceito silenciosamente.
- **Condição malformada por tipo de evento**: cada um dos 6 `event_type` tem uma forma de condição diferente (confirmar exatamente quais); mandar a condição de um evento pra outro (ex. condição de `lead_created` num trigger `scheduled`) precisa dar 400 claro, não um objeto `condition_json` aceito sem sentido.
- **Campo `skip_bulk_import` com valor string em vez de boolean** (normalização hoje feita client-side em `Automations.tsx:444-446`): a rota precisa normalizar/validar esse campo da mesma forma, não aceitar qualquer string truthy.
- **Trigger do tipo `scheduled` com `repeat` mal-formado**: a chave exata de condição pra recorrência não estava 100% confirmada na pesquisa anterior — Task 0 precisa fechar essa lacuna antes da Task de criação ser escrita contra um nome de campo errado.

---

## Task 0: Confirmação ao vivo do schema e das regras de validação (pré-requisito, sem código)

**Files:** nenhum arquivo modificado — só leitura, resultado documentado como comentário na Task 1/3.

- [ ] **Step 1:** Reler `src/shared/types/database.ts` (`TriggerEventType`, `TriggerActionType`, `DbTrigger`) e confirmar os nomes EXATOS de cada coluna/campo (incluindo `condition_json`/`payload_json` ou os nomes reais usados).
- [ ] **Step 2:** Reler `Automations.tsx:542-628` (validação de condição por evento) e `:367-437` (validação de payload por ação) e transcrever, por tipo, a forma exata esperada (campos obrigatórios/opcionais, tipos).
- [ ] **Step 3:** Confirmar a chave exata de `repeat`/recorrência do trigger `scheduled` (lacuna sinalizada na pesquisa) — ler o trecho do formulário que monta esse `condition_json` especificamente.
- [ ] **Step 4:** Ler ao vivo as 2 RLS policies RESTRICTIVE de `ai_qualify_lead` (migration 066, `pg_policies` para confirmar se ainda são essas 2 ou se mudaram desde então) e `ACTION_CONFIG.onlyEvents` em `Automations.tsx:90` para o par evento/ação permitido.
- [ ] **Step 5:** Consolidar tudo isso num comentário de cabeçalho no arquivo de rota (Task 3) — é a fonte de verdade que as Tasks seguintes implementam contra.

---

## Task 1: Escopo `automations:read`/`automations:write` — banco, backend e frontend

**Files:**
- Create: `supabase/migrations/<próximo-número>_api_automations_scopes.sql`
- Modify: `supabase/functions/_shared/api/types.ts`
- Modify: `src/features/api/lib/apiScopes.ts`

- [ ] **Step 1:** Ler a definição viva da função de validação de escopos do token.
- [ ] **Step 2:** Escrever e aplicar a migration adicionando os 2 escopos (sem restrição extra de papel — qualquer membro com permissão de automações na tela já pode gerenciar, replicar a `PermissionKey` equivalente usada pela rota `/automations` no frontend).
- [ ] **Step 3:** `API_SCOPES` em `types.ts` + grupo `automations` em `apiScopes.ts`.
- [ ] **Step 4:** Rodar o teste de paridade de escopos.
- [ ] **Step 5:** Commit.

---

## Task 2: Validação compartilhada de condição/payload

**Files:**
- Create: `supabase/functions/_shared/api/validators/automation-schema.ts`
- Test: Create `supabase/functions/_shared/api/validators/automation-schema.test.ts`

**Interfaces:**
- Produces: `validateTriggerCondition(eventType: TriggerEventType, conditionJson: unknown): ConditionJson` (lança `errors.invalidRequest` em formato inválido), `validateTriggerPayload(actionType: TriggerActionType, payloadJson: unknown): PayloadJson` (idem), `isActionAllowedForEvent(eventType, actionType): boolean` (replica `ACTION_CONFIG.onlyEvents`).

- [ ] **Step 1: Testes falhando** — um caso por combinação de `event_type` × forma de condição válida/inválida (6 eventos), um caso por `action_type` × forma de payload válida/inválida (10 ações), casos de `skip_bulk_import` string vs. boolean, caso do `repeat` do `scheduled` confirmado na Task 0, e os casos de `onlyEvents` (ação só permitida para certo(s) evento(s), rejeitada para os demais).
- [ ] **Step 2: Rodar, confirmar falha.**
- [ ] **Step 3: Implementar as 3 funções**, usando exatamente os valores/nomes de campo confirmados na Task 0 — nenhum valor novo inventado.
- [ ] **Step 4: Rodar, confirmar passam.**
- [ ] **Step 5: Commit.**

---

## Task 3: `GET /automations`, `GET /automations/:id`

**Files:**
- Create: `supabase/functions/_shared/api/routes/automations.ts` (cabeçalho com o resumo da Task 0, Step 5)
- Modify: `supabase/functions/_shared/api/routes/index.ts`
- Test: Create `supabase/functions/_shared/api/routes/automations.test.ts`

**Interfaces:**
- Produces: `automationRoutes: RouteDef[]`; `GET /automations` (lista, paginada no mesmo padrão das outras rotas de lista), `GET /automations/:id`, escopo `automations:read`, rateClass `read`.

- [ ] **Step 1: Testes falhando** (lista feliz; filtro por `org_id`; 404 pra automação de outra org; paginação).
- [ ] **Step 2: Rodar, confirmar falha.**
- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Rodar, confirmar passam.**
- [ ] **Step 5: Commit.**

---

## Task 4: `POST /automations` (criar)

**Files:**
- Modify: `supabase/functions/_shared/api/routes/automations.ts`
- Test: Modify `supabase/functions/_shared/api/routes/automations.test.ts`

**Interfaces:**
- Consumes: `validateTriggerCondition`, `validateTriggerPayload`, `isActionAllowedForEvent` (Task 2).
- Produces: `POST /automations`, escopo `automations:write`, rateClass `write`.

- [ ] **Step 1: Testes falhando**, incluindo os 5 itens do Review Focus: `ai_qualify_lead` em org Básico/Starter → 402/403 explícito (checagem de plano replicando a RLS policy da migration 066, NÃO dependendo do banco ignorá-la); par evento/ação não permitido → 400; condição malformada por tipo → 400; `skip_bulk_import` string → normalizado ou rejeitado conforme a Task 0 confirmou; limite de automações do plano (trigger `enforce_triggers_limit`) → 402 mapeado a partir do erro de INSERT.
- [ ] **Step 2: Rodar, confirmar falha.**
- [ ] **Step 3: Implementar o handler**, chamando as validações da Task 2 ANTES do INSERT, e a checagem explícita de plano pra `ai_qualify_lead` antes de tudo.
- [ ] **Step 4: Rodar, confirmar passam.**
- [ ] **Step 5: Commit.**

---

## Task 5: `PATCH /automations/:id` (editar, incluindo ativar/desativar)

**Files:**
- Modify: `supabase/functions/_shared/api/routes/automations.ts`
- Test: Modify `supabase/functions/_shared/api/routes/automations.test.ts`

**Interfaces:**
- Consumes: mesmas validações da Task 2/4.
- Produces: `PATCH /automations/:id`, escopo `automations:write`. Corpo aceita qualquer subconjunto de campos editáveis pela tela, incluindo o campo de status/enabled confirmado na Task 0 (`STATUS_OPTIONS`).

- [ ] **Step 1: Testes falhando** — edição parcial (só status), edição completa, os mesmos casos de validação da Task 4 reaplicados em PATCH, 404 de outra org, downgrade de `ai_qualify_lead` pra outra ação permitido mesmo em plano Básico (editar PARA FORA da ação restrita nunca deve ser bloqueado — só mover PARA ela é que exige o plano certo).
- [ ] **Step 2: Rodar, confirmar falha.**
- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Rodar, confirmar passam.**
- [ ] **Step 5: Commit.**

---

## Task 6: `DELETE /automations/:id`

**Files:**
- Modify: `supabase/functions/_shared/api/routes/automations.ts`
- Test: Modify `supabase/functions/_shared/api/routes/automations.test.ts`

- [ ] **Step 1: Testes falhando** (feliz; 404 de outra org).
- [ ] **Step 2: Rodar, confirmar falha.**
- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Rodar, confirmar passam.**
- [ ] **Step 5: Commit.**

---

## Task 7: Documentação e artefatos gerados (Automations)

**Files:**
- Create: `src/features/api/lib/reference/automations.ts`
- Modify: `src/features/api/lib/reference/index.ts`
- Modify (gerados): `docs/api/routes.snapshot.json`, `docs/api/openapi.json`, `supabase/functions/_shared/mcp/tools.generated.ts`, `docs/mcp/tools.json`, `integrations/claude-skill-dizpara-leads/references/routes.md`
- Modify: `docs/api/README.md`, `README.md`

- [ ] **Step 1:** Documentar as 5 rotas, com tabela completa dos 6 eventos × formas de condição e 10 ações × formas de payload (referência central pra quem for integrar via API/MCP), incluindo a nota de que `ai_qualify_lead` exige plano Pro/Business.
- [ ] **Step 2-5:** mesmo roteiro das Tasks de documentação anteriores.
- [ ] **Step 6:** Commit.

---

## Verificação final (todo o plano)

- [ ] `npx tsc -b` limpo.
- [ ] `deno test --allow-env --allow-read --allow-net` verde.
- [ ] `pnpm vitest run` verde.
- [ ] `pnpm build` limpo.
- [ ] Revisão de código no diff completo; fechar MAJOR/MINOR sem exceção — atenção especial ao gate de plano de `ai_qualify_lead` (achado de segurança central deste plano).
- [ ] Deploy de backend e frontend; smoke test real: criar automação simples (ex. `lead_created` → `add_tag`), editar, desativar, excluir; tentar criar `ai_qualify_lead` com um token de organização em plano Básico (ou simular) e confirmar rejeição; revogar o token de teste ao final.
