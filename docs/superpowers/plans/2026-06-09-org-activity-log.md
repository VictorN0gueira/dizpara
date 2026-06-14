# Histórico de Atividades da Org — Plano de Implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Adicionar aba "Histórico" em Settings (admin-only) com log imutável de atividades da org — campanhas, leads, formulários, plano e equipe — filtráveis por tipo, período e usuário, com retenção automática de 90 dias.

**Architecture:** Tabela `org_activity_log` com RLS duplo (SELECT só owner/admin da própria org, INSERT impossível para authenticated). Eventos capturados via DB triggers (campanhas, leads, forms) e chamadas explícitas nas Edge Functions (collect-leads, submit-capture-form, invite-member, stripe-webhook) e RPCs de equipe (remove_org_member, update_member_role). Componente `ActivityLogSection` em Settings com React Query, filtros combinados e paginação de 50 itens/página.

**Tech Stack:** PostgreSQL (RLS, SECURITY DEFINER, pg_cron, statement-level triggers), Supabase Edge Functions (Deno), React 18 + TypeScript, @tanstack/react-query v5, @phosphor-icons/react, shadcn/ui

---

## Mapa de Arquivos

| Arquivo | Ação | Responsabilidade |
|---|---|---|
| `supabase/migrations/170_org_activity_log.sql` | Criar | Tabela, RLS, RPCs de leitura/escrita, cron |
| `supabase/migrations/171_org_activity_triggers.sql` | Criar | DB triggers para campaigns, leads, capture_forms |
| `supabase/migrations/172_team_rpcs_with_log.sql` | Criar | Versões atualizadas de remove_org_member e update_member_role com log |
| `supabase/functions/collect-leads/index.ts` | Modificar | Chamar log_org_event após import bem-sucedido |
| `supabase/functions/submit-capture-form/index.ts` | Modificar | Chamar log_org_event após lead criado |
| `supabase/functions/invite-member/index.ts` | Modificar | Chamar log_org_event após convite criado |
| `supabase/functions/stripe-webhook/index.ts` | Modificar | Chamar log_org_event em plan_purchased e topups |
| `src/components/features/settings/ActivityLogSection.tsx` | Criar | Componente completo com tabela, filtros e paginação |
| `src/pages/Settings.tsx` | Modificar | Importar e renderizar ActivityLogSection para isAdmin |

---

## Task 1: Migration 170 — Tabela, RLS, RPCs, Cron

**Files:**
- Create: `supabase/migrations/170_org_activity_log.sql`

- [ ] **Passo 1: Criar o arquivo de migration**

```sql
-- supabase/migrations/170_org_activity_log.sql

-- ─── Tabela ──────────────────────────────────────────────────────────────────
CREATE TABLE public.org_activity_log (
  id          uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  org_id      uuid        NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  actor_id    uuid        REFERENCES public.profiles(id) ON DELETE SET NULL,
  event_type  text        NOT NULL,
  entity_name text,
  metadata    jsonb       NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_org_activity_log_org_created
  ON public.org_activity_log (org_id, created_at DESC);
CREATE INDEX idx_org_activity_log_org_type
  ON public.org_activity_log (org_id, event_type);
CREATE INDEX idx_org_activity_log_org_actor
  ON public.org_activity_log (org_id, actor_id)
  WHERE actor_id IS NOT NULL;

-- ─── RLS ─────────────────────────────────────────────────────────────────────
ALTER TABLE public.org_activity_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "org_activity_log_select_admin"
  ON public.org_activity_log
  FOR SELECT TO authenticated
  USING (
    org_id = my_org_id()
    AND EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND org_id = public.org_activity_log.org_id
        AND role IN ('owner', 'admin')
    )
  );
-- Sem policy de INSERT/UPDATE/DELETE: apenas service_role pode escrever

-- ─── RPC de escrita: apenas service_role ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.log_org_event(
  p_org_id      uuid,
  p_actor_id    uuid,
  p_event_type  text,
  p_entity_name text        DEFAULT NULL,
  p_metadata    jsonb       DEFAULT '{}'
) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public
AS $$
BEGIN
  INSERT INTO public.org_activity_log (org_id, actor_id, event_type, entity_name, metadata)
  VALUES (p_org_id, p_actor_id, p_event_type, p_entity_name, COALESCE(p_metadata, '{}'));
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '[log_org_event] falhou (event_type=%): %', p_event_type, SQLERRM;
END;
$$;
REVOKE ALL ON FUNCTION public.log_org_event(uuid, uuid, text, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.log_org_event(uuid, uuid, text, text, jsonb) FROM authenticated;
-- service_role já tem acesso por padrão

-- ─── RPC de leitura: authenticated owner/admin ───────────────────────────────
CREATE OR REPLACE FUNCTION public.get_org_activity_log(
  p_limit       int         DEFAULT 50,
  p_offset      int         DEFAULT 0,
  p_event_type  text        DEFAULT NULL,
  p_actor_id    uuid        DEFAULT NULL,
  p_from        timestamptz DEFAULT NULL,
  p_to          timestamptz DEFAULT NULL
) RETURNS TABLE (
  id           uuid,
  event_type   text,
  entity_name  text,
  metadata     jsonb,
  created_at   timestamptz,
  actor_id     uuid,
  actor_name   text,
  actor_role   text,
  total_count  bigint
)
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public
AS $$
DECLARE
  v_org_id uuid;
  v_role   text;
BEGIN
  v_org_id := my_org_id();
  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();

  IF v_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Acesso negado: apenas administradores podem ver o histórico';
  END IF;

  RETURN QUERY
  SELECT
    l.id,
    l.event_type,
    l.entity_name,
    l.metadata,
    l.created_at,
    l.actor_id,
    p.full_name        AS actor_name,
    p.role             AS actor_role,
    COUNT(*) OVER ()::bigint AS total_count
  FROM public.org_activity_log l
  LEFT JOIN public.profiles p ON p.id = l.actor_id
  WHERE l.org_id = v_org_id
    AND (p_event_type IS NULL OR l.event_type = p_event_type)
    AND (p_actor_id   IS NULL OR
         (p_actor_id = '00000000-0000-0000-0000-000000000000'::uuid
          AND l.actor_id IS NULL)
         OR l.actor_id = p_actor_id)
    AND (p_from       IS NULL OR l.created_at >= p_from)
    AND (p_to         IS NULL OR l.created_at <= p_to)
  ORDER BY l.created_at DESC
  LIMIT  LEAST(p_limit, 100)
  OFFSET p_offset;
END;
$$;
REVOKE ALL ON FUNCTION public.get_org_activity_log(int,int,text,uuid,timestamptz,timestamptz)
  FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_org_activity_log(int,int,text,uuid,timestamptz,timestamptz)
  TO authenticated;

-- ─── Cron: limpeza de 90 dias ─────────────────────────────────────────────────
DO $$
BEGIN
  PERFORM cron.unschedule('dizpara-activity-log-cleanup');
EXCEPTION WHEN OTHERS THEN NULL;
END;
$$;

SELECT cron.schedule(
  'dizpara-activity-log-cleanup',
  '0 3 * * *',
  $cron$ DELETE FROM public.org_activity_log WHERE created_at < NOW() - INTERVAL '90 days'; $cron$
);
```

