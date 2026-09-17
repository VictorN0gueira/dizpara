# Superadmin — Transferir Membro Entre Orgs — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dar ao superadmin um caminho seguro e atômico pra mover um usuário existente de uma org pra outra, tratando corretamente tudo que hoje ficaria órfão ou quebrado cross-org (leads atribuídos, favoritos, campanhas recorrentes dependentes).

**Architecture:** Duas RPCs novas em Postgres (`admin_preview_member_transfer` só leitura, `admin_transfer_member` atômica) por trás de uma ação nova no dispatcher já existente `admin-actions/index.ts`, seguindo exatamente o padrão de `createOrgMember`/`deleteUser`/`updateUserProfile` já em produção. Frontend: um modal novo em `AdminOrgDetail.tsx` que reusa o `MemberPermissionsPanel` já existente (da tela de configurações do próprio cliente) pra escolher permissões, com confirmação por digitação (mesmo padrão de "Excluir organização").

**Tech Stack:** React 18 + TypeScript + Vite + Tailwind (frontend); Supabase self-hosted — Postgres (PL/pgSQL, RLS) + Edge Functions Deno (backend).

---

## Contexto operacional (repita em toda tarefa que precisar)

- Próxima migration livre: **502**. Confirme com `ls supabase/migrations | tail -3` antes de criar a próxima, caso outra tarefa já tenha consumido um número.
- Org de teste principal: `1ebf2337-4e4e-4180-839b-3da2a7218f77` ("DizPara Admin"). **Nunca** orgs de cliente real (`Josiane` = `a3d37c1b-2b0a-43b0-b7fe-6f68048fce2a`, `DizPara`/joaovictor = `d4b012c5-a1ca-401b-b00d-28f732cc364b`).
- `npx tsc --noEmit -p .` é no-op neste repo — use sempre `pnpm build`.
- `deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read=supabase/functions --permit-no-files supabase/functions` roda a suíte inteira.
- Toda migration: dry-run em transação (`BEGIN;` ... conferir ... `ROLLBACK;`) via SSH antes de aplicar de verdade — mas a aplicação real só acontece na Tarefa 6, nunca antes.
- Depois de aplicar migration com RPC nova: `has_function_privilege` ao vivo pras 3 roles (`public`, `anon`, `authenticated`) — nunca confiar no texto da migration. Duas RPCs do bloco anterior (Inteligência de Receita) passaram por revisão de código completa e só quebraram quando chamadas de verdade contra o Postgres real — **toda RPC nova deste plano precisa de uma chamada real via curl na Tarefa 6, não só verificação de grants**.
- `cron.unschedule('nome' text)` é no-op silencioso neste projeto — sempre buscar `jobid` por nome e usar `cron.unschedule(jobid bigint)`.
- Commits em português, `Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>`.

---

## Estrutura de arquivos

**Migrations novas:**
- `supabase/migrations/502_transfer_member_schema.sql` — altera o `CHECK` de `campaign_schedules.disabled_reason` e reagenda o cron de retenção de `org_activity_log` incluindo os 2 `event_type` novos.
- `supabase/migrations/503_transfer_member_rpcs.sql` — as duas RPCs (`admin_preview_member_transfer`, `admin_transfer_member`).

**Backend a alterar:**
- `supabase/functions/admin-actions/index.ts` — nova função `transferMember` + novo `case 'transfer_member'` no dispatcher.

**Frontend novo:**
- `src/features/admin/components/TransferMemberDialog.tsx` — o modal inteiro (seleção de org destino, papel, permissões via `MemberPermissionsPanel` reusado, prévia de impacto, confirmação por digitação, execução).

**Frontend a alterar:**
- `src/shared/types/database.ts` — acrescenta `'transfer_member'` ao union `AdminAction`.
- `src/features/admin/AdminOrgDetail.tsx` — novo botão "Mover para outra org" por linha de membro (oculto pro dono), abre `TransferMemberDialog`.
- `src/features/settings/components/ActivityLogSection.tsx` — acrescenta as 2 entradas novas em `EVENT_CONFIG` e `renderDetail`, pra quem olhar a atividade da própria org (velha ou nova) ver um rótulo legível em vez do texto cru do `event_type`.

---

### Task 1: Migration de schema — CHECK constraint + retenção do activity log

**Files:**
- Create: `supabase/migrations/502_transfer_member_schema.sql`

- [x] **Step 1: Confirmar o nome real da constraint no banco (ao vivo, na Tarefa 6 — aqui só prepare o SQL defensivo)**

A constraint de `campaign_schedules.disabled_reason` é anônima (`CHECK` inline, sem `CONSTRAINT nome`) — o Postgres a nomeia automaticamente como `campaign_schedules_disabled_reason_check`. Escreva a migration já assumindo esse nome padrão, mas com uma consulta de segurança embutida como comentário pra conferir na Tarefa 6 antes de aplicar:

```sql
-- Antes de aplicar de verdade (Tarefa 6), confirme o nome real com:
-- SELECT conname FROM pg_constraint WHERE conrelid = 'campaign_schedules'::regclass
--   AND contype = 'c' AND conname LIKE '%disabled_reason%';
```

- [x] **Step 2: Escrever a migration completa**

Crie `supabase/migrations/502_transfer_member_schema.sql`:

