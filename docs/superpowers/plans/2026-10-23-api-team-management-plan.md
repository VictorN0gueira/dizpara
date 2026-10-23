# Gestão de Equipe na API/MCP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expor gestão completa de equipe (listar membros/convites, convidar, cancelar/reenviar convite, trocar papel, trocar permissões granulares, remover membro) pela API pública e pelo MCP, preservando exatamente as mesmas regras de autorização que a tela já aplica (owner-only nas ações sensíveis) e nunca expondo o token secreto de convite.

**Architecture:** A tela (`TeamSection.tsx`) usa uma mistura de RPCs `SECURITY DEFINER` que resolvem o chamador via `auth.uid()`/`my_org_id()` e 2 Edge Functions (`invite-member`, `create-org-member`). Como o gateway da API roda como `service_role` (`auth.uid()` é `NULL`), toda RPC que depende de `auth.uid()` para resolver "quem está agindo" e "em qual org" precisa de uma variante `api_*` nova com `p_org_id`/`p_actor_id` explícitos — mesmo padrão já estabelecido em `api_campaign_pause/resume/restart` (migration 573) e `api_create_campaign` (migration 624). `check_member_limit(p_org_id)` é a EXCEÇÃO: já foi corrigida (migration 243) para não depender de `auth.uid()` sob service_role — reusar como está.

**Tech Stack:** Deno (Edge Functions, `supabase/functions/_shared/api/`), PL/pgSQL (migrations), TypeScript.

**Spec:** Nenhum spec separado — escopo e decisões de segurança validados com o dono ao longo da sessão (owner-only preservado; nunca expor `org_invites.token`).

## Global Constraints

- Toda RPC nova (`api_*`) é `SECURITY DEFINER`, recebe `p_org_id uuid` e `p_actor_id uuid` explícitos (nunca `auth.uid()`/`my_org_id()`), e replica EXATAMENTE a mesma regra de autorização (owner-only) que a RPC irmã da tela já aplica — ler a definição viva da RPC irmã via `pg_get_functiondef` antes de escrever a nova, nunca assumir pela UI.
- Nenhuma rota de leitura (`GET /team/members`, `GET /team/invites`) retorna a coluna `org_invites.token` em nenhuma circunstância — campo nunca entra no shape de resposta serializado.
- Toda ação de escrita sobre membro/convite confere que `p_actor_id` pertence à mesma org E tem o papel exigido (owner, ou admin onde a tela já permite admin) — replicar a tabela de quem-pode-o-quê linha por linha do `TeamSection.tsx` (ver Task 1).
- RPCs que escrevem em colunas protegidas por trigger `BEFORE UPDATE` (`profiles.role`/`permissions`) precisam sinalizar a mesma GUC de bypass (`app.trusted_role_update`, via `set_config(..., true)`, escopo de transação) que as RPCs da tela já usam — ler `prevent_profile_sensitive_update()` viva antes de escrever, a armadilha de regressão desse trigger está documentada 3x no CLAUDE.md.
- Ação de convidar/criar membro continua reusando as Edge Functions existentes (`invite-member`, `create-org-member`) — não duplicar a lógica de e-mail/criação de usuário em uma rota nova; a rota da API chama a MESMA função internamente ou replica a chamada equivalente, nunca uma reimplementação paralela.
- Dono único da org nunca pode se auto-remover/trocar seu próprio papel via API (mesma regra que `remove_org_member`/`update_member_role` já impõem na tela).

## Review Focus