- [ ] **Passo 2: Deploy via Supabase Management API**

```powershell
$PAT = "sbp_3556dab3e496989a38d3105492df46932d668cc1"
$sql = Get-Content "supabase/migrations/170_org_activity_log.sql" -Raw -Encoding UTF8
$body = @{ query = $sql } | ConvertTo-Json -Depth 2
$r = Invoke-WebRequest `
  -Uri "https://api.supabase.com/v1/projects/ekexwfgkvimblauzuybn/database/query" `
  -Method POST `
  -Headers @{"Authorization"="Bearer $PAT"; "Content-Type"="application/json"} `
  -Body $body -UseBasicParsing
Write-Output "Status: $($r.StatusCode)"
Write-Output $r.Content
```

Esperado: `{"results":[]}` ou similar sem erros.

- [ ] **Passo 3: Verificar tabela e RPC foram criados**

```powershell
$PAT = "sbp_3556dab3e496989a38d3105492df46932d668cc1"
$sql = "SELECT table_name FROM information_schema.tables WHERE table_name = 'org_activity_log';"
$body = @{ query = $sql } | ConvertTo-Json
$r = Invoke-WebRequest `
  -Uri "https://api.supabase.com/v1/projects/ekexwfgkvimblauzuybn/database/query" `
  -Method POST `
  -Headers @{"Authorization"="Bearer $PAT"; "Content-Type"="application/json"} `
  -Body $body -UseBasicParsing
Write-Output $r.Content
```

Esperado: `{"results":[{"table_name":"org_activity_log"}]}`

- [ ] **Passo 4: Testar RLS — member não pode ver log**

No Supabase SQL Editor (autenticado como member):
```sql
-- Deve retornar vazio (RLS bloqueia) e não lançar erro
SELECT * FROM public.org_activity_log LIMIT 1;
```

- [ ] **Passo 5: Testar INSERT bloqueado para authenticated**

No Supabase SQL Editor (autenticado como qualquer usuário):
```sql
-- Deve falhar com erro de RLS/permissão
INSERT INTO public.org_activity_log (org_id, event_type)
VALUES (my_org_id(), 'test_event');
```
Esperado: `ERROR: new row violates row-level security policy`

- [ ] **Passo 6: Commit**

```bash
git add supabase/migrations/170_org_activity_log.sql
git commit -m "feat(db): tabela org_activity_log + RLS + RPCs + cron 90d"
```

---

## Task 2: Migration 171 — DB Triggers (Campaigns, Leads, Capture Forms)

**Files:**
- Create: `supabase/migrations/171_org_activity_triggers.sql`

- [ ] **Passo 1: Criar o arquivo de migration**