```sql
-- Migration 502 — schema de apoio pra "transferir membro entre orgs":
-- (1) campaign_schedules.disabled_reason ganha um valor novo pra identificar
-- campanhas pausadas por transferência de membro (a campanha resolve sua
-- audiência a partir de lead_favorites do usuário em favorites_user_id --
-- se ele for movido de org, a campanha precisa parar sem apagar nada, pra
-- alguém da org antiga perceber e reconfigurar); (2) os 2 event_type novos
-- de org_activity_log (member_transferred_out/in) entram na retenção de
-- 365 dias, junto dos outros eventos de gestão de equipe -- sem isso, cairiam
-- no padrão de 60 dias por esquecimento, exatamente o incidente já
-- documentado no CLAUDE.md (migration 499, job de cron que nunca foi
-- consolidado de verdade).

-- ─── 1. CHECK de campaign_schedules.disabled_reason ────────────────────────
-- Constraint é anônima -- nome gerado pelo Postgres. Cola a lista INTEIRA de
-- valores já existentes (nunca reescrever um CHECK/CASE grande sem colar o
-- conteúdo anterior por completo -- lição do plan_resource_limit(),
-- CLAUDE.md) + o valor novo 'member_transferred'.
ALTER TABLE public.campaign_schedules
  DROP CONSTRAINT IF EXISTS campaign_schedules_disabled_reason_check;

ALTER TABLE public.campaign_schedules
  ADD CONSTRAINT campaign_schedules_disabled_reason_check
  CHECK (disabled_reason IS NULL OR disabled_reason IN (
    'user', 'max_occurrences', 'ends_at', 'consecutive_failures',
    'consecutive_skips', 'plan_downgrade', 'member_transferred'
  ));

-- ─── 2. Retenção de org_activity_log (mesmo padrão da migration 499) ───────
-- cron.unschedule('nome' text) é no-op silencioso neste projeto (filtra por
-- username, migrations rodam como role diferente de quem criou o job) --
-- sempre buscar jobid pelo nome primeiro e usar cron.unschedule(jobid bigint).
DO $$
DECLARE
  v_jobid bigint;
BEGIN
  SELECT jobid INTO v_jobid FROM cron.job WHERE jobname = 'cleanup-org-activity-log';
  IF v_jobid IS NOT NULL THEN
    PERFORM cron.unschedule(v_jobid);
  END IF;
END $$;

SELECT cron.schedule(
  'cleanup-org-activity-log',
  '0 3 * * *',
  $cron$
  DELETE FROM public.org_activity_log
  WHERE (
    (event_type IN (
      'plan_purchased', 'extra_leads_purchased', 'extra_ai_purchased',
      'extra_whatsapp_campaigns_purchased',
      'member_invited', 'member_removed', 'member_role_changed',
      'member_transferred_out', 'member_transferred_in',
      'account_data_exported', 'terms_accepted', 'lgpd_rectification_requested',
      'subscription_cancel_requested', 'subscription_reactivated'
    ) AND created_at < NOW() - INTERVAL '365 days')
    OR
    (event_type NOT IN (
      'plan_purchased', 'extra_leads_purchased', 'extra_ai_purchased',
      'extra_whatsapp_campaigns_purchased',
      'member_invited', 'member_removed', 'member_role_changed',
      'member_transferred_out', 'member_transferred_in',
      'account_data_exported', 'terms_accepted', 'lgpd_rectification_requested',
      'subscription_cancel_requested', 'subscription_reactivated'
    ) AND created_at < NOW() - INTERVAL '60 days')
  );
  $cron$
);
```

- [x] **Step 3: Verificação local (sintática, sem aplicar em produção)**

Leia o arquivo de volta e confirme visualmente que:
- A lista de valores do `CHECK` tem as 6 originais (`user, max_occurrences, ends_at, consecutive_failures, consecutive_skips, plan_downgrade`) + `member_transferred` — 7 no total, nenhuma removida.
- A lista de retenção de 365 dias tem as 12 originais (migration 499) + `member_transferred_out`, `member_transferred_in` — 14 no total, **nas DUAS ocorrências** da lista dentro do `DELETE` (a do `IN` de 365 dias e a do `NOT IN` de 60 dias — as duas listas precisam ser idênticas, é assim que a 499 já funciona: "tipo está na lista → 365 dias; não está → 60 dias"). (Correção de contagem feita na Tarefa 1, 2026-09-16 — o SQL sempre esteve certo, só a contagem descrita aqui estava errada.)

Não é possível rodar `deno check`/`pnpm build` pra validar SQL — a única verificação aqui é leitura cuidadosa. **Não aplique esta migration em nenhum banco agora** — isso é exclusivo da Tarefa 6.

- [x] **Step 4: Commit**

```bash
git add supabase/migrations/502_transfer_member_schema.sql
git commit -m "$(cat <<'EOF'
feat(admin): schema de apoio para transferir membro entre orgs

Novo valor 'member_transferred' no CHECK de campaign_schedules.disabled_reason
(pausar campanha recorrente cujo favorites_user_id foi transferido, sem
apagar) e os 2 event_type novos (member_transferred_out/in) na retencao de
365 dias do cron cleanup-org-activity-log -- mesma lista da migration 499,
so acrescentando os 2 tipos novos nas duas ocorrencias (365d e 60d).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: As 2 RPCs — `admin_preview_member_transfer` e `admin_transfer_member`

**Files:**
- Create: `supabase/migrations/503_transfer_member_rpcs.sql`

- [x] **Step 1: Escrever a migration completa**

Crie `supabase/migrations/503_transfer_member_rpcs.sql`:

```sql
-- Migration 503 — RPCs de "transferir membro entre orgs".
-- admin_preview_member_transfer: só leitura, calcula o impacto (quantos
-- leads/favoritos/campanhas seriam afetados) e se a transferência está
-- bloqueada, ANTES de executar de verdade -- alimenta a tela de confirmação.
-- admin_transfer_member: atômica (uma função PL/pgSQL só -- Postgres já
-- garante tudo-ou-nada dentro dela, sem precisar de BEGIN/COMMIT manual).
-- Mesmo raciocínio de admin_backfill_snapshot_from_invoices (Bloco A,
-- Inteligência de Receita): mutações relacionadas que precisam ser
-- tudo-ou-nada vivem dentro de uma função de banco, não espalhadas em
-- múltiplas chamadas REST separadas da Edge Function.
--
-- Travas de bloqueio (aplicadas nas duas RPCs, pra prévia e execução nunca
-- divergirem sobre se algo é permitido):
--   'same_org'                       -- já está na org destino
--   'is_owner'                       -- dono não pode ser transferido
--                                        (precisa trocar o papel antes --
--                                        mesmo espírito de update_member_role/
--                                        remove_org_member, migration 245,
--                                        que também nunca mexem no dono)
--   'is_sole_member'                 -- ficaria a org de origem sem ninguém
--   'destination_already_has_owner'  -- só entra em jogo se o papel novo
--                                        escolhido for 'owner' -- evita o
--                                        profiles_one_owner_per_org (migration
--                                        487, índice único parcial) estourar
--                                        um erro 23505 feio lá na frente

