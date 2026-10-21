# Criar campanha via API pública + MCP — Fase 1 do roteiro de completude

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `POST /v1/campaigns` cria uma campanha de WhatsApp ou e-mail (não-sequência, não-recorrente) como rascunho ou agendada, com os mesmos controles anti-ban/agendamento do wizard da tela, reutilizando a mesma validação de elegibilidade de lead e o mesmo motor de disparo — e a tool MCP correspondente aparece automaticamente do mesmo contrato.

**Architecture:** O handler TS valida e resolve a entrada (schema whitelist, resolve destinatários de `lead_ids`/`group_id` para um `uuid[]` final, prévia de leads em risco); uma RPC nova `SECURITY DEFINER` (`api_create_campaign`) faz os INSERTs atômicos em `campaigns`/`campaign_recipients`, reaproveitando as invariantes dos triggers já existentes (`enforce_sequence_plan`, `protect_whatsapp_quota_fields`). Dispatch opcional reusa a MESMA lógica (extraída para uma função compartilhada) que `POST /campaigns/:id/dispatch` já usa — nunca um caminho de envio paralelo.

**Tech Stack:** Deno (Edge Function `api-v1`), PostgreSQL/Supabase (migration SQL), TypeScript (schema `_shared/api/validate.ts`), Vitest (referência/parity/manifesto MCP), Deno test (rota).

**Spec:** `docs/superpowers/specs/2026-10-21-api-mcp-completude-design.md`

## Global Constraints

- Reaproveitar sempre os MESMOS handlers/RPCs/triggers que a tela usa — nunca duplicar lógica de negócio (ex.: nunca reimplementar o disparo; sempre chamar a função de envio existente).
- Toda query ao banco no handler filtra `.eq('org_id', ctx.orgId)` — o gateway roda como `service_role` e ignora RLS.
- `api_create_campaign` é `SECURITY DEFINER`, `REVOKE ALL ... FROM PUBLIC, anon, authenticated` + `GRANT ... TO service_role` — NUNCA grantada para `authenticated` (não é chamável via `POST /rest/v1/rpc/...` por um usuário comum), então não precisa de `assert_org_payment_ok()` dentro dela — o portão de pagamento já vale no nível do gateway da API pública inteira.
- Maioria dos campos do corpo é `.optional()` com default igual ao da tela (ver tabela na Task 4). Só `name`, `channel` e exatamente UMA fonte de destinatário são obrigatórios.
- **Fora de escopo nesta fase (documentar explicitamente na referência, não implementar):** `campaign_type: 'sequence'` (sequência multicanal — schema `campaign_steps` complexo, fica pra depois), `smart_list_id` como fonte de destinatário (exigiria extrair o avaliador de regras de `smart-lists.ts`, fica pra depois), mídia (`media_url`/`media_type`) e mensagem interativa (`interactive`), campanhas recorrentes (`campaign_schedules`). Nenhum desses campos entra no schema desta rota — se o corpo trouxer um campo desconhecido, o validador já recusa com 400 (whitelist).
- `CREATE OR REPLACE FUNCTION` na migration SEMPRE cola a definição VIVA (`pg_get_functiondef`) das funções tocadas, nunca a de uma migration antiga — aqui isso só se aplica a `api_token_allowed_scopes()`/`api_profile_can_scope()` (Task 1), que já existem; `api_create_campaign` é função nova.
- Dry-run `BEGIN;`/`ROLLBACK;` via SSH antes de aplicar; `has_function_privilege` nas 4 roles conferido depois.

## Review Focus

- **Campanha WhatsApp sem template e sem `body_text`**: a rota tem que recusar com 400 antes de gravar qualquer linha — a tela nunca permite enviar vazio. (Task 4)
- **`group_id` apontando para um grupo vazio ou de outra org**: `0` destinatários resolvidos não pode virar uma campanha "fantasma" que passa a validação de `total_recipients > 0` só no `/dispatch` — a CRIAÇÃO já recusa com `errors.unprocessable` se a fonte resolvida está vazia. (Task 3)
- **`work_hours_start` preenchido sem `work_hours_end` (ou vice-versa)**: a tela sempre liga/desliga os dois juntos (um toggle só); a API recebendo só um dos dois tem que recusar, não gravar uma janela quebrada. (Task 4)
- **`dispatch: true` junto com `scheduled_at` preenchido**: pedir "dispare agora" E "agende pra depois" ao mesmo tempo é contraditório — 400, não um comportamento silencioso escolhendo um dos dois. (Task 4)
- **Token sem o escopo `campaigns:send` pedindo `dispatch: true`**: a campanha não pode ser criada E disparada por um token que só tem `campaigns:write` — recusar ANTES de criar (não criar o rascunho e falhar silenciosamente no disparo). (Task 6)