- **Token de convite vazando em GET**: qualquer rota de listagem de convites precisa de teste explícito confirmando que o campo `token` está ausente do JSON de resposta, não só "não documentado".
- **Membro comum tentando trocar papel/permissões/remover alguém via API**: token com escopo de equipe mas ator sem papel owner precisa receber 403, replicando a mesma UX de erro (prefixo reconhecido pelo frontend, ver nota do CLAUDE.md sobre `OUR_MESSAGE_PREFIX`) nas RPCs novas.
- **Dono único tentando remover a si mesmo ou trocar o próprio papel**: precisa ser bloqueado pela RPC nova exatamente como a RPC da tela já bloqueia (não só confiar no botão escondido da UI).
- **Convite expirado (`expires_at` no passado) sendo reenviado/aceito**: a rota de reenvio precisa gerar novo `expires_at`, não só reatribuir o `token` antigo ainda vencido.
- **Permissão granular (`update_member_permissions`) nunca sinalizou a GUC desde que foi criada** (achado real documentado no CLAUDE.md, migration 357): confirmar ao vivo se esse bug ainda existe na versão atual antes de copiar o padrão pra API — se a RPC da tela ainda estiver quebrada, a variante `api_*` não deve herdar o mesmo bug, deve ser escrita corrigida desde o início.

---

## Task 0: Mapeamento ao vivo das RPCs irmãs (pré-requisito, sem código)

**Files:** nenhum arquivo modificado — só leitura via SSH, registrado como comentário na migration da Task 1.

- [ ] **Step 1:** Ler ao vivo (`pg_get_functiondef`) as definições atuais de `get_org_members`, `get_org_invites`, `remove_org_member`, `update_member_role`, `update_member_permissions`, `prevent_profile_sensitive_update` — confirmar assinatura exata, dependência de `auth.uid()`/`my_org_id()`, e se `update_member_permissions` sinaliza a GUC `app.trusted_role_update` (achado aberto do CLAUDE.md a confirmar).
- [ ] **Step 2:** Anotar no topo da migration da Task 1 (como comentário SQL) um resumo de 1 linha por função: assinatura, dependência de auth.uid(), GUC sinalizada ou não. Esse comentário é a fonte de verdade que a Task 1 implementa contra.

---

## Task 1: RPCs `api_*` de equipe (banco)

**Files:**
- Create: `supabase/migrations/<próximo-número>_api_team_management_rpcs.sql`

**Interfaces:**
- Produces:
  - `api_list_org_members(p_org_id uuid) RETURNS TABLE(...)` — mesmo shape de `get_org_members`, sem `auth.uid()`.
  - `api_list_org_invites(p_org_id uuid) RETURNS TABLE(id uuid, email text, role text, invited_by uuid, expires_at timestamptz, accepted_at timestamptz, created_at timestamptz)` — **sem a coluna `token`**.
  - `api_remove_org_member(p_org_id uuid, p_actor_id uuid, p_target_user_id uuid) RETURNS void` — replica owner-only + bloqueio de auto-remoção do dono único de `remove_org_member`.
  - `api_update_member_role(p_org_id uuid, p_actor_id uuid, p_target_user_id uuid, p_new_role text) RETURNS void` — replica owner-only + GUC bypass de `update_member_role`.
  - `api_update_member_permissions(p_org_id uuid, p_actor_id uuid, p_target_user_id uuid, p_permissions jsonb) RETURNS void` — replica (e corrige, se o achado da Task 0 confirmar o bug) o bypass de GUC.
  - `api_cancel_org_invite(p_org_id uuid, p_actor_id uuid, p_invite_id uuid) RETURNS void` — substitui o DELETE direto que a tela faz hoje.
  - `api_resend_org_invite(p_org_id uuid, p_actor_id uuid, p_invite_id uuid) RETURNS uuid` — gera `expires_at` novo (+48h), retorna o `id` do convite (nunca o `token`); a Edge Function reusa o token armazenado pra montar o link de reenvio (ou gera um novo `token` — decidir no Step correspondente, replicando o botão "Reenviar" da tela).

- [ ] **Step 1: Escrever a migration com as 7 funções**, cada uma com comentário citando a RPC irmã de onde a regra de autorização foi copiada (rastreabilidade pro próximo leitor).
- [ ] **Step 2: Dry-run em transação** (`BEGIN`/`ROLLBACK`) via SSH simulando os 3 papéis (owner, admin, member) com `SET LOCAL ROLE authenticated` + `request.jwt.claims`, confirmando: member sem permissão recebe erro; owner tentando remover a si mesmo (único owner) recebe erro; owner removendo outro membro funciona; `api_list_org_invites` nunca retorna coluna `token`.
- [ ] **Step 3: Aplicar a migration em produção** (via SSH, `supabase_admin`).
- [ ] **Step 4: Commit**

