# Radar na API/MCP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expor o Radar completo pela API/MCP: CRUD de monitores (incluindo criar), pausar/retomar, estatísticas, listar/aceitar/arquivar oportunidades, e disparar uma varredura manual ("scan now") — tudo o que a tela já faz, incluindo as 2 ações de maior risco (criar monitor consome cota de plano; scan-now consome cota de Places API e tem rate-limit anti-abuso dedicado). Decisão do dono: escopo completo, aceitando o trabalho extra de desenho que isso exige no contrato de autenticação de `run-radar-scans`.

**Architecture:** Monitores (`radar_monitors`) e oportunidades (`leads` com `radar_status='pendente'`) são tabelas comuns com RLS — o gateway `service_role` bypassa RLS, então toda query filtra `org_id` explicitamente, igual aos outros planos desta rodada. O limite de monitores por plano já é um trigger de banco (`enforce_radar_monitor_limit`, corrigido pra `FOR UPDATE` na migration 493) — não precisa de replicação. Aceitar/arquivar oportunidade já são RPCs reusáveis como estão (`radar_accept_opportunity`, `radar_archive_opportunity`). **O ponto de desenho novo é "scan now"**: hoje a tela chama a Edge Function `run-radar-scans` direto com o JWT do usuário; essa função tem 3 modos de auth permitidos e EXCLUI DELIBERADAMENTE `service_role` puro (comentário em `run-radar-scans/index.ts:487-494`) — provavelmente para impedir que qualquer coisa rodando como service_role dispare uma varredura sem o rate-limit por usuário (`check_rate_limit('radar-scan-now:<id>', 1, 300)`, linha 546-570) ser respeitado. A API precisa de um 4º modo de auth (token interno dedicado, carregando `org_id`/`actor_id` explícitos) que preserva esse rate-limit por organização/ator, sem reabrir o buraco que a exclusão original fechava.

**Tech Stack:** Deno (Edge Functions, `supabase/functions/_shared/api/` + `run-radar-scans`), PL/pgSQL (migrations), TypeScript.

**Spec:** Nenhum spec separado. Decisão do dono, via pergunta explícita sobre o escopo de risco: **"Tudo, incluindo criar monitor/scan agora"**.

## Global Constraints

- Toda query/mutação filtra `org_id = ctx.orgId` explicitamente.
- O novo modo de auth em `run-radar-scans` preserva o rate-limit `check_rate_limit('radar-scan-now:<id>', 1, 300)` por organização (ou por monitor, replicando exatamente a chave que o modo de usuário já usa) — a API não pode contornar esse limite usando uma chave diferente que reinicia a contagem.
- A lock atômica `scanning` (linha 122-131 de `run-radar-scans/index.ts`) e a limpeza de locks órfãos (>1h, linha 593-602) continuam valendo sem alteração — o novo modo de auth só adiciona uma 4ª forma de PASSAR pela checagem de autenticação, nunca pula a lógica de negócio depois dela.
- Criar monitor via API replica a mesma validação de campos obrigatórios que `Radar.tsx:457-464` faz antes do INSERT (nunca aceitar um monitor com campos que a tela nunca deixaria salvar).
- `radar_accept_opportunity`/`radar_archive_opportunity` são reusadas como estão — não reescrever a lógica de aceite/arquivamento em TypeScript.

## Review Focus

- **Scan-now disparado em rajada via API, contornando o rate-limit por usuário**: com o novo modo de auth, confirmar que o rate-limit por organização/monitor ainda é respeitado — 2ª chamada dentro da janela de 300s precisa de 429, não 200.
- **Scan-now com o monitor já em lock `scanning`** (outra varredura em andamento, manual ou de cron): precisa devolver o mesmo erro de "já em andamento" que a tela já trata, não travar/duplicar a varredura.
- **Criar monitor via API acima do limite do plano**: o trigger `enforce_radar_monitor_limit` precisa devolver 402 mapeado corretamente a partir do erro de INSERT, replicando o comportamento já confirmado para `enforce_triggers_limit` no plano de Automações.
- **Aceitar oportunidade com `campaign_id` inválido/de outra org** (fluxo composto de aceite+matrícula em campanha, `Radar.tsx:669-718`): precisa falhar com erro claro, não matricular o lead numa campanha errada nem deixar a oportunidade num estado intermediário inconsistente (aceita mas não matriculada, sem nenhum sinal de erro).
- **Listar oportunidades sem limite/paginação explícita**: a tela usa `LIMIT 200` fixo (`Radar.tsx:313-320`) — a rota da API precisa ter paginação real (não um limite fixo de 200 escondido), já que um cliente de API pode legitimamente precisar de mais ou de cursores.

---

## Task 0: Confirmação ao vivo dos 3 modos de auth de `run-radar-scans` (pré-requisito, sem código)

**Files:** nenhum arquivo modificado — só leitura, resultado documentado como comentário na Task 5.