---

### Task 1: Escopo `campaigns:write` (TS + banco + testes de paridade)

**Files:**
- Modify: `supabase/functions/_shared/api/types.ts:16-28` (array `API_SCOPES`)
- Modify: `src/features/api/lib/apiScopes.ts:62-104` (array `API_SCOPE_DEFS`)
- Create: `supabase/migrations/624_api_create_campaign.sql` (este migration acumula TODO o backend da Task 1 e 2 — ver Task 2)
- Modify: `src/features/api/lib/__tests__/parity.test.ts:49` (nome do arquivo de migration lido)
- Modify: `supabase/functions/_shared/api/parity.test.ts:30,35` (nome do arquivo de migration lido)

**Interfaces:**
- Produz: `'campaigns:write'` como membro válido de `ApiScope` (`types.ts`) e de `API_SCOPE_IDS` (`apiScopes.ts`), usado pela Task 6 como `scope` da rota nova.

- [ ] **Step 1: Adicionar o escopo nos dois espelhos TS**

Em `types.ts`, no array `API_SCOPES`, adicionar `'campaigns:write'` logo após `'campaigns:read',` (antes de `'campaigns:send'` ou depois — manter a ordem lógica do grupo: `'campaigns:read', 'campaigns:write', 'campaigns:send',`).

Em `apiScopes.ts`, adicionar um `ApiScopeDef` novo logo após o de `campaigns:read` (linha 77):
```ts
{
  id: 'campaigns:write', group: 'campaigns', kind: 'write', label: 'Criar e editar campanhas',
  description: 'Criar campanhas de WhatsApp e e-mail como rascunho ou agendadas. Disparar continua exigindo o escopo Disparar e controlar campanhas.',
},
```

- [ ] **Step 2: Rodar os testes de paridade e confirmar que falham (a migration ainda não tem o escopo novo)**

Rodar: `pnpm exec vitest run src/features/api/lib/__tests__/parity.test.ts -t "campaigns:read"` ou o nome completo do teste `escopos: apiScopes.ts == api_token_allowed_scopes() (migration 571)`.
Esperado: FALHA (`API_SCOPE_IDS` tem um item a mais que o array lido da migration 571).

- [ ] **Step 3: Migration 624 — colar as definições VIVAS de `api_token_allowed_scopes()` e `api_profile_can_scope()` com o escopo novo**

Em `supabase/migrations/624_api_create_campaign.sql`, iniciar com `CREATE OR REPLACE FUNCTION public.api_token_allowed_scopes()` colando o corpo vivo da migration 571 (linha 236-254) + `'campaigns:write'` no array, na mesma posição da Task 1 Step 1. Em seguida `CREATE OR REPLACE FUNCTION public.api_profile_can_scope(...)` colando o corpo vivo da 571 (linha 256-284) + a linha `WHEN 'campaigns:write' THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_campaigns')` (mesma permissão de `campaigns:read`/`campaigns:send` — quem gerencia campanha cria, lê e dispara). Repetir os `REVOKE ALL ... FROM PUBLIC, anon, authenticated` + `GRANT ... TO service_role` das duas funções (mesmas assinaturas da 571, `CREATE OR REPLACE` preserva ACL mas reafirmar explicitamente, igual ao comentário da 571).

- [ ] **Step 4: Apontar os 3 testes de paridade pra migration 624 (não mais 571)**

Em `src/features/api/lib/__tests__/parity.test.ts:49` e `supabase/functions/_shared/api/parity.test.ts:30,35`, trocar `'571_api_gateway_support.sql'` por `'624_api_create_campaign.sql'`. (A partir de agora esta migration é a fonte viva das duas funções; a 571 permanece no histórico, imutável.)

- [ ] **Step 5: Dry-run da migration via SSH**

`BEGIN;` + colar o conteúdo da migration + `SELECT has_function_privilege('service_role', 'public.api_token_allowed_scopes()', 'EXECUTE');` (esperado `t`) + o mesmo pras 3 outras roles (esperado `f`) + `ROLLBACK;`.

- [ ] **Step 6: Rodar os testes de paridade e confirmar que passam**