```bash
git add supabase/migrations
git commit -m "feat(db): adiciona RPCs api_* para gestão de equipe sob service_role"
```

---

## Task 2: Escopo `team:read`/`team:write` — banco, backend e frontend

**Files:**
- Create: `supabase/migrations/<próximo-número>_api_team_scopes.sql`
- Modify: `supabase/functions/_shared/api/types.ts`
- Modify: `src/features/api/lib/apiScopes.ts`

**Interfaces:**
- Produces: escopos `'team:read'` e `'team:write'`, mapeados internamente (na função de validação de escopo do token) para exigir que o ATOR do token (o usuário que criou o token, via `api_tokens.created_by`) tenha papel `owner` na organização — replicar a mesma restrição de "só o dono pode gerenciar equipe" também na CAMADA de escopo do token, não só dentro de cada RPC (defesa em profundidade: um admin não deveria nem conseguir gerar um token com esses escopos).

- [ ] **Step 1:** Ler a definição viva da função de validação de escopos (mesma lida na Task 1 do plano de analytics, se esse plano já tiver sido executado — senão repetir o processo).
- [ ] **Step 2:** Escrever e aplicar a migration adicionando os 2 escopos, com a condição de papel owner do criador do token.
- [ ] **Step 3:** `API_SCOPES` em `types.ts` + grupo `team` em `apiScopes.ts` (labels: "Ler equipe" / "Gerenciar equipe"; descrição do grupo deixando claro que só owners podem conceder esses escopos — confirmar que o `ScopePicker` já desabilita/esconde escopos que o usuário atual não pode conceder, ou adicionar essa checagem se não existir).
- [ ] **Step 4:** Rodar o teste de paridade de escopos.
- [ ] **Step 5:** Commit.

---

## Task 3: Rotas `GET /team/members`, `GET /team/invites`

**Files:**
- Create: `supabase/functions/_shared/api/routes/team.ts`
- Modify: `supabase/functions/_shared/api/routes/index.ts`
- Test: Create `supabase/functions/_shared/api/routes/team.test.ts`

**Interfaces:**
- Consumes: `api_list_org_members`, `api_list_org_invites` (Task 1).
- Produces: `teamRoutes: RouteDef[]`; `GET /team/members` e `GET /team/invites`, escopo `team:read`, rateClass `read`.

- [ ] **Step 1: Testes falhando** — incluir explicitamente um caso que serializa a resposta de `GET /team/invites` e confirma, via `assertEquals(Object.keys(item).includes('token'), false)` em cada item, que o campo nunca aparece — mesmo se a RPC um dia vazar a coluna por engano, a rota filtra no handler também (defesa em 2 camadas: RPC já não seleciona, handler também não repassa campo desconhecido).
- [ ] **Step 2: Rodar, confirmar falha.**
- [ ] **Step 3: Implementar os 2 handlers**, montando a resposta campo a campo (nunca `SELECT *`/spread cego do retorno da RPC — para garantir a defesa em 2 camadas do Step 1).
- [ ] **Step 4: Registrar em `index.ts`.**
- [ ] **Step 5: Rodar, confirmar passam.**
- [ ] **Step 6: Commit.**

---

## Task 4: Rotas de escrita — convidar, cancelar/reenviar convite

**Files:**
- Modify: `supabase/functions/_shared/api/routes/team.ts`
- Test: Modify `supabase/functions/_shared/api/routes/team.test.ts`

**Interfaces:**
- Consumes: Edge Function `invite-member` (chamada internamente, reusando sua lógica de envio de e-mail — confirmar na implementação se ela é invocável via `fetch` interno com um header de serviço, ou se a lógica precisa ser extraída para uma função compartilhada chamável tanto pela Edge Function original quanto pela rota nova — decisão do implementador, documentar a escolha no commit), `api_cancel_org_invite`, `api_resend_org_invite` (Task 1).
- Produces: `POST /team/invites` (body: `{email, role}`), `DELETE /team/invites/:id`, `POST /team/invites/:id/resend`, todos escopo `team:write`, rateClass `write`, idempotency conforme padrão de mutação já usado nas outras rotas de escrita (`smart-lists.ts` serve de modelo).