- [ ] **Step 1:** Ler `run-radar-scans/index.ts` por completo, com atenção especial a: os 3 modos de auth hoje aceitos (linhas próximas de 487-494), a chave exata do rate-limit (546-570), a lock atômica (122-131), a limpeza de locks órfãos (593-602), e a reutilização da lógica de cota do `collect-leads` (323-327).
- [ ] **Step 2:** Decidir a forma exata do 4º modo de auth: um header dedicado (ex. `X-Internal-Token`, mesmo padrão já usado em outras funções internas do projeto, como `reconcile-subscriptions`) validado contra um secret do Vault, carregando `org_id` e `actor_id` (o usuário dono do token de API, pra manter rastreabilidade) no corpo da requisição — nunca reusar `service_role` puro, que é exatamente o que a exclusão original bloqueava.
- [ ] **Step 3:** Confirmar exatamente como a chave de rate-limit deve ser formada pra esse modo (por `org_id`? por `monitor_id`? replicar a MESMA chave que o modo de usuário usaria para aquele monitor, nunca uma chave nova que reinicia a contagem).

---

## Task 1: Escopo `radar:read`/`radar:write` — banco, backend e frontend

**Files:**
- Create: `supabase/migrations/<próximo-número>_api_radar_scopes.sql`
- Modify: `supabase/functions/_shared/api/types.ts`
- Modify: `src/features/api/lib/apiScopes.ts`

- [ ] **Step 1:** Ler a definição viva da função de validação de escopos do token.
- [ ] **Step 2:** Escrever e aplicar a migration adicionando os 2 escopos.
- [ ] **Step 3:** `API_SCOPES` em `types.ts` + grupo `radar` em `apiScopes.ts`.
- [ ] **Step 4:** Rodar o teste de paridade de escopos.
- [ ] **Step 5:** Commit.

---

## Task 2: CRUD de monitores — `GET /radar/monitors[/:id]`, `POST`, `PATCH /radar/monitors/:id` (editar/pausar/retomar), `DELETE`

**Files:**
- Create: `supabase/functions/_shared/api/routes/radar.ts`
- Modify: `supabase/functions/_shared/api/routes/index.ts`
- Test: Create `supabase/functions/_shared/api/routes/radar.test.ts`

**Interfaces:**
- Produces: `radarRoutes: RouteDef[]`; `GET /radar/monitors` (lista paginada), `GET /radar/monitors/:id`, `POST /radar/monitors` (criar — mesmos campos obrigatórios de `Radar.tsx:457-464`), `PATCH /radar/monitors/:id` (edição completa + campo de pausa/retomada, mesma UPDATE de `:484-486`/`:571-578`), `DELETE /radar/monitors/:id`. Todos escopo `radar:read` (GETs) ou `radar:write` (demais), rateClass `read`/`write` conforme o método.

- [ ] **Step 1: Testes falhando** — um por operação (lista, leitura, criação feliz, criação acima do limite de plano → 402, criação com campo obrigatório faltando → 400, edição parcial, pausar, retomar, excluir, 404 de outra org em todas as operações de item único).
- [ ] **Step 2: Rodar, confirmar falha.**
- [ ] **Step 3: Implementar os 5 handlers.**
- [ ] **Step 4: Registrar em `index.ts`.**
- [ ] **Step 5: Rodar, confirmar passam.**
- [ ] **Step 6: Commit.**

---

## Task 3: `GET /radar/monitors/:id/stats`

**Files:**
- Modify: `supabase/functions/_shared/api/routes/radar.ts`
- Test: Modify `supabase/functions/_shared/api/routes/radar.test.ts`

**Interfaces:**
- Consumes: RPC `radar_monitor_stats` (já existente, `Radar.tsx:380`).
- Produces: `GET /radar/monitors/:id/stats`, escopo `radar:read`.

- [ ] **Step 1: Testes falhando** (feliz; monitor de outra org → 404).
- [ ] **Step 2: Rodar, confirmar falha.**
- [ ] **Step 3: Implementar, chamando a RPC existente sem reescrever a lógica de agregação.**
- [ ] **Step 4: Rodar, confirmar passam.**
- [ ] **Step 5: Commit.**

---

## Task 4: Oportunidades — `GET /radar/opportunities`, `POST /radar/opportunities/accept`, `POST /radar/opportunities/archive`

**Files:**
- Modify: `supabase/functions/_shared/api/routes/radar.ts`
- Test: Modify `supabase/functions/_shared/api/routes/radar.test.ts`