Rodar: `pnpm exec vitest run src/features/api/lib/__tests__/parity.test.ts` e `deno test --allow-read --allow-env supabase/functions/_shared/api/parity.test.ts`.
Esperado: PASS nos 3 testes que mencionam escopos.

- [ ] **Step 7: Commit**

```bash
git add supabase/functions/_shared/api/types.ts src/features/api/lib/apiScopes.ts supabase/migrations/624_api_create_campaign.sql src/features/api/lib/__tests__/parity.test.ts supabase/functions/_shared/api/parity.test.ts
git commit -m "feat(api): adiciona escopo campaigns:write"
```

---

### Task 2: RPC `api_create_campaign` (migration 624, continuação)

**Files:**
- Modify: `supabase/migrations/624_api_create_campaign.sql` (acrescenta a RPC, na mesma migration da Task 1)

**Interfaces:**
- Produz: `public.api_create_campaign(p_org_id uuid, p_actor_id uuid, p_campaign jsonb, p_lead_ids uuid[]) RETURNS jsonb` — consumida pela Task 6 via `ctx.sb.rpc('api_create_campaign', {...})`.
- O jsonb de retorno tem o shape `{id uuid, status text, total_recipients int}`.
- Consome: nenhuma interface de task anterior (função nova, independente).

- [ ] **Step 1: Dry-run manual da RPC ANTES de escrever (entender as invariantes vivas)**

Via SSH, `SELECT pg_get_functiondef('public.enforce_sequence_plan'::regproc)` e `SELECT pg_get_functiondef('public.protect_whatsapp_quota_fields'::regproc)` — confirmar que nenhuma delas bloqueia um INSERT feito por `service_role` com `campaign_type` em `('prospecting','marketing')` e as colunas de cota (`whatsapp_quota_counted_at`/`_source`) OMITIDAS do INSERT (deixe o default do banco, nunca envie um valor pra essas colunas).

- [ ] **Step 2: Escrever a função `api_create_campaign` na migration 624**

Assinatura exata:
```sql
CREATE OR REPLACE FUNCTION public.api_create_campaign(
  p_org_id uuid, p_actor_id uuid, p_campaign jsonb, p_lead_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$ ... $$;
```

O corpo faz, nesta ordem:
1. `IF array_length(p_lead_ids, 1) IS NULL OR array_length(p_lead_ids, 1) = 0 THEN RAISE EXCEPTION 'A campanha precisa de ao menos um destinatário' USING ERRCODE = 'check_violation'; END IF;` (defesa em profundidade — o handler TS já valida isso antes de chamar).
2. `INSERT INTO public.campaigns (org_id, name, channel, campaign_type, subject, body_text, status, scheduled_at, whatsapp_instance_id, email_config_id, whatsapp_template_id, message_mode, template_bindings, total_recipients, daily_limit, send_speed, random_interval, send_optout_footer, work_hours_start, work_hours_end, end_at, created_by) SELECT p_org_id, p_campaign->>'name', ... , array_length(p_lead_ids,1), ... RETURNING id INTO v_campaign_id;` — todo campo lido de `p_campaign->>'chave'`/`(p_campaign->>'chave')::tipo`, com `COALESCE` pro default quando a chave não vier (a Task 4 já aplicou os defaults no TS antes de montar `p_campaign`, então aqui é só repasse — não reimplemente default aqui, pra não ter dois lugares decidindo o mesmo valor).
3. `status`: `CASE WHEN p_campaign->>'scheduled_at' IS NOT NULL THEN 'agendada' ELSE 'rascunho' END` (nunca aceitar `status` vindo de `p_campaign` — é sempre derivado, igual à tela).
4. `INSERT INTO public.campaign_recipients (campaign_id, lead_id, status) SELECT v_campaign_id, unnest(p_lead_ids), 'pendente';` (mesmo shape mínimo que a tela usa — `org_id` é preenchido por trigger, confirmar isso no Step 1 do dry-run também).
5. `RETURN jsonb_build_object('id', v_campaign_id, 'status', v_status, 'total_recipients', array_length(p_lead_ids,1));`

- [ ] **Step 3: REVOKE/GRANT**

```sql
REVOKE ALL ON FUNCTION public.api_create_campaign(uuid, uuid, jsonb, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_create_campaign(uuid, uuid, jsonb, uuid[]) TO service_role;
```

Terminar a migration com `NOTIFY pgrst, 'reload schema';`.

- [ ] **Step 4: Dry-run completo da migration + teste funcional manual via SSH**