- [ ] **Step 1: Testes falhando** para os 3 endpoints: feliz, email duplicado/já convidado (mapeando pro mesmo erro que `invite-member` já produz), limite de plano de membros (`check_member_limit` retornando `false` → 402 `plan_limit`), ator sem papel owner → 403, convite inexistente/de outra org em `DELETE`/`resend` → 404.
- [ ] **Step 2: Rodar, confirmar falha.**
- [ ] **Step 3: Implementar os 3 handlers.**
- [ ] **Step 4: Rodar, confirmar passam.**
- [ ] **Step 5: Commit.**

---

## Task 5: Rotas de escrita — trocar papel, trocar permissões, remover membro

**Files:**
- Modify: `supabase/functions/_shared/api/routes/team.ts`
- Test: Modify `supabase/functions/_shared/api/routes/team.test.ts`

**Interfaces:**
- Consumes: `api_update_member_role`, `api_update_member_permissions`, `api_remove_org_member` (Task 1).
- Produces: `PATCH /team/members/:userId/role` (body `{role}`), `PATCH /team/members/:userId/permissions` (body `{permissions}`), `DELETE /team/members/:userId`, escopo `team:write`.

- [ ] **Step 1: Testes falhando**, incluindo os 2 casos do Review Focus (auto-remoção do dono único bloqueada; membro sem permissão bloqueado) e um caso de `PATCH .../permissions` confirmando que a GUC é sinalizada (se a Task 0 confirmou o bug histórico, este teste é a prova de que a versão `api_*` NÃO o reproduz — gravar e reler o valor real da coluna `permissions` depois da chamada, não só confiar no retorno `void` sem erro).
- [ ] **Step 2: Rodar, confirmar falha.**
- [ ] **Step 3: Implementar os 3 handlers.**
- [ ] **Step 4: Rodar, confirmar passam.**
- [ ] **Step 5: Commit.**

---

## Task 6: Documentação e artefatos gerados (Team)

**Files:**
- Create: `src/features/api/lib/reference/team.ts`
- Modify: `src/features/api/lib/reference/index.ts`
- Modify (gerados): `docs/api/routes.snapshot.json`, `docs/api/openapi.json`, `supabase/functions/_shared/mcp/tools.generated.ts`, `docs/mcp/tools.json`, `integrations/claude-skill-dizpara-leads/references/routes.md`
- Modify: `docs/api/README.md`, `README.md`

- [ ] **Step 1:** Documentar as 7 rotas em `reference/team.ts`, com nota explícita de que `token` nunca aparece em `GET /team/invites` e que todas as rotas de escrita exigem papel owner do ATOR por trás do token.
- [ ] **Step 2-5:** mesmo roteiro das Tasks de documentação anteriores (regenerar os 3 artefatos de teste, `gen_reference.py`, reconfirmar, atualizar os 2 READMEs).
- [ ] **Step 6:** Commit.

---

## Verificação final (todo o plano)

- [ ] `npx tsc -b` limpo.
- [ ] `deno test --allow-env --allow-read --allow-net` verde.
- [ ] `pnpm vitest run` verde.
- [ ] `pnpm build` limpo.
- [ ] Revisão de código no diff completo; fechar MAJOR/MINOR sem exceção — dar atenção especial a qualquer achado de segurança (owner-only, vazamento de token) nesta revisão, dado o histórico do projeto de bugs de autorização nesta MESMA área (RPCs dependentes de `auth.uid()`, trigger de `profiles` regredindo 3x).
- [ ] Deploy de backend e frontend; smoke test real: criar token com escopo `team:write` como owner de teste, exercitar convite→cancelamento, trocar papel de um membro de teste e trocar de volta, confirmar 403 com um token hipotético de não-owner (se possível simular), revogar o token de teste ao final.