```sql
-- supabase/migrations/171_org_activity_triggers.sql

-- ─── CAMPANHAS ────────────────────────────────────────────────────────────────

-- campaign_created: AFTER INSERT
CREATE OR REPLACE FUNCTION public._trg_log_campaign_created()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.log_org_event(
    NEW.org_id,
    auth.uid(),
    'campaign_created',
    NEW.name,
    jsonb_build_object('channel', NEW.channel)
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_campaign_created ON public.campaigns;
CREATE TRIGGER trg_log_campaign_created
  AFTER INSERT ON public.campaigns
  FOR EACH ROW EXECUTE FUNCTION public._trg_log_campaign_created();

-- campaign_sent: AFTER UPDATE quando status muda para 'concluida'
CREATE OR REPLACE FUNCTION public._trg_log_campaign_sent()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'concluida' THEN
    PERFORM public.log_org_event(
      NEW.org_id,
      auth.uid(),
      'campaign_sent',
      NEW.name,
      jsonb_build_object(
        'channel',    NEW.channel,
        'recipients', NEW.total_recipients,
        'sent',       NEW.sent_count
      )
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_campaign_sent ON public.campaigns;
CREATE TRIGGER trg_log_campaign_sent
  AFTER UPDATE ON public.campaigns
  FOR EACH ROW EXECUTE FUNCTION public._trg_log_campaign_sent();

-- campaign_deleted: BEFORE DELETE
CREATE OR REPLACE FUNCTION public._trg_log_campaign_deleted()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.log_org_event(
    OLD.org_id,
    auth.uid(),
    'campaign_deleted',
    OLD.name,
    jsonb_build_object('channel', OLD.channel)
  );
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_campaign_deleted ON public.campaigns;
CREATE TRIGGER trg_log_campaign_deleted
  BEFORE DELETE ON public.campaigns
  FOR EACH ROW EXECUTE FUNCTION public._trg_log_campaign_deleted();

-- ─── LEADS ────────────────────────────────────────────────────────────────────
-- Usa statement-level trigger com transition table para distinguir:
--   • 1 linha  → lead_deleted      (entity_name = nome do lead)
--   • N linhas → leads_bulk_deleted (entity_name = "N leads excluídos")

CREATE OR REPLACE FUNCTION public._trg_log_leads_deleted()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_count int;
  v_name  text;
  v_org   uuid;
BEGIN
  SELECT COUNT(*),
         MIN(COALESCE(name, email, 'Lead sem nome')),
         MIN(org_id)
  INTO v_count, v_name, v_org
  FROM deleted;

  IF v_count = 0 THEN RETURN NULL; END IF;

  IF v_count = 1 THEN
    PERFORM public.log_org_event(
      v_org, auth.uid(), 'lead_deleted', v_name, '{}'::jsonb
    );
  ELSE
    PERFORM public.log_org_event(
      v_org, auth.uid(), 'leads_bulk_deleted',
      v_count || ' lead' || CASE WHEN v_count > 1 THEN 's' ELSE '' END || ' excluído' || CASE WHEN v_count > 1 THEN 's' ELSE '' END,
      jsonb_build_object('count', v_count)
    );
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_leads_deleted ON public.leads;
CREATE TRIGGER trg_log_leads_deleted
  AFTER DELETE ON public.leads
  REFERENCING OLD TABLE AS deleted
  FOR EACH STATEMENT EXECUTE FUNCTION public._trg_log_leads_deleted();

-- ─── FORMULÁRIOS ──────────────────────────────────────────────────────────────

-- form_created: AFTER INSERT
CREATE OR REPLACE FUNCTION public._trg_log_form_created()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.log_org_event(
    NEW.org_id,
    auth.uid(),
    'form_created',
    NEW.title,
    '{}'::jsonb
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_form_created ON public.capture_forms;
CREATE TRIGGER trg_log_form_created
  AFTER INSERT ON public.capture_forms
  FOR EACH ROW EXECUTE FUNCTION public._trg_log_form_created();

-- form_deleted: BEFORE DELETE
CREATE OR REPLACE FUNCTION public._trg_log_form_deleted()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.log_org_event(
    OLD.org_id,
    auth.uid(),
    'form_deleted',
    OLD.title,
    '{}'::jsonb
  );
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_form_deleted ON public.capture_forms;
CREATE TRIGGER trg_log_form_deleted
  BEFORE DELETE ON public.capture_forms
  FOR EACH ROW EXECUTE FUNCTION public._trg_log_form_deleted();
```

- [ ] **Passo 2: Deploy**

```powershell
$PAT = "sbp_3556dab3e496989a38d3105492df46932d668cc1"
$sql = Get-Content "supabase/migrations/171_org_activity_triggers.sql" -Raw -Encoding UTF8
$body = @{ query = $sql } | ConvertTo-Json -Depth 2
$r = Invoke-WebRequest `
  -Uri "https://api.supabase.com/v1/projects/ekexwfgkvimblauzuybn/database/query" `
  -Method POST `
  -Headers @{"Authorization"="Bearer $PAT"; "Content-Type"="application/json"} `
  -Body $body -UseBasicParsing
Write-Output "Status: $($r.StatusCode)"; Write-Output $r.Content
```

Esperado: sem erros.

- [ ] **Passo 3: Testar trigger de campanha**

No Supabase SQL Editor (como service_role):
```sql
-- Inserir campanha de teste
INSERT INTO public.campaigns (org_id, name, channel, status)
SELECT id, 'Campanha Teste Log', 'email', 'rascunho'
FROM public.organizations LIMIT 1;

-- Verificar evento gerado
SELECT event_type, entity_name, metadata, created_at
FROM public.org_activity_log
ORDER BY created_at DESC LIMIT 3;
```
Esperado: linha com `event_type = 'campaign_created'` e `entity_name = 'Campanha Teste Log'`.

- [ ] **Passo 4: Testar trigger de leads bulk delete**

```sql
-- Inserir 3 leads de teste
INSERT INTO public.leads (org_id, name, status)
SELECT o.id, 'Lead Teste ' || g, 'novo'
FROM public.organizations o, generate_series(1,3) g
LIMIT 3;

-- Guardar IDs
-- Deletar em massa
DELETE FROM public.leads WHERE name LIKE 'Lead Teste %';

-- Verificar
SELECT event_type, entity_name, metadata FROM public.org_activity_log
ORDER BY created_at DESC LIMIT 3;
```
Esperado: 1 linha com `event_type = 'leads_bulk_deleted'` e `metadata->>'count' = '3'`.

- [ ] **Passo 5: Commit**

```bash
git add supabase/migrations/171_org_activity_triggers.sql
git commit -m "feat(db): triggers de log para campaigns, leads e capture_forms"
```

---

## Task 3: Migration 172 — RPCs de Equipe com Log

**Files:**
- Create: `supabase/migrations/172_team_rpcs_with_log.sql`

- [ ] **Passo 1: Criar migration com versões atualizadas das RPCs**