`BEGIN;` + aplicar a migration inteira (Task 1 + Task 2) + `SELECT public.api_create_campaign('<org de teste>', '<user de teste>', '{"name":"QA plano","channel":"whatsapp","whatsapp_instance_id":"<id>","body_text":"oi","send_speed":"medio","daily_limit":100,"random_interval":true,"send_optout_footer":true,"work_hours_start":"08:00","work_hours_end":"18:00"}'::jsonb, ARRAY['<lead_id de teste>']::uuid[]);` — confirmar que devolve o jsonb esperado e que `SELECT * FROM campaigns WHERE id = '<id devolvido>'` tem `status='rascunho'`, `total_recipients=1`. `ROLLBACK;` (nunca deixar essa linha de teste em produção).

- [ ] **Step 5: `has_function_privilege` nas 4 roles**

`SELECT has_function_privilege(r, 'public.api_create_campaign(uuid,uuid,jsonb,uuid[])', 'EXECUTE') FROM unnest(ARRAY['public','anon','authenticated','service_role']) r;` — esperado `f,f,f,t`.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/624_api_create_campaign.sql
git commit -m "feat(api): RPC api_create_campaign"
```

---

### Task 3: Resolução de destinatários (`lead_ids` | `group_id`) + prévia de risco

**Files:**
- Modify: `supabase/functions/_shared/api/routes/campaigns.ts` (novas funções privadas)
- Test: `supabase/functions/_shared/api/routes/campaigns.test.ts` (novos casos, mesmo arquivo)

**Interfaces:**
- Produz: `resolveRecipientLeadIds(ctx: ApiContext, body: { lead_ids?: string[]; group_id?: string }): Promise<string[]>` — lança `errors.invalid` se nem um nem outro vier (ou os dois juntos), `errors.notFound('Grupo')` se `group_id` não existe na org, `errors.unprocessable` se a fonte resolve pra 0 leads. Usada pela Task 6.
- Produz: `previewAtRiskRecipients(ctx: ApiContext, leadIds: readonly string[], channel: 'whatsapp' | 'email'): Promise<{ count: number; lead_ids: string[] }>` — nunca lança; `lead_ids` capado em 50 itens. Usada pela Task 6.

- [ ] **Step 1: Escrever os testes (Deno) para `resolveRecipientLeadIds`**

Em `campaigns.test.ts`, usando `makeFakeSb`/`makeTestContext` do `test-utils.ts` (mesmo padrão já usado no arquivo):
```ts
Deno.test('resolveRecipientLeadIds: lead_ids direto, dedupe e minúsculas', async () => {
  // ctx com body { lead_ids: ['AAA...', 'aaa...'] } -> devolve 1 id, minúsculo
})
Deno.test('resolveRecipientLeadIds: nem lead_ids nem group_id -> errors.invalid', async () => { ... })
Deno.test('resolveRecipientLeadIds: lead_ids E group_id juntos -> errors.invalid', async () => { ... })
Deno.test('resolveRecipientLeadIds: group_id de outra org -> errors.notFound', async () => { ... })
Deno.test('resolveRecipientLeadIds: group_id existente mas sem membros -> errors.unprocessable', async () => { ... })
Deno.test('resolveRecipientLeadIds: group_id resolve membros (mesmo filtro GROUPABLE_RADAR_STATUS de groups.ts)', async () => { ... })
```

- [ ] **Step 2: Rodar os testes e confirmar que falham**

`deno test --allow-env --allow-read _shared/api/routes/campaigns.test.ts` — esperado FALHA (`resolveRecipientLeadIds is not defined`).

- [ ] **Step 3: Implementar `resolveRecipientLeadIds`**

`lead_ids` presente: dedupe (`Array.from(new Set(ids.map(id => id.toLowerCase())))`), confirmar que todos existem NA ORG e não estão LGPD-apagados (mesma consulta de `assertLeadsGroupable` em `groups.ts:208-230`, sem a checagem de `radar_status` — campanha pode mandar pra oportunidade de Radar já aceita OU lead normal, igual ao grupo; reusar a mesma constante `GROUPABLE_RADAR_STATUS` importada de `groups.ts` em vez de duplicá-la).
`group_id` presente: `requireGroup`-like (existe nesta org) + consulta em `lead_group_members` igual à `GET /groups/:id/members` (`groups.ts:402-409`, sem paginação — todos os membros).
Nem um nem outro, ou os dois: `throw errors.invalid('Informe exatamente um destinatário: lead_ids ou group_id.')`.
Resultado vazio: `throw errors.unprocessable('Nenhum destinatário elegível foi encontrado.')`.

- [ ] **Step 4: Rodar os testes e confirmar que passam**

- [ ] **Step 5: Implementar `previewAtRiskRecipients`**

Chama `ctx.sb.rpc('get_at_risk_recipient_ids', { p_lead_ids: leadIds, p_channel: channel })`; em erro, loga e devolve `{ count: 0, lead_ids: [] }` (nunca bloqueia a criação por causa da prévia — é só informativo).

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/api/routes/campaigns.ts supabase/functions/_shared/api/routes/campaigns.test.ts
git commit -m "feat(api): resolução de destinatários e prévia de risco para criação de campanha"
```