**Interfaces:**
- Consumes: RPCs `radar_accept_opportunity(p_lead_ids)`, `radar_archive_opportunity(p_lead_ids)` (já existentes).
- Produces: `GET /radar/opportunities` (lista `leads` com `radar_status='pendente'`, paginação real — ver Review Focus, substituindo o `LIMIT 200` fixo da tela por paginação de cursor/offset no mesmo padrão já usado em `GET /leads`); `POST /radar/opportunities/accept` (body: `{lead_ids: string[], campaign_id?: string}` — réplica do fluxo composto aceite+matrícula de `Radar.tsx:669-718`, matrícula só ocorre se `campaign_id` for informado e válido na mesma org); `POST /radar/opportunities/archive` (body: `{lead_ids: string[]}`). Todos escopo `radar:read` (GET) ou `radar:write` (POSTs).

- [ ] **Step 1: Testes falhando** — lista paginada; aceite sem campanha; aceite com `campaign_id` válido (matrícula ocorre); aceite com `campaign_id` de outra org → 400/404, sem aceitar a oportunidade (nenhum estado parcial); arquivamento feliz; `lead_ids` contendo id de outra org → filtrado/rejeitado, nunca processado.
- [ ] **Step 2: Rodar, confirmar falha.**
- [ ] **Step 3: Implementar os 3 handlers.**
- [ ] **Step 4: Rodar, confirmar passam.**
- [ ] **Step 5: Commit.**

---

## Task 5: Extensão do contrato de auth de `run-radar-scans` + `POST /radar/scans`

**Files:**
- Modify: `supabase/functions/run-radar-scans/index.ts`
- Modify: `supabase/functions/_shared/api/routes/radar.ts`
- Test: Modify (ou criar, se não existir) `supabase/functions/run-radar-scans/index.test.ts`
- Test: Modify `supabase/functions/_shared/api/routes/radar.test.ts`

**Interfaces:**
- Modifies: o bloco de resolução de auth de `run-radar-scans/index.ts` (linhas próximas de 487-494), adicionando o 4º modo decidido na Task 0 — sem alterar o comportamento dos 3 modos existentes.
- Produces: `POST /radar/scans` (body: `{monitor_id: string}`), escopo `radar:write`, rateClass `write`; a rota chama `run-radar-scans` internamente usando o novo modo de auth, propagando `org_id`/`actor_id`.

- [ ] **Step 1: Testes falhando em `run-radar-scans`** — o novo modo de auth aceito com token interno correto; rejeitado sem o token/com token errado; rate-limit por organização/monitor respeitado (2ª chamada na janela de 300s → 429); lock `scanning` já ativo → erro de "já em andamento", sem duplicar.
- [ ] **Step 2: Testes falhando na rota `POST /radar/scans`** — feliz (dispara a varredura, devolve o resultado); monitor de outra org → 404 (nunca chega a chamar `run-radar-scans`); 2ª chamada dentro da janela de rate-limit → 429 propagado da função interna.
- [ ] **Step 3: Rodar ambos, confirmar falha.**
- [ ] **Step 4: Implementar o 4º modo de auth em `run-radar-scans`**, preservando os 3 existentes sem alteração de comportamento.
- [ ] **Step 5: Implementar o handler de `POST /radar/scans`**, chamando `run-radar-scans` com o novo modo.
- [ ] **Step 6: Rodar ambos, confirmar passam.**
- [ ] **Step 7: Commit.**

---

## Task 6: Documentação e artefatos gerados (Radar)

**Files:**
- Create: `src/features/api/lib/reference/radar.ts`
- Modify: `src/features/api/lib/reference/index.ts`
- Modify (gerados): `docs/api/routes.snapshot.json`, `docs/api/openapi.json`, `supabase/functions/_shared/mcp/tools.generated.ts`, `docs/mcp/tools.json`, `integrations/claude-skill-dizpara-leads/references/routes.md`
- Modify: `docs/api/README.md`, `README.md`

- [ ] **Step 1:** Documentar as 9 rotas, com nota explícita sobre o rate-limit de `POST /radar/scans` (300s por monitor/organização) e sobre o fluxo composto de `accept` com `campaign_id` opcional.
- [ ] **Step 2-5:** mesmo roteiro das Tasks de documentação anteriores.
- [ ] **Step 6:** Commit.

---

## Verificação final (todo o plano)

- [ ] `npx tsc -b` limpo.
- [ ] `deno test --allow-env --allow-read --allow-net` verde.
- [ ] `pnpm vitest run` verde.
- [ ] `pnpm build` limpo.
- [ ] Revisão de código no diff completo; fechar MAJOR/MINOR sem exceção — atenção especial à Task 5 (extensão do contrato de auth de uma função que deliberadamente excluía `service_role`: confirmar que o novo modo não reabre a lacuna que a exclusão original existia pra fechar).
- [ ] Deploy de backend (incluindo `run-radar-scans`, não só `_shared/api/`) e frontend; smoke test real: criar monitor de teste, disparar `POST /radar/scans`, confirmar 429 numa 2ª chamada imediata, listar/aceitar/arquivar oportunidades reais (se existirem) ou simuladas, excluir o monitor de teste, revogar o token.