```sql
-- supabase/migrations/172_team_rpcs_with_log.sql
-- Adiciona chamada a log_org_event nas RPCs de equipe existentes.

-- ─── remove_org_member: captura nome antes de deletar, loga depois ────────────
CREATE OR REPLACE FUNCTION public.remove_org_member(p_member_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role text;
  v_target_role text;
  v_org_id      uuid;
  v_target_name text;
BEGIN
  SELECT role, org_id INTO v_caller_role, v_org_id
  FROM public.profiles WHERE id = auth.uid();

  IF v_caller_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Apenas admins podem remover membros';
  END IF;

  SELECT role, full_name INTO v_target_role, v_target_name
  FROM public.profiles
  WHERE id = p_member_id AND org_id = v_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Membro não encontrado nesta organização';
  END IF;

  IF v_target_role = 'owner' THEN
    RAISE EXCEPTION 'O dono da organização não pode ser removido';
  END IF;

  IF v_target_role = 'admin' AND v_caller_role = 'admin' THEN
    RAISE EXCEPTION 'Apenas o dono pode remover um administrador';
  END IF;

  IF p_member_id = auth.uid() THEN
    RAISE EXCEPTION 'Não é possível remover a si mesmo';
  END IF;

  -- Remove o usuário (cascade deleta o profile)
  DELETE FROM auth.users WHERE id = p_member_id;

  -- Loga após deleção (usa variáveis capturadas antes)
  PERFORM public.log_org_event(
    v_org_id,
    auth.uid(),
    'member_removed',
    v_target_name,
    jsonb_build_object('role', v_target_role)
  );
END;
$$;

-- ─── update_member_role: captura role antigo, loga mudança ───────────────────
CREATE OR REPLACE FUNCTION public.update_member_role(p_member_id uuid, p_new_role text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role text;
  v_target_role text;
  v_target_name text;
  v_org_id      uuid;
BEGIN
  IF p_new_role NOT IN ('admin', 'member') THEN
    RAISE EXCEPTION 'Papel inválido. Use "admin" ou "member"';
  END IF;

  SELECT role, org_id INTO v_caller_role, v_org_id
  FROM public.profiles WHERE id = auth.uid();

  IF v_caller_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Acesso negado';
  END IF;

  SELECT role, full_name INTO v_target_role, v_target_name
  FROM public.profiles
  WHERE id = p_member_id AND org_id = v_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Membro não encontrado';
  END IF;

  IF v_target_role = 'owner' THEN
    RAISE EXCEPTION 'O papel do dono não pode ser alterado';
  END IF;

  IF v_target_role = 'admin' AND v_caller_role = 'admin' AND p_new_role = 'member' THEN
    RAISE EXCEPTION 'Apenas o dono pode alterar o papel de um administrador';
  END IF;

  PERFORM set_config('app.trusted_role_update', 'true', true);

  UPDATE public.profiles
  SET role = p_new_role
  WHERE id = p_member_id AND org_id = v_org_id;

  PERFORM set_config('app.trusted_role_update', 'false', true);

  -- Log da mudança de papel
  PERFORM public.log_org_event(
    v_org_id,
    auth.uid(),
    'member_role_changed',
    v_target_name,
    jsonb_build_object('from', v_target_role, 'to', p_new_role)
  );
END;
$$;
```

- [ ] **Passo 2: Deploy**

```powershell
$PAT = "sbp_3556dab3e496989a38d3105492df46932d668cc1"
$sql = Get-Content "supabase/migrations/172_team_rpcs_with_log.sql" -Raw -Encoding UTF8
$body = @{ query = $sql } | ConvertTo-Json -Depth 2
$r = Invoke-WebRequest `
  -Uri "https://api.supabase.com/v1/projects/ekexwfgkvimblauzuybn/database/query" `
  -Method POST `
  -Headers @{"Authorization"="Bearer $PAT"; "Content-Type"="application/json"} `
  -Body $body -UseBasicParsing
Write-Output "Status: $($r.StatusCode)"; Write-Output $r.Content
```

- [ ] **Passo 3: Commit**

```bash
git add supabase/migrations/172_team_rpcs_with_log.sql
git commit -m "feat(db): remove_org_member e update_member_role com log de auditoria"
```

---

## Task 4: Edge Functions — collect-leads, submit-capture-form, invite-member

**Files:**
- Modify: `supabase/functions/collect-leads/index.ts`
- Modify: `supabase/functions/submit-capture-form/index.ts`
- Modify: `supabase/functions/invite-member/index.ts`

### 4a — collect-leads

- [ ] **Passo 1: Localizar o bloco após insert bem-sucedido**

No arquivo `supabase/functions/collect-leads/index.ts`, encontrar o bloco:
```typescript
if (toInsert.length > 0) {
  const { data: inserted, error: insertError } = await serviceClient
    .from('leads').insert(toInsert).select('id')
  if (insertError) throw new Error(insertError.message ?? JSON.stringify(insertError))
  insertedCount = inserted?.length ?? 0
  insertedIds = (inserted ?? []).map((r: { id: string }) => r.id)
}
```

- [ ] **Passo 2: Adicionar chamada de log imediatamente após**

Adicionar após `insertedIds = ...`:
```typescript
  if (insertedCount > 0) {
    await serviceClient.rpc('log_org_event', {
      p_org_id:      orgId,
      p_actor_id:    callerUserId ?? null,
      p_event_type:  'leads_imported',
      p_entity_name: `${insertedCount} lead${insertedCount !== 1 ? 's' : ''} importado${insertedCount !== 1 ? 's' : ''}`,
      p_metadata:    { count: insertedCount, source: 'google_maps' },
    }).catch((e: unknown) => console.warn('[collect-leads] log_org_event falhou:', e))
  }
```

### 4b — submit-capture-form

- [ ] **Passo 3: Adicionar service client no topo da função**

No arquivo `supabase/functions/submit-capture-form/index.ts`, dentro do handler (logo após criar `sb` com anon key), adicionar:
```typescript
const sbService = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
)
```

- [ ] **Passo 4: Adicionar log após lead criado com sucesso**

Encontrar o bloco onde `createdLeadId` é definido:
```typescript
} else {
  createdLeadId = insertedLead?.id ?? null
}
```

Adicionar após:
```typescript
  if (createdLeadId && !existing) {
    await sbService.rpc('log_org_event', {
      p_org_id:      form.org_id,
      p_actor_id:    null,
      p_event_type:  'form_submitted',
      p_entity_name: form.title ?? 'Formulário',
      p_metadata:    { lead_name: name ?? '', form_id: form.id },
    }).catch((e: unknown) => console.warn('[submit-capture-form] log_org_event falhou:', e))
  }
```

**Nota:** `form.title` requer adicionar `title` ao SELECT da query do form. Alterar:
```typescript
.select('id, org_id, active, confirmation_message, redirect_url, fields')
```
Para:
```typescript
.select('id, org_id, active, confirmation_message, redirect_url, fields, title')
```

### 4c — invite-member

- [ ] **Passo 5: Adicionar log após convite inserido**

No arquivo `supabase/functions/invite-member/index.ts`, encontrar:
```typescript
const { data: invite, error: insertError } = await supabase
  .from('org_invites')
  .insert({ org_id: orgId, email, role, invited_by: user.id })
  .select('token')
  .single()
```