-- ─── admin_preview_member_transfer ──────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_preview_member_transfer(
  p_user_id uuid,
  p_new_org_id uuid,
  p_new_role text
)
RETURNS TABLE(
  current_org_id uuid,
  current_role text,
  leads_to_unassign integer,
  favorites_to_delete integer,
  campaigns_to_pause integer,
  blocked_reason text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_current_org_id uuid;
  v_current_role text;
  v_member_count integer;
  v_dest_has_owner boolean;
  v_blocked text := NULL;
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT p.org_id, p.role INTO v_current_org_id, v_current_role
  FROM public.profiles p WHERE p.id = p_user_id;

  IF v_current_org_id IS NULL THEN
    RAISE EXCEPTION 'Usuário não encontrado';
  END IF;

  IF v_current_org_id = p_new_org_id THEN
    v_blocked := 'same_org';
  ELSIF v_current_role = 'owner' THEN
    v_blocked := 'is_owner';
  ELSE
    SELECT COUNT(*) INTO v_member_count FROM public.profiles WHERE org_id = v_current_org_id;
    IF v_member_count <= 1 THEN
      v_blocked := 'is_sole_member';
    ELSIF p_new_role = 'owner' THEN
      SELECT EXISTS(
        SELECT 1 FROM public.profiles WHERE org_id = p_new_org_id AND role = 'owner'
      ) INTO v_dest_has_owner;
      IF v_dest_has_owner THEN
        v_blocked := 'destination_already_has_owner';
      END IF;
    END IF;
  END IF;

  RETURN QUERY SELECT
    v_current_org_id,
    v_current_role,
    (SELECT COUNT(*)::integer FROM public.leads WHERE assigned_to = p_user_id),
    (SELECT COUNT(*)::integer FROM public.lead_favorites WHERE user_id = p_user_id),
    (SELECT COUNT(*)::integer FROM public.campaign_schedules WHERE favorites_user_id = p_user_id AND enabled = true),
    v_blocked;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_preview_member_transfer(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_preview_member_transfer(uuid, uuid, text) TO authenticated;

-- ─── admin_transfer_member ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_transfer_member(
  p_user_id uuid,
  p_new_org_id uuid,
  p_new_role text,
  p_new_permissions jsonb
)
RETURNS TABLE(
  leads_unassigned integer,
  favorites_deleted integer,
  campaigns_paused integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_current_org_id uuid;
  v_current_role text;
  v_user_name text;
  v_member_count integer;
  v_dest_has_owner boolean;
  v_leads_unassigned integer;
  v_favorites_deleted integer;
  v_campaigns_paused integer;
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_new_role NOT IN ('owner', 'admin', 'member') THEN
    RAISE EXCEPTION 'Papel inválido: %', p_new_role;
  END IF;

  -- FOR UPDATE trava a linha do perfil durante toda a transação -- serializa
  -- 2 transferências concorrentes do MESMO usuário (mesma disciplina de
  -- FOR UPDATE já documentada no CLAUDE.md pra contagem+limite de plano).
  SELECT p.org_id, p.role, p.name INTO v_current_org_id, v_current_role, v_user_name
  FROM public.profiles p WHERE p.id = p_user_id
  FOR UPDATE;

  IF v_current_org_id IS NULL THEN
    RAISE EXCEPTION 'Usuário não encontrado';
  END IF;

  IF v_current_org_id = p_new_org_id THEN
    RAISE EXCEPTION 'Usuário já pertence a esta organização';
  END IF;

  IF v_current_role = 'owner' THEN
    RAISE EXCEPTION 'Não é possível transferir o dono da organização — troque o papel dele antes'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT COUNT(*) INTO v_member_count FROM public.profiles WHERE org_id = v_current_org_id;
  IF v_member_count <= 1 THEN
    RAISE EXCEPTION 'Não é possível transferir o único membro da organização';
  END IF;

  IF p_new_role = 'owner' THEN
    SELECT EXISTS(
      SELECT 1 FROM public.profiles WHERE org_id = p_new_org_id AND role = 'owner'
    ) INTO v_dest_has_owner;
    IF v_dest_has_owner THEN
      RAISE EXCEPTION 'A organização de destino já tem um dono';
    END IF;
  END IF;

  -- 1) Leads atribuídos na org antiga: desatribuir (decisão já validada --
  -- mais simples e sem risco de referência cross-org; a org perde o rastro
  -- de quem estava cuidando, mas isso é aceito).
  UPDATE public.leads SET assigned_to = NULL
  WHERE assigned_to = p_user_id;
  GET DIAGNOSTICS v_leads_unassigned = ROW_COUNT;

  -- 2) Favoritos: por construção, todo favorito dele é de um lead da org
  -- antiga (uma pessoa só pertence a uma org por vez) -- apaga tudo, sem
  -- precisar filtrar por org.
  DELETE FROM public.lead_favorites WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_favorites_deleted = ROW_COUNT;

  -- 3) Campanhas recorrentes que dependiam dos favoritos dele: pausa (não
  -- apaga), pra alguém da org antiga perceber e reconfigurar em vez de
  -- silenciosamente parar de encontrar audiência.
  UPDATE public.campaign_schedules
  SET enabled = false, disabled_reason = 'member_transferred'
  WHERE favorites_user_id = p_user_id AND enabled = true;
  GET DIAGNOSTICS v_campaigns_paused = ROW_COUNT;

  -- 4) O move em si -- mesma linha de profiles, profiles.id = auth.users.id
  -- (1:1), não cria/apaga nada.
  UPDATE public.profiles
  SET org_id = p_new_org_id, role = p_new_role, permissions = p_new_permissions, updated_at = now()
  WHERE id = p_user_id;

  -- 5) Auditoria de atividade nas DUAS orgs -- log_org_event nunca lança
  -- (tem EXCEPTION WHEN OTHERS interna, migration 170), então uma falha
  -- aqui não desfaz a transferência, só fica sem o registro de atividade.
  PERFORM public.log_org_event(
    v_current_org_id, p_user_id, 'member_transferred_out', v_user_name,
    jsonb_build_object('new_org_id', p_new_org_id, 'campaigns_paused', v_campaigns_paused)
  );
  PERFORM public.log_org_event(
    p_new_org_id, p_user_id, 'member_transferred_in', v_user_name,
    jsonb_build_object('previous_org_id', v_current_org_id, 'new_role', p_new_role)
  );

  RETURN QUERY SELECT v_leads_unassigned, v_favorites_deleted, v_campaigns_paused;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_transfer_member(uuid, uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_transfer_member(uuid, uuid, text, jsonb) TO authenticated;
```

- [x] **Step 2: Verificação local (sintática — não aplicar em produção agora)**

Leia o arquivo de volta e confirme:
- As duas funções têm `SECURITY DEFINER`, `SET search_path TO 'public'`, e a guarda `IF NOT is_platform_admin() THEN RAISE EXCEPTION ... END IF;` logo no início do `BEGIN`.
- As duas têm `REVOKE ALL ... FROM PUBLIC, anon` + `GRANT EXECUTE ... TO authenticated` (não `service_role` — estas RPCs são chamadas diretamente pelo frontend com o JWT do superadmin, igual as RPCs de `admin_revenue_overview` etc., não via `ctx.adminClient` de dentro de uma Edge Function).
- As 4 travas de bloqueio (`same_org`, `is_owner`, `is_sole_member`, `destination_already_has_owner`) aparecem nas DUAS funções, na mesma ordem de prioridade (a prévia calcula sem executar; a execução revalida e efetivamente bloqueia).
- `admin_transfer_member` não tem nenhum bloco `EXCEPTION` capturando erro — isso é proposital: se qualquer `UPDATE`/`DELETE`/`RAISE EXCEPTION` no meio falhar, a função inteira desfaz tudo automaticamente (comportamento padrão de transação do Postgres), o que é exatamente a atomicidade que este RPC precisa.

- [x] **Step 3: Commit**

```bash
git add supabase/migrations/503_transfer_member_rpcs.sql
git commit -m "$(cat <<'EOF'
feat(admin): RPCs de previa e execucao pra transferir membro entre orgs

admin_preview_member_transfer (so leitura, calcula impacto + blocked_reason)
e admin_transfer_member (atomica: desatribui leads, apaga favoritos, pausa
campanhas dependentes, move o profile, grava nos 2 activity logs -- tudo
numa unica funcao PL/pgSQL, sem chamada REST separada). Guarda
is_platform_admin() padrao + REVOKE/GRANT nas duas. Dono da org nunca pode
ser transferido (mesma invariante de update_member_role/remove_org_member,
migration 245) nem a org de origem pode ficar sem ninguem.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: Ação `transfer_member` em `admin-actions/index.ts`

**Files:**
- Modify: `supabase/functions/admin-actions/index.ts`
- Modify: `src/shared/types/database.ts`

- [x] **Step 1: Acrescentar `'transfer_member'` ao tipo `AdminAction`**

Em `src/shared/types/database.ts`, no fim do union `AdminAction` (depois de `'revoke_extra_ai_qualifications'`, linha ~101), acrescente:

```ts
  | 'revoke_extra_ai_qualifications'
  // Transferir membro entre orgs
  | 'transfer_member'
```

- [x] **Step 2: Escrever a função `transferMember` em `admin-actions/index.ts`**

No fim do arquivo `supabase/functions/admin-actions/index.ts` (depois da função `createOrgMember`), acrescente:

```ts
async function transferMember(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.user_id)) return jsonResponse({ error: 'user_id inválido (esperado UUID)' }, 400)
  if (!isValidUuid(p.new_org_id)) return jsonResponse({ error: 'new_org_id inválido (esperado UUID)' }, 400)
  const userId = p.user_id
  const newOrgId = p.new_org_id
  const newRole = String(p.new_role ?? '')
  const newPermissions = (p.new_permissions && typeof p.new_permissions === 'object' && !Array.isArray(p.new_permissions))
    ? p.new_permissions
    : {}

  if (!['owner', 'admin', 'member'].includes(newRole)) {
    return jsonResponse({ error: 'new_role inválido. Use owner, admin ou member' }, 400)
  }

  // Anti-lateral-movement: mesmo padrão de updateUserProfile/deleteUser --
  // não mexe no perfil de outro platform admin por esta via.
  if (await isTargetPlatformAdmin(ctx, userId)) {
    return jsonResponse({
      error: 'Alvo é um platform admin — revogue o acesso admin antes de transferir',
    }, 403)
  }

  const { data: before } = await ctx.adminClient
    .from('profiles').select('id, name, role, org_id').eq('id', userId).maybeSingle()
  if (!before) return jsonResponse({ error: 'Usuário não encontrado' }, 404)

  const { data: newOrg } = await ctx.adminClient
    .from('organizations').select('id, name').eq('id', newOrgId).maybeSingle()
  if (!newOrg) return jsonResponse({ error: 'Organização de destino não encontrada' }, 404)

  const { data: result, error } = await ctx.adminClient.rpc('admin_transfer_member', {
    p_user_id: userId,
    p_new_org_id: newOrgId,
    p_new_role: newRole,
    p_new_permissions: newPermissions,
  })
  if (error) return jsonResponse({ error: error.message }, 400)

  const impact = (Array.isArray(result) ? result[0] : result) as
    { leads_unassigned: number; favorites_deleted: number; campaigns_paused: number } | undefined

  const auditId = await auditLog(ctx, {
    action: 'transfer_member',
    target_user_id: userId,
    target_org_id: newOrgId,
    before: { org_id: before.org_id, role: before.role },
    after: { org_id: newOrgId, role: newRole },
    metadata: {
      previous_org_id: before.org_id,
      new_org_name: newOrg.name,
      leads_unassigned: impact?.leads_unassigned ?? 0,
      favorites_deleted: impact?.favorites_deleted ?? 0,
      campaigns_paused: impact?.campaigns_paused ?? 0,
    },
  })

  return jsonResponse({
    ok: true,
    audit_id: auditId,
    leads_unassigned: impact?.leads_unassigned ?? 0,
    favorites_deleted: impact?.favorites_deleted ?? 0,
    campaigns_paused: impact?.campaigns_paused ?? 0,
  })
}
```

- [x] **Step 3: Registrar no dispatcher**

No `switch(action)` principal (procure por `case 'create_org_member':`, por volta da linha 101), acrescente logo depois:

```ts
      case 'create_org_member':       return withCors(await createOrgMember(ctx, payload))
      case 'transfer_member':         return withCors(await transferMember(ctx, payload))
```

- [x] **Step 4: Verificar**

```bash
cd supabase/functions
deno check --config deno.json admin-actions/index.ts
```
Esperado: sem erro novo (compare contra o baseline se necessário — este projeto tem erros pré-existentes de tipagem do supabase-js via esm.sh, o critério é nenhum erro NOVO).

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```
Esperado: limpo (o `AdminAction` novo não deveria quebrar nada, já que é só uma adição ao union).

- [x] **Step 5: Commit**

```bash
git add supabase/functions/admin-actions/index.ts src/shared/types/database.ts
git commit -m "$(cat <<'EOF'
feat(admin): acao transfer_member no dispatcher admin-actions

Segue exatamente o padrao de createOrgMember/deleteUser/updateUserProfile:
valida payload, bloqueia mexer em outro platform admin (anti-lateral-
movement), chama a RPC atomica admin_transfer_member via ctx.adminClient,
grava audit log com o impacto real (leads/favoritos/campanhas afetados).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: `TransferMemberDialog.tsx` — o modal completo

**Files:**
- Create: `src/features/admin/components/TransferMemberDialog.tsx`

Este projeto **não tem teste de componente** — a verificação aqui é `pnpm build` limpo + conferência visual (feita na Tarefa 6, contra as orgs de teste).

- [x] **Step 1: Escrever o componente completo**

Crie `src/features/admin/components/TransferMemberDialog.tsx`:

```tsx
// Modal de "Mover para outra org" do superadmin -- escolhe org destino,
// papel e permissões (reusando o MemberPermissionsPanel já usado na tela de
// configurações do próprio cliente), mostra o impacto real (leads/favoritos/
// campanhas afetados) antes de executar, e só libera a confirmação depois de
// digitar o nome da org de origem -- mesmo padrão de "Excluir organização"
// em AdminOrgDetail.tsx, dado que esta ação também é irreversível e muta
// dado real (leads desatribuídos, favoritos apagados, campanhas pausadas).
import { useState, useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'
import { adminCall } from '@/shared/lib/admin'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/shared/ui/dialog'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { CustomSelect } from '@/shared/ui/custom-select'
import { MemberPermissionsPanel } from '@/features/settings/components/MemberPermissionsPanel'
import { CircleNotch, Warning, ArrowRight } from '@phosphor-icons/react'
import { toast } from 'sonner'
import type { DbOrgMember, PermissionKey } from '@/shared/types/database'

interface Preview {
  current_org_id: string
  current_role: string
  leads_to_unassign: number
  favorites_to_delete: number
  campaigns_to_pause: number
  blocked_reason: string | null
}

const BLOCKED_MESSAGES: Record<string, string> = {
  same_org: 'Esta pessoa já pertence a esta organização.',
  is_owner: 'Não é possível transferir o dono da organização — troque o papel dele antes.',
  is_sole_member: 'Esta pessoa é a única da organização — a org ficaria sem ninguém.',
  destination_already_has_owner: 'A organização de destino já tem um dono — escolha outro papel.',
}

// member é deliberadamente mais enxuto que DbOrgMember -- AdminOrgDetail.tsx
// lista membros com o tipo local UserRow (id, name, role, created_at,
// email?), que NÃO tem avatar_url nem permissions (a tela do superadmin
// nunca precisou disso até agora). Exigir DbOrgMember completo aqui obrigaria
// o caller a inventar campos que não tem. Só id/name/email são lidos aqui
// dentro (o papel ATUAL da pessoa vem de preview.current_role, não deste
// prop) -- UserRow tem campos a mais (role, created_at), o que é aceito de
// graça pela tipagem estrutural do TS. currentOrgId vem à parte porque
// UserRow também não carrega org_id (a tela já sabe disso pelo contexto).
interface Props {
  member: { id: string; name: string; email?: string | null }
  currentOrgId: string
  currentOrgName: string
  onClose: () => void
}

// Mesma queryKey usada por usersWithEmail em AdminOrgDetail.tsx
// (['admin-org-users-email', orgId]) -- sem invalidar essa chave exata, a
// pessoa transferida continuaria aparecendo na lista até um reload manual.
export function TransferMemberDialog({ member, currentOrgId, currentOrgName, onClose }: Props) {
  const queryClient = useQueryClient()
  const [newOrgId, setNewOrgId] = useState('')
  const [newRole, setNewRole] = useState<'admin' | 'member'>('member')
  const [permissions, setPermissions] = useState<Partial<Record<PermissionKey, boolean>>>({})
  const [confirmName, setConfirmName] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const { data: orgs = [] } = useQuery({
    queryKey: ['admin-transfer-target-orgs'],
    queryFn: async () => {
      const { data } = await supabase.from('organizations').select('id, name').order('name')
      return (data ?? []) as { id: string; name: string }[]
    },
    staleTime: 120_000,
  })

  const { data: preview, isLoading: loadingPreview, error: previewError } = useQuery<Preview>({
    queryKey: ['admin-preview-member-transfer', member.id, newOrgId, newRole],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_preview_member_transfer' as never, {
        p_user_id: member.id,
        p_new_org_id: newOrgId,
        p_new_role: newRole,
      } as never)
      if (error) throw error
      return (data as Preview[])[0]
    },
    enabled: newOrgId.length > 0,
  })

  // Reseta a permissão selecionada quando o papel muda pra 'admin' -- o
  // MemberPermissionsPanel já aplica o default correto por papel via
  // effectiveDefault(role, memberDefault) internamente.
  useEffect(() => { setPermissions({}) }, [newRole])

  const canConfirm = !!preview && !preview.blocked_reason && confirmName.trim() === currentOrgName

  async function handleConfirm() {
    setSubmitting(true)
    try {
      await adminCall('transfer_member', {
        user_id: member.id,
        new_org_id: newOrgId,
        new_role: newRole,
        new_permissions: permissions,
      })
      toast.success(`${member.name || member.email} transferido(a) com sucesso`)
      queryClient.invalidateQueries({ queryKey: ['admin-org-users-email', currentOrgId] })
      onClose()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao transferir membro')
    } finally {
      setSubmitting(false)
    }
  }

  const orgOptions = orgs
    .filter(o => o.id !== currentOrgId)
    .map(o => ({ value: o.id, label: o.name }))

  // DbOrgMember sintético representando como a pessoa ficaria na org nova,
  // só pra alimentar o MemberPermissionsPanel (ele só lê name/email/role/
  // permissions -- não faz nenhuma chamada de rede sozinho, só chama
  // onSave quando o usuário clica "Salvar permissões" aqui dentro).
  // avatar_url/created_at são exigidos pelo tipo mas nunca lidos pelo painel
  // -- preenchidos com valor neutro só pra satisfazer o TypeScript.
  const previewMember: DbOrgMember = {
    id: member.id,
    name: member.name,
    email: member.email ?? '',
    role: newRole,
    avatar_url: null,
    created_at: '',
    permissions,
  }

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowRight size={18} /> Mover {member.name || member.email} para outra org
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          <div>
            <label className="text-xs font-semibold block mb-1">Organização destino</label>
            <CustomSelect
              value={newOrgId}
              onValueChange={setNewOrgId}
              options={orgOptions}
              className="w-full"
            />
          </div>

          {newOrgId && (
            <div>
              <label className="text-xs font-semibold block mb-1">Papel na org nova</label>
              <CustomSelect
                value={newRole}
                onValueChange={(v) => setNewRole(v as 'admin' | 'member')}
                options={[
                  { value: 'member', label: 'Vendedor' },
                  { value: 'admin', label: 'Admin' },
                ]}
                className="w-full"
              />
              <p className="text-[11px] text-muted-foreground mt-1">
                Transferir como dono não é permitido por aqui — promova a pessoa a dono depois, na própria org, se for o caso.
              </p>
            </div>
          )}

          {newOrgId && (
            <MemberPermissionsPanel
              member={previewMember}
              onSave={async (_memberId, perms) => { setPermissions(perms) }}
              onClose={() => {}}
            />
          )}

          {newOrgId && loadingPreview && (
            <div className="py-4 flex justify-center"><CircleNotch size={18} className="animate-spin text-muted-foreground/50" /></div>
          )}

          {newOrgId && previewError && (
            <p className="text-sm text-red-500">Erro ao calcular impacto: {previewError instanceof Error ? previewError.message : 'erro desconhecido'}</p>
          )}

          {newOrgId && preview && preview.blocked_reason && (
            <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-3 text-sm text-red-600 dark:text-red-400 flex items-start gap-2">
              <Warning size={16} weight="fill" className="flex-shrink-0 mt-0.5" />
              {BLOCKED_MESSAGES[preview.blocked_reason] ?? preview.blocked_reason}
            </div>
          )}

          {newOrgId && preview && !preview.blocked_reason && (
            <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 text-sm text-amber-700 dark:text-amber-400 space-y-1">
              <p className="font-semibold">Isso vai acontecer:</p>
              <p>{preview.leads_to_unassign} lead(s) serão desatribuídos na org atual.</p>
              <p>{preview.favorites_to_delete} favorito(s) serão apagados.</p>
              <p>{preview.campaigns_to_pause} campanha(s) recorrente(s) serão pausadas.</p>
            </div>
          )}

          {newOrgId && preview && !preview.blocked_reason && (
            <div>
              <label className="text-xs font-semibold block mb-1">
                Digite <span className="font-mono bg-muted px-1 rounded">{currentOrgName}</span> pra confirmar:
              </label>
              <Input value={confirmName} onChange={(e) => setConfirmName(e.target.value)} placeholder={currentOrgName} autoFocus />
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>Cancelar</Button>
          <Button
            variant="destructive"
            onClick={handleConfirm}
            disabled={!canConfirm || submitting}
          >
            {submitting ? <CircleNotch size={14} className="animate-spin" /> : <ArrowRight size={14} />}
            Transferir
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
```

- [x] **Step 2: Verificar**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```

Se o build reclamar de algum import (`Dialog`/`DialogContent`/`DialogHeader`/`DialogTitle`/`DialogFooter` de `@/shared/ui/dialog`, ou `Input` de `@/shared/ui/input`), confira o nome real do módulo/exportação em `src/shared/ui/` antes de ajustar — o padrão de `Dialog` usado em `AdminOrgDetail.tsx` (delete de org) já importa exatamente desses caminhos, então deveria bater igual.

- [x] **Step 3: Commit**

```bash
git add src/features/admin/components/TransferMemberDialog.tsx
git commit -m "$(cat <<'EOF'
feat(admin): modal de transferir membro entre orgs

Reusa MemberPermissionsPanel (ja usado na propria tela de configuracoes do
cliente) pra escolher permissoes na org nova, mostra o impacto real via
admin_preview_member_transfer antes de liberar a confirmacao, e exige
digitar o nome da org atual pra confirmar -- mesmo padrao de "Excluir
organizacao", dado que a acao muta dado real (leads/favoritos/campanhas).
Transferir como 'owner' nao e uma opcao aqui -- so admin/member.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: Ligar o modal em `AdminOrgDetail.tsx` + rótulos no activity log

**Files:**
- Modify: `src/features/admin/AdminOrgDetail.tsx`
- Modify: `src/features/settings/components/ActivityLogSection.tsx`

- [x] **Step 1: Import e estado novo em `AdminOrgDetail.tsx`**

No topo do arquivo, junto dos outros imports de componentes admin:

```tsx
import { TransferMemberDialog } from '@/features/admin/components/TransferMemberDialog'
```

Junto dos outros `useState` do componente principal (procure por `const [editingUser, setEditingUser] = useState(...)`, por volta da linha 130-140):

```tsx
const [transferringUser, setTransferringUser] = useState<UserRow | null>(null)
```

(`UserRow` é o tipo local já definido no topo deste mesmo arquivo, linha ~67 — não precisa importar nada novo; é mais enxuto que `DbOrgMember` e é exatamente o que `TransferMemberDialog` espera.)

- [x] **Step 2: Botão novo na linha do membro**

No bloco de ações por membro (linhas ~1317-1341, entre o botão de editar `PencilSimple` e o de remover `Trash`), acrescente um botão do meio, visível só pra quem não é dono (mesma condição `!isOwner` já usada no botão de remover):

```tsx
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <Button
                      size="sm" variant="ghost"
                      className="h-7 w-7 p-0"
                      onClick={() => { setEditingUser(u); setEditUserName(u.name || ''); setEditUserRole(u.role) }}
                    >
                      <PencilSimple size={13} />
                    </Button>
                    {!isOwner && (
                      <Button
                        size="sm" variant="ghost"
                        className="h-7 w-7 p-0 text-purple-500 hover:text-purple-600 hover:bg-purple-50"
                        onClick={() => setTransferringUser(u)}
                        title="Mover para outra org"
                      >
                        <ArrowRight size={13} />
                      </Button>
                    )}
                    {!isOwner && (
                      <Button
                        size="sm" variant="ghost"
                        className="h-7 w-7 p-0 text-red-500 hover:text-red-600 hover:bg-red-50"
                        disabled={deleteUserMutation.isPending}
                        onClick={() => confirm({
                          title: `Remover ${u.name || u.email || 'usuário'}?`,
                          description: 'O usuário perderá acesso imediatamente. Leads atribuídos ficam na org.',
                          confirmLabel: 'Remover',
                          variant: 'destructive',
                          onConfirm: () => deleteUserMutation.mutate(u.id),
                        })}
                      >
                        <Trash size={13} />
                      </Button>
                    )}
                  </div>
```

Acrescente `ArrowRight` aos imports de ícone do `@phosphor-icons/react` no topo do arquivo (confirme antes se já não está importado por outro motivo).

- [x] **Step 3: Renderizar o modal**

Junto dos outros `<Dialog>`/modais já renderizados perto do fim do componente (procure pelo modal de "Excluir organização", `showDeleteDialog`), acrescente:

```tsx
      {transferringUser && (
        <TransferMemberDialog
          member={transferringUser}
          currentOrgId={orgId}
          currentOrgName={org.name}
          onClose={() => setTransferringUser(null)}
        />
      )}
```

- [x] **Step 4: Rótulos no activity log (`ActivityLogSection.tsx`)**

Em `EVENT_CONFIG` (linha ~51, depois de `member_role_changed`), acrescente:

```ts
  member_role_changed:   { label: 'Papel alterado',         badge: 'bg-orange-500/10 text-orange-700 border-orange-500/20',   icon: <UsersThree size={13} weight="bold" /> },
  member_transferred_out:{ label: 'Membro transferido (saída)', badge: 'bg-orange-500/10 text-orange-700 border-orange-500/20', icon: <UsersThree size={13} weight="bold" /> },
  member_transferred_in: { label: 'Membro transferido (entrada)', badge: 'bg-orange-500/10 text-orange-700 border-orange-500/20', icon: <UsersThree size={13} weight="bold" /> },
```

Em `renderDetail` (switch, linha ~143, depois do `case 'member_role_changed':`), acrescente:

```ts
    case 'member_role_changed':   return `${m.from} → ${m.to}`
    case 'member_transferred_out': return `Foi para outra org · ${m.campaigns_paused ?? 0} campanha(s) pausada(s)`
    case 'member_transferred_in':  return `Entrou como ${m.new_role}`
```

- [x] **Step 5: Verificar**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```
Esperado: limpo.

- [x] **Step 6: Commit**

```bash
git add src/features/admin/AdminOrgDetail.tsx src/features/settings/components/ActivityLogSection.tsx
git commit -m "$(cat <<'EOF'
feat(admin): liga o modal de transferencia na tela da org + rotulos no activity log

Botao "Mover para outra org" na linha de cada membro (oculto pro dono,
mesma condicao do botao de remover). O feed de atividade da propria org
(tela de configuracoes do cliente, ActivityLogSection.tsx) ganha rotulo
legivel pros 2 event_type novos em vez de mostrar o texto cru.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: Aplicar em produção + teste ponta a ponta + deploy

**Files:** nenhum arquivo novo — só deploy e verificação.

- [x] **Step 1: Parar aqui e pedir confirmação explícita do usuário**

Esta tarefa aplica 2 migrations em produção, publica uma Edge Function alterada, faz mutações reais (mesmo que só em orgs de teste descartáveis), e faz deploy do frontend. **Não prossiga sem um "pode" explícito nesta conversa.**

- [x] **Step 2: Aplicar as 2 migrations em sequência, cada uma com dry-run antes**

Ordem: 502 → 503. Antes de aplicar a 502 de verdade, confirme o nome real da constraint:

```sql
SELECT conname FROM pg_constraint WHERE conrelid = 'campaign_schedules'::regclass
  AND contype = 'c' AND conname LIKE '%disabled_reason%';
```

Se o nome vier diferente de `campaign_schedules_disabled_reason_check`, ajuste o `DROP CONSTRAINT IF EXISTS` da migration 502 antes de aplicar (o `IF EXISTS` já evita erro se o nome estiver errado, mas nesse caso a constraint antiga não seria removida — confirme rodando a mesma query de novo depois de aplicar, esperando ver só 1 constraint com o nome novo).

Dry-run de cada uma:
```bash
(echo "BEGIN;"; cat NNN_nome.sql; echo "ROLLBACK;") | docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres
```
Confirme sem erro, terminando em `ROLLBACK`. Depois aplique de verdade via SFTP + SSH. **Achado da revisão de qualidade da Tarefa 1**: aplicar via `cat arquivo.sql | psql` sem transação explícita roda cada statement com autocommit — na migration 502 isso abre uma janela real (embora sem vetor de dado inválido hoje) entre o `DROP CONSTRAINT` e o `ADD CONSTRAINT` de `campaign_schedules.disabled_reason`, onde a coluna fica sem nenhum CHECK. Fechar isso sem custo: envolva a aplicação real da 502 em transação explícita:
```bash
(echo "BEGIN;"; cat /root/502_transfer_member_schema.sql; echo "COMMIT;") | docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres
```
(a 503 não tem esse problema — só cria funções, não altera constraint — pode aplicar normalmente sem esse cuidado extra.)

Depois de aplicar a 502, confirme exatamente 1 linha do cron (mesma recomendação já no CLAUDE.md, reforçada pela revisão de qualidade da Tarefa 1):
```sql
SELECT jobid, jobname, schedule FROM cron.job WHERE jobname = 'cleanup-org-activity-log';
```
Esperado: exatamente 1 linha (o `cron.schedule()` sempre INSERE, nunca faz upsert por nome — só fica seguro porque o `cron.unschedule(jobid)` anterior já garante que o antigo foi removido de verdade).

- [x] **Step 3: Verificar grants ao vivo das 2 RPCs novas**

```sql
SELECT
  has_function_privilege('public', 'public.admin_preview_member_transfer(uuid,uuid,text)', 'EXECUTE') AS pub,
  has_function_privilege('anon', 'public.admin_preview_member_transfer(uuid,uuid,text)', 'EXECUTE') AS anon,
  has_function_privilege('authenticated', 'public.admin_preview_member_transfer(uuid,uuid,text)', 'EXECUTE') AS auth;
-- Esperado: f, f, t

SELECT
  has_function_privilege('public', 'public.admin_transfer_member(uuid,uuid,text,jsonb)', 'EXECUTE') AS pub,
  has_function_privilege('anon', 'public.admin_transfer_member(uuid,uuid,text,jsonb)', 'EXECUTE') AS anon,
  has_function_privilege('authenticated', 'public.admin_transfer_member(uuid,uuid,text,jsonb)', 'EXECUTE') AS auth;
-- Esperado: f, f, t
```

Confirme também o cron:
```sql
SELECT jobid, jobname, schedule FROM cron.job WHERE jobname = 'cleanup-org-activity-log';
```
Esperado: exatamente 1 linha (o reagendamento da 502 não deveria duplicar — já usa `cron.unschedule(jobid bigint)` corretamente).

- [x] **Step 4: Deploy da Edge Function `admin-actions`**

Backup do arquivo atual no servidor antes de sobrescrever (`.bak_<timestamp>`), subir o `admin-actions/index.ts` novo via SFTP + `cp` (path relativo, depois mover — nunca path absoluto no SFTP deste servidor), `docker compose ... restart functions` (com os 3 `-f`, nunca reiniciar o stack inteiro), boot-health check:
```bash
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://api.dizpara.com/functions/v1/admin-actions -H "Content-Type: application/json" -d "{}"
```
Esperado: `401` (sem auth) — nunca `500`.

- [x] **Step 5: Teste ponta a ponta com 2 orgs de teste descartáveis**

**Nunca envolver a org "DizPara Admin" (`1ebf2337-...`), "Josiane" ou "DizPara"/joaovictor neste teste.** Crie 2 orgs novas via a própria ação já existente `create_user_org` (login como superadmin, chamar `admin-actions` com `action: 'create_user_org'`):

```json
{"action": "create_user_org", "payload": {"email": "teste-transfer-a@dizpara-test.local", "password": "SenhaForte#Teste1", "user_name": "Teste Transfer A", "org_name": "Org Teste Transferencia A", "plan": "inicial"}}
```
```json
{"action": "create_user_org", "payload": {"email": "teste-transfer-b@dizpara-test.local", "password": "SenhaForte#Teste2", "user_name": "Teste Transfer B", "org_name": "Org Teste Transferencia B", "plan": "inicial"}}
```

Anote os 2 `org_id` e o `user_id` retornado pela primeira (é o usuário que será movido da Org A pra Org B).

**Teste negativo primeiro** (antes de mexer em dado real): com o JWT do usuário comum recém-criado na Org A (não é superadmin), chame `admin_preview_member_transfer`/`admin_transfer_member` direto via `/rest/v1/rpc/...` e a ação `transfer_member` via `admin-actions` — as 3 chamadas devem dar erro de permissão (`insufficient_privilege`/403), nunca sucesso.

**Teste positivo**: como superadmin, chame `admin_preview_member_transfer` pro usuário da Org A com destino Org B e `p_new_role: 'member'` — confirme resposta com `blocked_reason: null` e os 3 contadores em 0 (org nova, sem lead/favorito/campanha ainda). Depois chame a ação `transfer_member` de verdade. Confirme:
```sql
SELECT org_id, role FROM profiles WHERE id = '<user_id>';
-- Esperado: org_id = Org B, role = 'member'
SELECT event_type, org_id FROM org_activity_log WHERE actor_id = '<user_id>' ORDER BY created_at DESC LIMIT 2;
-- Esperado: 1 linha member_transferred_in (org_id = Org B), 1 linha member_transferred_out (org_id = Org A)
```

**Teste do bloqueio de dono**: tente transferir o dono de uma das orgs de teste (o usuário criado junto da org, que nasce como `owner`) — espere erro `'Não é possível transferir o dono da organização...'`, sem nenhuma mutação.

- [x] **Step 6: Limpar as orgs de teste**

Chame `delete_org` (ação já existente) nas 2 orgs de teste criadas no Step 5, com `confirm_name` = nome exato de cada org, pra não deixar lixo (usuários fake, orgs fake, assinaturas `admin_grant_*`) em produção.

- [x] **Step 7: Deploy do frontend, verificado por conteúdo**

Push + trigger do webhook do Easypanel (confirmar `git push` feito antes de disparar). Depois, achar o chunk real onde `TransferMemberDialog`/o botão novo estariam (provavelmente dentro do bundle de `AdminOrgDetail-<hash>.js`, já que não é lazy-loaded separadamente), `fetch()` esse chunk e confirmar uma string literal nova, por exemplo `"Mover para outra org"` — nunca só o hash do `index-*.js` principal.

- [x] **Step 8: Commit final**

```bash
git add docs/superpowers/plans/2026-09-16-superadmin-transferir-membro-plan.md
git commit -m "$(cat <<'EOF'
docs: marca a aplicacao em producao de transferir membro como concluida

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
git push origin main
```

---

## Fechamento real (2026-09-17) — desvios da execução em relação a este texto

- **A premissa do Step 2 estava errada**: as migrations 502/503 nunca tinham sido aplicadas antes desta tarefa (não "já aplicadas ao lado do incidente da 504", como se supunha na sessão anterior). Confirmado ao vivo antes de qualquer ação e aplicadas nesta mesma tarefa.
- **Migration 503 era 100% inaplicável como escrita**: `RETURNS TABLE(..., current_role text, ...)` — `current_role` é palavra reservada do Postgres, o `CREATE FUNCTION` inteiro falhava com erro de sintaxe. Corrigido com aspas no identificador (`"current_role"`, migration 503 editada in-place + commit `99b8e05`), sem mudar o contrato externo (`proargnames` idêntico). Nem a revisão de aderência à spec nem a de qualidade da Tarefa 2 pegaram isso — só o dry-run em transação. Documentado no CLAUDE.md.
- **Incidente real de ~6min**: primeiro deploy do `admin-actions/index.ts` quebrou com `worker boot error` (500 em todo POST) porque `_shared/permissions.ts` no servidor estava desatualizado (faltava o export `PERMISSION_KEYS`, usado pelo `sanitizePermissions` da correção da Tarefa 3). Detectado pelo boot-health-check em segundos, revertido, depois corrigido de vez subindo os dois arquivos juntos. Documentado no CLAUDE.md (drift de módulos `_shared/` não acompanha o `index.ts`).
- **Teste ponta a ponta real** (script Python via `admin-actions`/REST direto, 2 orgs descartáveis `Org Teste Transferencia A/B`, nunca org de cliente real): teste negativo (JWT de membro comum barrado nos 3 caminhos: RPC de prévia, RPC de execução, ação `transfer_member`), prévia sem bloqueio, transferência real bem-sucedida (perfil movido, permissões aplicadas, 2 linhas de `org_activity_log` corretas), bloqueio de dono confirmado. Órgãos de teste limpos ao final — zero resíduo confirmado em `organizations`/`profiles`/`auth.users`.
- **Payload real de `transfer_member` na Tarefa 6 difere do texto original do Step 5 acima**: inclui `reason` (mín. 5 chars) e `confirm_name` (nome exato da org de origem) — exigências adicionadas nas correções das Tarefas 3/4, depois deste texto ter sido escrito.
- **Deploy do frontend verificado por conteúdo**: string literal `"Mover para outra org"` e `"Motivo da transferência"` confirmadas dentro do chunk `AdminOrgDetail-<hash>.js` publicado (o modal não é lazy-loaded separadamente, fica embutido nesse chunk).