---

### Task 4: Grant em `get_at_risk_recipient_ids` para `service_role`

**Files:**
- Create: `supabase/migrations/625_grant_at_risk_recipients_service_role.sql`

A função (migration 337) é `SECURITY INVOKER`, sem `my_org_id()`/`auth.uid()` — filtra só por `id = ANY(p_lead_ids)`, então é segura de chamar como `service_role` DESDE QUE o chamador já tenha confirmado que os `p_lead_ids` são da própria org (a Task 3 confirma isso ao resolver os destinatários). Hoje só tem `GRANT ... TO authenticated` — falta `service_role`.

- [ ] **Step 1: Migration**

```sql
GRANT EXECUTE ON FUNCTION public.get_at_risk_recipient_ids(uuid[], text) TO service_role;
NOTIFY pgrst, 'reload schema';
```

- [ ] **Step 2: Dry-run via SSH**

`BEGIN;` + aplicar + `SELECT has_function_privilege('service_role', 'public.get_at_risk_recipient_ids(uuid[],text)', 'EXECUTE');` (esperado `t`) + `ROLLBACK;`.

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/625_grant_at_risk_recipients_service_role.sql
git commit -m "fix(api): concede EXECUTE de get_at_risk_recipient_ids a service_role"
```

---

### Task 5: Extrair o disparo em função reutilizável

**Files:**
- Modify: `supabase/functions/_shared/api/routes/campaigns.ts:425-457` (função `dispatchCampaign`)

**Interfaces:**
- Produz: `performDispatch(ctx: ApiContext, campaign: ActionRow, extra?: Record<string, unknown>): Promise<ApiResult>` — contém TODO o corpo atual de `dispatchCampaign` a partir de `await takeDispatchLock(...)` (a resolução de `id`/`requireOwnerOrAdmin`/`loadActionRow`/`assertDispatchable`/`assertSendReady` fica no CALLER, porque a Task 6 precisa rodar essas mesmas checagens ANTES de decidir se cria a campanha, não depois). `extra`, quando presente, é mesclado no objeto de resposta final (usado só pela Task 6 para incluir `skipped_at_risk`; a chamada existente em `dispatchCampaign` não passa nada, comportamento idêntico ao de hoje).
- Consumida pela Task 6 (criação com `dispatch: true`) e pela própria rota `/dispatch` já existente (que passa a chamar `performDispatch` depois de suas próprias checagens, sem duplicar o corpo).

- [ ] **Step 1: Rodar a suíte de testes existente e anotar o resultado (baseline antes do refactor)**

`deno test --allow-env --allow-read _shared/api/routes/campaigns.test.ts` — anotar quantos testes passam (não deve mudar depois do refactor, é só extração).

- [ ] **Step 2: Extrair `performDispatch`**

Mover o corpo de `dispatchCampaign` (linhas 433-456: o `UPDATE started_by`, o `try/invokeSendFunction/catch`, o `readCurrentState`, o `ctx.audit`, o `return accepted(...)`) para uma função nova `performDispatch(ctx, campaign, extra)`. `dispatchCampaign` vira:
```ts
async function dispatchCampaign(ctx: ApiContext): Promise<ApiResult> {
  const id = requireUuid(ctx.params.id, 'ID da campanha')
  await requireOwnerOrAdmin(ctx, 'disparar')
  const campaign = await loadActionRow(ctx, id)
  assertDispatchable(ctx, campaign)
  await assertSendReady(ctx, campaign)
  await takeDispatchLock(ctx, id)
  return performDispatch(ctx, campaign)
}
```

- [ ] **Step 3: Rodar a suíte de novo e confirmar que o resultado é IDÊNTICO ao baseline do Step 1**

Nenhum teste deve mudar de comportamento — é refactor puro.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/_shared/api/routes/campaigns.ts
git commit -m "refactor(api): extrai performDispatch para reuso na criação de campanha"
```