Adicionar após (dentro do bloco `if (!insertError)`):
```typescript
await supabase.rpc('log_org_event', {
  p_org_id:      orgId,
  p_actor_id:    user.id,
  p_event_type:  'member_invited',
  p_entity_name: email,
  p_metadata:    { role },
}).catch((e: unknown) => console.warn('[invite-member] log_org_event falhou:', e))
```

- [ ] **Passo 6: Deploy das três funções**

```bash
npx supabase functions deploy collect-leads
npx supabase functions deploy submit-capture-form
npx supabase functions deploy invite-member
```

- [ ] **Passo 7: Commit**

```bash
git add supabase/functions/collect-leads/index.ts
git add supabase/functions/submit-capture-form/index.ts
git add supabase/functions/invite-member/index.ts
git commit -m "feat(functions): log de atividade em collect-leads, submit-capture-form e invite-member"
```

---

## Task 5: Edge Function stripe-webhook — Log de Plano e Topups

**Files:**
- Modify: `supabase/functions/stripe-webhook/index.ts`

- [ ] **Passo 1: Adicionar log em plan_purchased**

No arquivo `supabase/functions/stripe-webhook/index.ts`, dentro do case `checkout.session.completed`, encontrar o bloco de assinatura recorrente (`mode === 'subscription'`):

```typescript
await supabase.from('subscriptions').upsert({
  org_id: orgId,
  // ...
}, { onConflict: 'org_id' })
```

Adicionar imediatamente após o `upsert`:
```typescript
await supabase.rpc('log_org_event', {
  p_org_id:      orgId,
  p_actor_id:    null,
  p_event_type:  'plan_purchased',
  p_entity_name: `Plano ${plan}`,
  p_metadata:    {
    plan,
    amount_cents: session.amount_total ?? 0,
  },
}).catch((e: unknown) => console.warn('[stripe-webhook] log plan_purchased falhou:', e))
```

- [ ] **Passo 2: Adicionar log em lead_topup**

Dentro do branch `purpose === 'lead_topup'` (mode `payment`), após `add_extra_leads()` ser chamado com sucesso, adicionar:
```typescript
await supabase.rpc('log_org_event', {
  p_org_id:      orgId,
  p_actor_id:    null,
  p_event_type:  'extra_leads_purchased',
  p_entity_name: `${leadsAmount} leads extras`,
  p_metadata:    {
    count:        leadsAmount,
    amount_cents: session.amount_total ?? 0,
  },
}).catch((e: unknown) => console.warn('[stripe-webhook] log extra_leads falhou:', e))
```

- [ ] **Passo 3: Adicionar log em ai_topup**

Dentro do branch `purpose === 'ai_topup'` (mode `payment`), após `add_extra_ai_qualifications()` ser chamado com sucesso, adicionar:
```typescript
await supabase.rpc('log_org_event', {
  p_org_id:      orgId,
  p_actor_id:    null,
  p_event_type:  'extra_ai_purchased',
  p_entity_name: `${qualifs} qualificações IA`,
  p_metadata:    {
    count:        qualifs,
    amount_cents: session.amount_total ?? 0,
  },
}).catch((e: unknown) => console.warn('[stripe-webhook] log extra_ai falhou:', e))
```

- [ ] **Passo 4: Deploy**

```bash
npx supabase functions deploy stripe-webhook
```

- [ ] **Passo 5: Commit**

```bash
git add supabase/functions/stripe-webhook/index.ts
git commit -m "feat(functions): log de plano e topups no stripe-webhook"
```

---

## Task 6: Componente ActivityLogSection.tsx

**Files:**
- Create: `src/components/features/settings/ActivityLogSection.tsx`

- [ ] **Passo 1: Criar o componente completo**

```typescript
// src/components/features/settings/ActivityLogSection.tsx
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useOrg } from '@/contexts/OrgContext'
import {
  MegaphoneSimple, UsersThree, CreditCard, ClipboardText,
  Funnel, Gear, Clock, ArrowLeft, ArrowRight, Warning,
  User, CalendarBlank,
} from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'

// ─── Types ────────────────────────────────────────────────────────────────────
type LogEntry = {
  id: string
  event_type: string
  entity_name: string | null
  metadata: Record<string, unknown>
  created_at: string
  actor_id: string | null
  actor_name: string | null
  actor_role: string | null
  total_count: number
}

type Filters = {
  eventType: string
  actorId: string   // '' = todos, '00000000-0000-0000-0000-000000000000' = sistema
  period: string    // 'all' | 'today' | '7d' | '30d' | '90d'
}

// ─── Config de eventos ────────────────────────────────────────────────────────
type EventConf = { label: string; badge: string; icon: React.ReactNode; category: string }

const EVENT_CONFIG: Record<string, EventConf> = {
  campaign_created:      { label: 'Campanha criada',          badge: 'bg-emerald-500/10 text-emerald-700 border-emerald-500/20',  icon: <MegaphoneSimple size={13} weight="bold" />, category: 'Campanhas' },
  campaign_sent:         { label: 'Campanha enviada',         badge: 'bg-emerald-500/10 text-emerald-700 border-emerald-500/20',  icon: <MegaphoneSimple size={13} weight="bold" />, category: 'Campanhas' },
  campaign_deleted:      { label: 'Campanha excluída',        badge: 'bg-red-500/10 text-red-700 border-red-500/20',             icon: <MegaphoneSimple size={13} weight="bold" />, category: 'Campanhas' },
  leads_imported:        { label: 'Leads importados',         badge: 'bg-blue-500/10 text-blue-700 border-blue-500/20',          icon: <Funnel size={13} weight="bold" />,          category: 'Leads' },
  lead_deleted:          { label: 'Lead excluído',            badge: 'bg-blue-500/10 text-blue-700 border-blue-500/20',          icon: <Funnel size={13} weight="bold" />,          category: 'Leads' },
  leads_bulk_deleted:    { label: 'Leads excluídos',          badge: 'bg-blue-500/10 text-blue-700 border-blue-500/20',          icon: <Funnel size={13} weight="bold" />,          category: 'Leads' },
  form_created:          { label: 'Formulário criado',        badge: 'bg-sky-500/10 text-sky-700 border-sky-500/20',             icon: <ClipboardText size={13} weight="bold" />,   category: 'Formulários' },
  form_deleted:          { label: 'Formulário excluído',      badge: 'bg-sky-500/10 text-sky-700 border-sky-500/20',             icon: <ClipboardText size={13} weight="bold" />,   category: 'Formulários' },
  form_submitted:        { label: 'Formulário preenchido',    badge: 'bg-sky-500/10 text-sky-700 border-sky-500/20',             icon: <ClipboardText size={13} weight="bold" />,   category: 'Formulários' },
  plan_purchased:        { label: 'Plano renovado',           badge: 'bg-violet-500/10 text-violet-700 border-violet-500/20',    icon: <CreditCard size={13} weight="bold" />,      category: 'Plano' },
  extra_leads_purchased: { label: 'Leads extras comprados',   badge: 'bg-violet-500/10 text-violet-700 border-violet-500/20',    icon: <CreditCard size={13} weight="bold" />,      category: 'Plano' },
  extra_ai_purchased:    { label: 'IA extras comprados',      badge: 'bg-violet-500/10 text-violet-700 border-violet-500/20',    icon: <CreditCard size={13} weight="bold" />,      category: 'Plano' },
  member_invited:        { label: 'Membro convidado',         badge: 'bg-orange-500/10 text-orange-700 border-orange-500/20',    icon: <UsersThree size={13} weight="bold" />,      category: 'Equipe' },
  member_removed:        { label: 'Membro removido',          badge: 'bg-orange-500/10 text-orange-700 border-orange-500/20',    icon: <UsersThree size={13} weight="bold" />,      category: 'Equipe' },
  member_role_changed:   { label: 'Papel alterado',           badge: 'bg-orange-500/10 text-orange-700 border-orange-500/20',    icon: <UsersThree size={13} weight="bold" />,      category: 'Equipe' },
}

const CATEGORIES = [
  { label: 'Todos os tipos',  value: '' },
  { label: 'Campanhas',       value: 'campaign_' },
  { label: 'Leads',           value: 'lead' },
  { label: 'Formulários',     value: 'form_' },
  { label: 'Plano',           value: 'plan_|extra_' },
  { label: 'Equipe',          value: 'member_' },
]

const PERIODS = [
  { label: 'Todo período', value: 'all' },
  { label: 'Hoje',         value: 'today' },
  { label: 'Últimos 7 dias',  value: '7d' },
  { label: 'Últimos 30 dias', value: '30d' },
  { label: 'Últimos 90 dias', value: '90d' },
]

const PAGE_SIZE = 50

// ─── Helpers ──────────────────────────────────────────────────────────────────
function getFromDate(period: string): string | null {
  if (period === 'all') return null
  const now = new Date()
  if (period === 'today') { now.setHours(0, 0, 0, 0); return now.toISOString() }
  const days = period === '7d' ? 7 : period === '30d' ? 30 : 90
  return new Date(now.getTime() - days * 86_400_000).toISOString()
}

function formatRelative(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime()
  const mins = Math.floor(diff / 60_000)
  if (mins < 1)   return 'agora'
  if (mins < 60)  return `há ${mins}min`
  const hrs = Math.floor(diff / 3_600_000)
  if (hrs < 24)   return `há ${hrs}h`
  const days = Math.floor(diff / 86_400_000)
  if (days === 1) return 'ontem'
  if (days < 7)   return `há ${days} dias`
  return new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' })
}

function formatExact(iso: string): string {
  return new Date(iso).toLocaleString('pt-BR', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  })
}

function renderDetail(entry: LogEntry): string {
  const m = entry.metadata
  switch (entry.event_type) {
    case 'campaign_sent':         return `${m.sent ?? 0} enviados · ${m.channel}`
    case 'campaign_created':
    case 'campaign_deleted':      return m.channel as string ?? ''
    case 'leads_imported':        return `${m.count} leads · ${m.source}`
    case 'form_submitted':        return m.lead_name as string ?? ''
    case 'plan_purchased':        return `Plano ${m.plan}`
    case 'extra_leads_purchased': return `+${m.count} leads extras`
    case 'extra_ai_purchased':    return `+${m.count} qualificações`
    case 'member_invited':        return `Como ${m.role}`
    case 'member_role_changed':   return `${m.from} → ${m.to}`
    default: return ''
  }
}

function categoryToEventTypes(value: string): string[] | null {
  if (!value) return null
  return Object.keys(EVENT_CONFIG).filter(k => {
    const parts = value.split('|')
    return parts.some(p => k.startsWith(p.replace('_', '')))
  })
}

// ─── Retenção: data mais antiga visível ───────────────────────────────────────
function oldestVisibleDate(): string {
  const d = new Date(Date.now() - 90 * 86_400_000)
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' })
}

// ─── Componente principal ─────────────────────────────────────────────────────
export function ActivityLogSection() {
  const { org, members } = useOrg()
  const [page,    setPage]    = useState(0)
  const [filters, setFilters] = useState<Filters>({ eventType: '', actorId: '', period: '30d' })

  function resetPage() { setPage(0) }
  function setFilter<K extends keyof Filters>(key: K, val: Filters[K]) {
    setFilters(f => ({ ...f, [key]: val }))
    resetPage()
  }

  const fromDate = getFromDate(filters.period)
  // Para filtro de eventType, precisamos mapear categoria → tipos individuais
  // Passamos o primeiro tipo correspondente ou null para "todos"
  // A RPC aceita event_type exato — filtramos no frontend por categoria
  const { data: rows = [], isLoading, isError } = useQuery({
    queryKey: ['org-activity-log', org?.id, page, filters],
    queryFn: async () => {
      const actorParam =
        filters.actorId === '' ? undefined
        : filters.actorId === '00000000-0000-0000-0000-000000000000' ? '00000000-0000-0000-0000-000000000000'
        : filters.actorId

      const { data, error } = await supabase.rpc('get_org_activity_log', {
        p_limit:      PAGE_SIZE,
        p_offset:     page * PAGE_SIZE,
        p_event_type: null,                // filtramos por categoria no frontend
        p_actor_id:   actorParam ?? null,
        p_from:       fromDate ?? null,
        p_to:         null,
      })
      if (error) throw error
      return (data ?? []) as LogEntry[]
    },
    enabled: !!org?.id,
    staleTime: 30_000,
  })

  // Filtro de categoria no lado do cliente (evita N queries por tipo)
  const filtered = filters.eventType
    ? rows.filter(r => {
        const parts = filters.eventType.split('|')
        return parts.some(p => r.event_type.startsWith(p.replace(/[_$]/g, '')))
      })
    : rows

  const totalCount  = rows[0]?.total_count ?? 0
  const totalPages  = Math.ceil(totalCount / PAGE_SIZE)
  const hasNext     = page + 1 < totalPages
  const hasPrev     = page > 0

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      {/* Header */}
      <div className="px-5 py-4 border-b flex items-center gap-2">
        <Clock size={18} className="text-muted-foreground" weight="duotone" />
        <div>
          <h3 className="font-semibold text-sm">Histórico de Atividades</h3>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            Registros dos últimos 90 dias da sua organização
          </p>
        </div>
      </div>

      {/* Banner de retenção */}
      <div className="px-5 py-2.5 bg-muted/40 border-b flex items-center gap-2 text-[11px] text-muted-foreground">
        <Warning size={13} className="shrink-0 text-amber-500" weight="fill" />
        Eventos são mantidos por 90 dias. Registros anteriores a{' '}
        <span className="font-medium text-foreground">{oldestVisibleDate()}</span>{' '}
        são removidos automaticamente.
      </div>

      {/* Filtros */}
      <div className="px-5 py-3 border-b flex flex-wrap items-center gap-2">
        {/* Tipo */}
        <select
          value={filters.eventType}
          onChange={e => setFilter('eventType', e.target.value)}
          className="h-8 rounded-lg border bg-background px-2.5 text-xs text-foreground outline-none focus:ring-2 focus:ring-ring"
        >
          {CATEGORIES.map(c => (
            <option key={c.value} value={c.value}>{c.label}</option>
          ))}
        </select>

        {/* Período */}
        <select
          value={filters.period}
          onChange={e => setFilter('period', e.target.value)}
          className="h-8 rounded-lg border bg-background px-2.5 text-xs text-foreground outline-none focus:ring-2 focus:ring-ring"
        >
          {PERIODS.map(p => (
            <option key={p.value} value={p.value}>{p.label}</option>
          ))}
        </select>

        {/* Usuário */}
        <select
          value={filters.actorId}
          onChange={e => setFilter('actorId', e.target.value)}
          className="h-8 rounded-lg border bg-background px-2.5 text-xs text-foreground outline-none focus:ring-2 focus:ring-ring"
        >
          <option value="">Todos os usuários</option>
          <option value="00000000-0000-0000-0000-000000000000">⚙ Sistema</option>
          {(members ?? []).map(m => (
            <option key={m.id} value={m.id}>{m.full_name}</option>
          ))}
        </select>

        {/* Limpar filtros */}
        {(filters.eventType || filters.actorId || filters.period !== '30d') && (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 text-xs text-muted-foreground"
            onClick={() => { setFilters({ eventType: '', actorId: '', period: '30d' }); resetPage() }}
          >
            Limpar filtros
          </Button>
        )}

        {totalCount > 0 && (
          <span className="ml-auto text-[11px] text-muted-foreground">
            {totalCount} evento{totalCount !== 1 ? 's' : ''}
          </span>
        )}
      </div>

      {/* Tabela */}
      {isLoading ? (
        <div className="flex items-center justify-center py-16 text-sm text-muted-foreground gap-2">
          <div className="h-4 w-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
          Carregando...
        </div>
      ) : isError ? (
        <div className="flex items-center justify-center py-16 text-sm text-destructive gap-2">
          <Warning size={16} weight="fill" />
          Erro ao carregar histórico
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 gap-2 text-center">
          <Clock size={32} className="text-muted-foreground/40" weight="duotone" />
          <p className="text-sm font-medium text-muted-foreground">Nenhuma atividade encontrada</p>
          <p className="text-xs text-muted-foreground/70 max-w-xs">
            Os eventos aparecerão aqui conforme a equipe usar a plataforma.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/30">
                <th className="text-left px-5 py-3 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Evento</th>
                <th className="text-left px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Quem</th>
                <th className="text-left px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Detalhes</th>
                <th className="text-right px-5 py-3 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Data</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {filtered.map(entry => {
                const conf = EVENT_CONFIG[entry.event_type] ?? {
                  label:    entry.event_type,
                  badge:    'bg-muted text-muted-foreground border-border',
                  icon:     <Gear size={13} />,
                  category: 'Outro',
                }
                const detail = renderDetail(entry)

                return (
                  <tr key={entry.id} className="hover:bg-muted/20 transition-colors">
                    {/* Evento */}
                    <td className="px-5 py-3">
                      <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium border ${conf.badge}`}>
                        {conf.icon}
                        {conf.label}
                      </span>
                    </td>

                    {/* Quem */}
                    <td className="px-4 py-3">
                      {entry.actor_id ? (
                        <div className="flex items-center gap-1.5">
                          <div className="h-5 w-5 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                            <User size={11} className="text-primary" weight="bold" />
                          </div>
                          <span className="text-xs truncate max-w-[120px]" title={entry.actor_name ?? ''}>
                            {entry.actor_name ?? 'Usuário'}
                          </span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <div className="h-5 w-5 rounded-full bg-muted flex items-center justify-center shrink-0">
                            <Gear size={11} className="text-muted-foreground" weight="bold" />
                          </div>
                          <span className="text-xs text-muted-foreground">Sistema</span>
                        </div>
                      )}
                    </td>

                    {/* Detalhes */}
                    <td className="px-4 py-3">
                      <div className="flex flex-col gap-0.5">
                        {entry.entity_name && (
                          <span className="text-xs font-medium truncate max-w-[200px]" title={entry.entity_name}>
                            {entry.entity_name}
                          </span>
                        )}
                        {detail && (
                          <span className="text-[11px] text-muted-foreground">{detail}</span>
                        )}
                      </div>
                    </td>

                    {/* Data */}
                    <td className="px-5 py-3 text-right">
                      <span
                        className="text-xs text-muted-foreground cursor-default"
                        title={formatExact(entry.created_at)}
                      >
                        {formatRelative(entry.created_at)}
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Paginação */}
      {totalPages > 1 && (
        <div className="px-5 py-3 border-t flex items-center justify-between">
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 text-xs"
            disabled={!hasPrev}
            onClick={() => setPage(p => p - 1)}
          >
            <ArrowLeft size={13} />
            Anterior
          </Button>

          <span className="text-xs text-muted-foreground">
            Página {page + 1} de {totalPages}
          </span>

          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 text-xs"
            disabled={!hasNext}
            onClick={() => setPage(p => p + 1)}
          >
            Próxima
            <ArrowRight size={13} />
          </Button>
        </div>
      )}
    </div>
  )
}
```

- [ ] **Passo 2: Verificar que `useOrg` expõe `members`**

Abrir `src/contexts/OrgContext.tsx` e verificar se o contexto expõe uma lista de membros. Se não expor, adicionar uma query interna ao contexto:
```typescript
// Dentro do OrgContext, após carregar org:
const [members, setMembers] = useState<{ id: string; full_name: string; role: string }[]>([])