---

### Task 6: Schema do corpo + rota `POST /campaigns`

**Files:**
- Modify: `supabase/functions/_shared/api/routes/campaigns.ts` (schema novo + handler novo + `campaignRoutes` array + comentário de cabeçalho do arquivo)
- Test: `supabase/functions/_shared/api/routes/campaigns.test.ts`

**Interfaces:**
- Consome: `resolveRecipientLeadIds`, `previewAtRiskRecipients` (Task 3); `performDispatch` (Task 5); `requireOwnerOrAdmin`, `loadActionRow`, `assertSendReady`, `assertDispatchable`, `takeDispatchLock` (já existentes no arquivo).
- Produz: rota `POST /campaigns`, registrada em `campaignRoutes`.

**Campos do schema `createCampaignSchema` (todos via `s.*` de `validate.ts`):**

| Campo | Tipo/validação | Obrigatório | Default se omitido |
|---|---|---|---|
| `name` | `s.string({min:1,max:200})` | sim | — |
| `channel` | `s.enum(['whatsapp','email'])` | sim | — |
| `lead_ids` | `s.array(s.uuid(),{min:1,max:20000,unique:true}).optional()` | não* | — |
| `group_id` | `s.uuid().optional()` | não* | — |
| `campaign_type` | `s.enum(['prospecting','marketing']).optional()` | não | `'marketing'` |
| `whatsapp_instance_id` | `s.uuid().optional()` | não** | auto-seleciona se a org tem exatamente 1 instância `connected` |
| `email_config_id` | `s.uuid().optional()` | não** | auto-seleciona se a org tem exatamente 1 config |
| `whatsapp_template_id` | `s.uuid().optional()` | não | `null` |
| `message_mode` | `s.enum(['template','free']).optional()` | não | `'template'` se `whatsapp_template_id` vier, senão `'free'` |
| `template_bindings` | `s.json().optional()` | não | `null` |
| `subject` | `s.string({max:200}).optional()` | sim se `channel==='email'` | — |
| `body_text` | `s.string({max:4096}).optional()` | sim se `channel==='email'` OU (`channel==='whatsapp'` e sem `whatsapp_template_id`) | — |
| `send_speed` | `s.enum(['muito_lento','lento','medio','rapido']).optional()` | não | `'medio'` |
| `daily_limit` | `s.integer({min:1,max:9999}).nullable().optional()` | não | `100` |
| `random_interval` | `s.boolean().optional()` | não | `true` |
| `send_optout_footer` | `s.boolean().optional()` | não | `true` |
| `work_hours_start` | `s.string({pattern:/^([01]\d\|2[0-3]):[0-5]\d$/}).nullable().optional()` | não*** | `'08:00'` |
| `work_hours_end` | idem | não*** | `'18:00'` |
| `end_at` | `s.datetime().nullable().optional()` | não | `null` |
| `scheduled_at` | `s.datetime().nullable().optional()` | não | `null` (= rascunho imediato) |
| `dispatch` | `s.boolean().optional()` | não | `false` |

\* exatamente um de `lead_ids`/`group_id` (Task 3 valida).
\** se a org tem 0 ou 2+ instâncias/configs do canal escolhido e nenhum id foi informado, `errors.invalid('Informe whatsapp_instance_id: a organização tem mais de uma conexão de WhatsApp (ou nenhuma).')` (mensagem análoga pra e-mail).
\*** ambos `null`/omitidos juntos = sem janela (`work_hours_start`/`end` ficam `NULL` no banco); um presente sem o outro = 400.

- [ ] **Step 1: Escrever os testes da rota (Deno), cobrindo o Review Focus inteiro**