// Ao carregar org:
if (orgData) {
  const { data: memberData } = await supabase
    .from('profiles')
    .select('id, full_name, role')
    .eq('org_id', orgData.id)
    .order('full_name')
  setMembers(memberData ?? [])
}
```

Se `members` já for exposto de outra forma no contexto, adaptar o import no componente.

- [ ] **Passo 3: Commit**

```bash
git add src/components/features/settings/ActivityLogSection.tsx
git commit -m "feat(ui): componente ActivityLogSection com tabela, filtros e paginação"
```

---

## Task 7: Integração em Settings.tsx

**Files:**
- Modify: `src/pages/Settings.tsx`

- [ ] **Passo 1: Adicionar import**

No topo de `src/pages/Settings.tsx`, junto com os outros imports de sections:
```typescript
import { ActivityLogSection } from '@/components/features/settings/ActivityLogSection'
```

- [ ] **Passo 2: Renderizar a seção para admins**

Dentro do JSX de Settings, **antes** de `<DataRetentionSection />` (para manter ordem lógica — histórico antes de retenção):
```tsx
{/* Histórico de Atividades — apenas admins */}
{isAdmin && <ActivityLogSection />}
```

- [ ] **Passo 3: Verificar layout**

Executar o projeto localmente (`pnpm dev`) e:
1. Acessar Settings como **owner/admin** — aba Histórico deve aparecer
2. Acessar Settings como **member** — Histórico não deve aparecer
3. Verificar que o componente não quebra o layout das outras seções
4. Testar com tela menor (mobile) — tabela deve ter scroll horizontal

- [ ] **Passo 4: Commit**

```bash
git add src/pages/Settings.tsx
git commit -m "feat(settings): aba Histórico de Atividades para admins"
```

---

## Task 8: Deploy Final e Smoke Test

- [ ] **Passo 1: Push para main e deploy EasyPanel**

```bash
git push origin main
```

```powershell
$body = '{"json":{"projectName":"systems","serviceName":"diz-para","forceRebuild":true}}'
Invoke-WebRequest `
  -Uri "https://painel-admin.vnone.com.br/api/trpc/services.app.deployService" `
  -Method POST `
  -Headers @{"Authorization"="Bearer e16676afff2663af38c28278e9bfb1a5dab883d0c986e2687f2bf3038b091c6b"; "Content-Type"="application/json"} `
  -Body $body -UseBasicParsing
```

- [ ] **Passo 2: Smoke test de RLS — member não vê histórico**

No Supabase SQL Editor, logar como usuário com role `member` e executar:
```sql
SELECT COUNT(*) FROM public.org_activity_log;
-- Deve retornar 0 (RLS bloqueia)
SELECT public.get_org_activity_log();
-- Deve lançar 'Acesso negado'
```

- [ ] **Passo 3: Smoke test de RLS — isolamento entre orgs**

Verificar que um admin da Org A não consegue ver eventos da Org B:
```sql
-- Executar como admin da Org A
SELECT org_id, COUNT(*) FROM public.get_org_activity_log()
GROUP BY org_id;
-- Deve retornar apenas o org_id da Org A
```

- [ ] **Passo 4: Smoke test funcional — criar campanha e verificar log**

1. Como admin, criar uma campanha em Settings → Campanhas
2. Verificar em Settings → Histórico que aparece `campaign_created`
3. Filtrar por "Campanhas" — evento deve permanecer visível
4. Filtrar por "Equipe" — evento deve desaparecer

- [ ] **Passo 5: Smoke test de paginação**

No Supabase SQL Editor (service_role), inserir 55 eventos de teste:
```sql
INSERT INTO public.org_activity_log (org_id, event_type, entity_name)
SELECT
  (SELECT org_id FROM public.profiles WHERE role = 'owner' LIMIT 1),
  'campaign_created',
  'Campanha Teste ' || g
FROM generate_series(1, 55) g;
```

No browser, verificar:
- Página 1: 50 eventos
- Botão "Próxima" habilitado
- Página 2: 5 eventos
- Botão "Anterior" funcional
- Indicador "Página 2 de 2" correto

Após verificar, limpar dados de teste:
```sql
DELETE FROM public.org_activity_log WHERE entity_name LIKE 'Campanha Teste %';
```

- [ ] **Passo 6: Verificar cron registrado**

```sql
SELECT jobname, schedule, command, active
FROM cron.job
WHERE jobname = 'dizpara-activity-log-cleanup';
```
Esperado: linha com `schedule = '0 3 * * *'` e `active = true`.