Em `campaigns.test.ts`:
```ts
Deno.test('POST /campaigns: cria rascunho de WhatsApp com defaults', async () => { ... })
Deno.test('POST /campaigns: whatsapp sem template e sem body_text -> 400 invalid_request', async () => { ... })
Deno.test('POST /campaigns: work_hours_start sem work_hours_end -> 400 invalid_request', async () => { ... })
Deno.test('POST /campaigns: dispatch=true com scheduled_at preenchido -> 400 invalid_request', async () => { ... })
Deno.test('POST /campaigns: dispatch=true sem escopo campaigns:send -> 403 insufficient_scope, NADA é criado', async () => { ... })
Deno.test('POST /campaigns: group_id resolve para 0 leads -> 422 unprocessable, NADA é criado', async () => { ... })
Deno.test('POST /campaigns: scheduled_at preenchido -> status agendada', async () => { ... })
Deno.test('POST /campaigns: campo desconhecido (ex. media_url) -> 400 invalid_request (whitelist)', async () => { ... })
Deno.test('POST /campaigns: campaign_type sequence -> 400 invalid_request (enum não aceita)', async () => { ... })
Deno.test('POST /campaigns: dispatch=true com escopo e papel certos -> chama performDispatch (fetch mockado), resposta 202', async () => { ... })
```

Usar `everyCallScopedToOrg`/`insertsCarryOrg` (já existentes em `test-utils.ts`) pra confirmar que o INSERT e a resolução de grupo/instância nunca vazam pra outra org.

- [ ] **Step 2: Rodar os testes e confirmar que falham**

- [ ] **Step 3: Implementar `createCampaignSchema` e `createCampaign(ctx)`**

Sequência do handler:
1. `const body = createCampaignSchema.parse(await ctx.body())`.
2. Validações cruzadas (Review Focus): `channel==='email'` exige `subject`+`body_text`, `channel==='whatsapp'` sem `whatsapp_template_id` exige `body_text`, `work_hours_start`/`end` ambos ou nenhum, `dispatch && scheduled_at` juntos → `errors.invalid`.
3. Se `dispatch === true`: `if (!ctx.scopes.has('campaigns:send')) throw errors.insufficientScope('campaigns:send')` ANTES de qualquer escrita.
4. Resolver `whatsapp_instance_id`/`email_config_id` (auto-seleção se omitido e a org tem exatamente 1 — consulta simples em `whatsapp_instances`/`email_configs` filtrada por org e, pro WhatsApp, `status='connected'`).
5. `const leadIds = await resolveRecipientLeadIds(ctx, body)` (Task 3).
6. `const atRisk = await previewAtRiskRecipients(ctx, leadIds, body.channel)` (Task 3).
7. `const result = unwrap(await ctx.sb.rpc('api_create_campaign', { p_org_id: ctx.orgId, p_actor_id: ctx.userId, p_campaign: {...campos resolvidos com default aplicado...}, p_lead_ids: leadIds }))` (Task 2).
8. `ctx.audit({ action: 'campaign_created', entityName: body.name, metadata: { campaign_id: result.id, channel: body.channel, recipient_count: leadIds.length } })`.
9. Se `!body.dispatch`: `return created({ ...result, skipped_at_risk: atRisk })`.
10. Se `body.dispatch === true` e `result.status === 'rascunho'`: carregar `campaign = await loadActionRow(ctx, result.id)`, `await requireOwnerOrAdmin(ctx, 'disparar')`, `assertDispatchable(ctx, campaign)` (sempre passa, acabou de ser criada em rascunho — mas reusa a MESMA checagem, nunca um atalho), `await assertSendReady(ctx, campaign)`, `await takeDispatchLock(ctx, result.id)`, `return performDispatch(ctx, campaign, { skipped_at_risk: atRisk })` (Task 5).

- [ ] **Step 4: Registrar a rota em `campaignRoutes`**

```ts
defineRoute({
  method: 'POST',
  path: '/campaigns',
  scope: 'campaigns:write',
  rateClass: 'write',
  idempotency: 'optional',
  summary: 'Cria uma campanha de WhatsApp ou e-mail como rascunho ou agendada',
  handler: createCampaign,
}),
```
Inserir logo após a rota `GET /campaigns` no array (antes de `GET /campaigns/:id`), mantendo a ordem list→create→get→recipients→dispatch→pause→resume→restart.

- [ ] **Step 5: Atualizar o comentário de cabeçalho do arquivo**

O comentário em `campaigns.ts:1-4` afirma hoje "A API v1 NÃO cria campanhas". Reescrever para refletir a nova realidade: a API cria campanhas simples (não-sequência, não-recorrente, sem mídia/interativa) — ver a lista de "fora de escopo" documentada na referência (Task 7).

- [ ] **Step 6: Rodar os testes e confirmar que todos passam**

`deno test --allow-env --allow-read _shared/api/routes/campaigns.test.ts`.

- [ ] **Step 7: Commit**

```bash
git add supabase/functions/_shared/api/routes/campaigns.ts supabase/functions/_shared/api/routes/campaigns.test.ts
git commit -m "feat(api): rota POST /campaigns (criar campanha)"
```

---

### Task 7: Referência da API + manifesto MCP

**Files:**
- Modify: `src/features/api/lib/reference/campaigns.ts` (novo endpoint no `campaignsDoc.endpoints`, descrição do recurso atualizada)
- Modify: `supabase/functions/_shared/mcp/tools.generated.ts` (regenerado, não editado à mão)
- Modify: `docs/mcp/tools.json` (regenerado)
- Test: suíte de paridade/manifesto já existente em `src/features/api/lib/__tests__/` (confirmar os nomes exatos dos arquivos ao abrir a pasta — já existem `parity.test.ts` e o teste de snapshot do manifesto, citados em `mcpTools.ts`)

- [ ] **Step 1: Atualizar `campaignsDoc`**

Em `src/features/api/lib/reference/campaigns.ts`: mudar `description` do recurso (linha 210, hoje diz "A API v1 não cria campanhas") pra explicar o novo endpoint e o que fica de fora (sequência, recorrência, group/smart_list, mídia, interativa). Adicionar um endpoint `campaigns-create` em `endpoints` (logo após `campaigns-list`), espelhando EXATAMENTE `method`, `path`, `scope`, `rateClass`, `idempotency`, `summary` da rota (Task 6) + `params` (corpo) + `responseExample` + lista de `errors` cobrindo os 400/402/403/404/409/422 do Review Focus.

- [ ] **Step 2: Regenerar o manifesto MCP**

Rodar o comando documentado no cabeçalho de `src/features/api/lib/mcpTools.ts` (`UPDATE_MCP_TOOLS=1 pnpm exec vitest run ...`) — confirma que `tools.generated.ts` e `docs/mcp/tools.json` ganham `dizpara_campaigns_create`.

- [ ] **Step 3: Rodar a suíte de paridade/manifesto completa**

`pnpm exec vitest run src/features/api/lib/__tests__/` — confirmar que a suíte de paridade rota↔referência e a de referência↔manifesto passam sem a env var `UPDATE_MCP_TOOLS` (modo de verificação, não de regeneração).

- [ ] **Step 4: Commit**

```bash
git add src/features/api/lib/reference/campaigns.ts supabase/functions/_shared/mcp/tools.generated.ts docs/mcp/tools.json
git commit -m "docs(api): referência e manifesto MCP de POST /campaigns"
```

---

### Task 8: Revisão, deploy e QA ao vivo

Sem código novo — segue o padrão de "como cada fase é executada" do spec (`docs/superpowers/specs/2026-10-21-api-mcp-completude-design.md`).

- [ ] **Step 1:** `tsc -b` + `pnpm build` limpos; `pnpm test` com TODOS os arquivos (conferir `Test Files N passed (N)`, não só "passed") num checkout de caminho curto; `deno test --allow-env --allow-read supabase/functions/_shared/` verde.
- [ ] **Step 2:** Rodar `security-reviewer`, `database-reviewer`, `code-reviewer` no diff desta fase (Tasks 1-7). Fechar todo MAJOR/MINOR antes de prosseguir; confirmar o fechamento com nova rodada do mesmo revisor.
- [ ] **Step 3:** Deploy backend por SSH: subir `_shared/api/routes/campaigns.ts`, `_shared/api/types.ts` (se tocado) ANTES de qualquer `index.ts`; aplicar as migrations 624/625 (dry-run já feito nas Tasks 1/2/4); conferir md5 repo×servidor (CRLF normalizado); boot-health-check de `api-v1` e `mcp-v1`.
- [ ] **Step 4:** QA ao vivo em produção via MCP real (token de teste existente): `dizpara_campaigns_create` com `lead_ids` (caminho feliz, rascunho), com `group_id`, com `dispatch: true` numa org de teste de verdade (confirmar que dispara de fato, reusando o mesmo fluxo já testado nesta sessão para WhatsApp Evolution e Meta oficial), e um caso de erro proposital (instância inexistente → 400/422; `work_hours_start` sem `end` → 400). Confirmar isolamento cross-org (tentar `group_id` de outra org → 404) e que o token sem `campaigns:write` recebe 403 `insufficient_scope`.
- [ ] **Step 5:** Atualizar `docs/mcp/README.md` (nova tool na tabela de categorias), `CLAUDE.md`/`ARQUITETURA.md` se surgir algum padrão/armadilha nova durante a implementação, e a memória do dono com o estado desta fase.
