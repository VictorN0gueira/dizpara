# Auto-suspensão/reativação por inadimplência + fix de latência do realtime — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Suspender automaticamente orgs inadimplentes há mais de 14 dias além do grace period atual, reativá-las automaticamente quando a Stripe confirmar pagamento (sem nunca desfazer uma suspensão manual por abuso), e fechar a lacuna de latência do Realtime que hoje exige reload manual pra a tela de "Conta suspensa" aparecer.

**Architecture:** Um cron horário no Postgres (`auto_suspend_overdue_orgs()`) espelha o padrão já existente em `trigger_grace_warnings` (migration 032). Um trigger `AFTER UPDATE` em `subscriptions` cobre a reativação sem precisar tocar no `stripe-webhook`. Ambos usam `suspended_by IS NULL` como marcador de "suspensão automática" vs "suspensão manual de admin". Um novo tipo de e-mail transacional (`account_reactivated`) reaproveita a infraestrutura de `send-transactional-email` já existente. No frontend, um polling leve complementa (não substitui) a subscription de Realtime já existente em `OrgContext.tsx`.

**Tech Stack:** PostgreSQL (`pg_cron`, `pg_net`, triggers, `SECURITY DEFINER`), Supabase Edge Functions (Deno + nodemailer), React + TypeScript (Context API).

**Nota sobre verificação:** este repositório não tem suite de testes automatizada para migrations SQL nem para Edge Functions (confirmado: nenhum arquivo `*.test.ts`/`*_test.ts` em `supabase/`) — a verificação estabelecida no projeto é manual, direto contra o banco self-hosted (`docker exec ... psql`) e via `curl`/logs após deploy, como documentado em `Acessos/Servidor VPS.md`. As tarefas abaixo seguem esse padrão real do projeto em vez de inventar um framework de teste que não existe aqui. O frontend TEM `vitest` (`src/lib/__tests__/`), mas só cobre funções puras — não há harness de teste para `Context` com Supabase/Realtime mockado, então a Task 6 (polling) também é verificada manualmente.

---

### Task 1: Migration SQL — auto-suspensão + auto-reativação

**Files:**
- Create: `supabase/migrations/253_auto_suspend_overdue_orgs.sql`

- [ ] **Step 1: Escrever a migration completa**

```sql
-- Migration 253 — Auto-suspensão por inadimplência prolongada + auto-reativação
--
-- Problema: hoje suspender/reativar uma org por falta de pagamento é 100%
-- manual (o operador precisa lembrar de checar orgs "overdue" há muito tempo
-- e suspender via painel admin, e depois lembrar de reativar quando o cliente
-- paga). O fluxo de grace period (3 dias, migration 032/106) já bloqueia o
-- acesso via "overdue", mas não marca a org como suspended_at.
--
-- Esta migration adiciona:
-- 1. auto_suspend_overdue_orgs() — cron horário. Suspende orgs com
--    subscriptions.status='past_due' cujo grace_period_end expirou há mais
--    de 14 dias. Usa suspended_by = NULL como marcador de "suspensão
--    automática" (nunca confundir com suspensão manual de admin, que sempre
--    tem suspended_by = <uuid do admin>).
-- 2. auto_unsuspend_on_payment_recovered() — trigger AFTER UPDATE em
--    subscriptions. Quando status muda para 'active', reativa a org SE E
--    SOMENTE SE ela estava suspensa com suspended_by IS NULL (suspensão
--    automática). Nunca reativa suspensão manual (ex.: abuso) — mesmo que a
--    assinatura Stripe volte a ficar ativa.
--
-- Ambas reusam o padrão de envio de email via pg_net + vault secrets
-- ('transactional_url', 'internal_function_token') já estabelecido em
-- trigger_grace_warnings (migration 032).

-- ============================================================
-- 1. Auto-suspensão — cron horário
-- ============================================================
create or replace function public.auto_suspend_overdue_orgs()
returns table(org_id uuid, sent boolean)
language plpgsql
security definer
set search_path = public, extensions, vault
as $$
declare
  v_sub            record;
  v_url            text;
  v_internal_token text;
  v_request_id     bigint;
  v_payload        jsonb;
  v_has_admin      boolean;
  v_reason         text := 'Suspensa automaticamente por inadimplência (mais de 14 dias sem pagamento desde o fim do período de tolerância)';
begin
  select decrypted_secret into v_url
  from vault.decrypted_secrets where name = 'transactional_url' limit 1;
  select decrypted_secret into v_internal_token
  from vault.decrypted_secrets where name = 'internal_function_token' limit 1;

  if v_url is null or v_internal_token is null or length(v_url) = 0 or length(v_internal_token) = 0 then
    raise exception 'Vault secret "transactional_url" ou "internal_function_token" ausente. Crie via vault.create_secret(...)';
  end if;

  for v_sub in
    select s.org_id
    from public.subscriptions s
    join public.organizations o on o.id = s.org_id
    where s.status = 'past_due'
      and s.stripe_subscription_id is not null
      and s.grace_period_end is not null
      and s.grace_period_end <= now() - interval '14 days'
      and o.suspended_at is null
  loop
    -- Anti-lateral-movement: nunca suspende org com platform admin dentro
    -- (mesma regra do suspendOrg() manual em admin-actions/index.ts) — senão
    -- o cron poderia trancar o próprio admin fora do painel.
    select exists (
      select 1 from public.profiles p
      join public.platform_admins pa on pa.user_id = p.id
      where p.org_id = v_sub.org_id
    ) into v_has_admin;

    if v_has_admin then
      continue;
    end if;

    update public.organizations
    set suspended_at = now(),
        suspended_reason = v_reason,
        suspended_by = null
    where id = v_sub.org_id;

    v_payload := jsonb_build_object(
      'type', 'account_suspended',
      'org_id', v_sub.org_id,
      'reason', v_reason
    );

    select net.http_post(
      url := v_url,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'X-Internal-Token', v_internal_token
      ),
      body := v_payload,
      timeout_milliseconds := 15000
    ) into v_request_id;

    org_id := v_sub.org_id;
    sent := v_request_id is not null;
    return next;
  end loop;

  return;
end;
$$;

grant execute on function public.auto_suspend_overdue_orgs() to service_role;

do $cron_setup_suspend$
begin
  if exists (select 1 from cron.job where jobname = 'auto-suspend-overdue-orgs') then
    perform cron.unschedule('auto-suspend-overdue-orgs');
  end if;
  perform cron.schedule(
    'auto-suspend-overdue-orgs',
    '0 * * * *',
    'select public.auto_suspend_overdue_orgs();'
  );
end
$cron_setup_suspend$;

-- ============================================================
-- 2. Auto-reativação — trigger no pagamento confirmado
-- ============================================================
create or replace function public.auto_unsuspend_on_payment_recovered()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, vault
as $$
declare
  v_org            record;
  v_url            text;
  v_internal_token text;
  v_payload        jsonb;
begin
  select id, suspended_at, suspended_by into v_org
  from public.organizations
  where id = new.org_id;

  -- Só age se a org estiver suspensa E a suspensão for automática
  -- (suspended_by IS NULL). Suspensão manual de admin (abuso etc.) nunca é
  -- desfeita por este trigger, mesmo que o pagamento volte a ficar ativo.
  if v_org.suspended_at is null or v_org.suspended_by is not null then
    return new;
  end if;

  update public.organizations
  set suspended_at = null,
      suspended_reason = null,
      suspended_by = null
  where id = v_org.id;

  select decrypted_secret into v_url
  from vault.decrypted_secrets where name = 'transactional_url' limit 1;
  select decrypted_secret into v_internal_token
  from vault.decrypted_secrets where name = 'internal_function_token' limit 1;

  if v_url is not null and v_internal_token is not null and length(v_url) > 0 and length(v_internal_token) > 0 then
    v_payload := jsonb_build_object(
      'type', 'account_reactivated',
      'org_id', v_org.id
    );
    perform net.http_post(
      url := v_url,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'X-Internal-Token', v_internal_token
      ),
      body := v_payload,
      timeout_milliseconds := 15000
    );
  end if;

  return new;
end;
$$;

drop trigger if exists trg_auto_unsuspend_on_payment_recovered on public.subscriptions;
create trigger trg_auto_unsuspend_on_payment_recovered
  after update of status on public.subscriptions
  for each row
  when (new.status = 'active' and old.status is distinct from new.status)
  execute function public.auto_unsuspend_on_payment_recovered();
```

- [ ] **Step 2: Ler o arquivo de volta e confirmar 100% do conteúdo acima**, sem erro de sintaxe (colunas/tabelas usadas: `subscriptions.org_id/status/stripe_subscription_id/grace_period_end`, `organizations.id/suspended_at/suspended_reason/suspended_by`, `profiles.org_id`, `platform_admins.user_id` — todas já confirmadas existentes nas migrations 001, 025, 054 e no código de `admin-actions/index.ts`).

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/253_auto_suspend_overdue_orgs.sql
git commit -m "feat(billing): suspender e reativar org automaticamente por inadimplencia"
```

---

### Task 2: Deploy da migration + verificação manual contra um dado de teste

**Files:** nenhum arquivo novo — só execução via SSH, seguindo `Acessos/Servidor VPS.md`.

- [ ] **Step 1: Copiar e aplicar a migration no servidor**

Usar o padrão já validado nesta sessão (paramiko, já que não há `sshpass`/chave SSH configurada no ambiente Windows local):

```python
import paramiko
client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect("<IP-DO-VPS: ver Acessos/Servidor VPS.md>", username="root", password="<ver Acessos/Servidor VPS.md>", timeout=20)
sftp = client.open_sftp()
sftp.put(
    r"c:\Users\santo\Documents\Github\diz-para\supabase\migrations\253_auto_suspend_overdue_orgs.sql",
    "/root/253_auto_suspend_overdue_orgs.sql",
)
sftp.close()
stdin, stdout, stderr = client.exec_command(
    "docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres < /root/253_auto_suspend_overdue_orgs.sql"
)
print(stdout.read().decode())
print(stderr.read().decode())
client.close()
```

Expected: sem `ERROR` no stdout/stderr. Deve aparecer `CREATE FUNCTION`, `GRANT`, `DO`, `CREATE TRIGGER` no output do psql.

- [ ] **Step 2: Verificar que o cron foi registrado**

```sql
select jobname, schedule from cron.job where jobname = 'auto-suspend-overdue-orgs';
```
Expected: 1 linha, `schedule = '0 * * * *'`.

- [ ] **Step 3: Teste manual do fluxo completo com uma org descartável**

Criar (ou reaproveitar) uma org de teste que NÃO seja de cliente real. Rodar direto no `docker exec ... psql`:

```sql
-- 1. Simula inadimplência há 20 dias (grace de 3 dias expirou há 17, > 14 dias exigidos)
update public.subscriptions
set status = 'past_due',
    stripe_subscription_id = coalesce(stripe_subscription_id, 'sub_test_manual'),
    grace_period_end = now() - interval '20 days'
where org_id = '<uuid da org de teste>';

-- 2. Dispara a função manualmente (sem esperar o cron)
select * from public.auto_suspend_overdue_orgs();
-- Expected: uma linha com org_id = '<uuid da org de teste>' e sent = true

-- 3. Confirma que a org ficou suspensa com suspended_by NULL
select suspended_at, suspended_reason, suspended_by
from public.organizations where id = '<uuid da org de teste>';
-- Expected: suspended_at preenchido, suspended_reason com o texto automático,
-- suspended_by = NULL

-- 4. Simula pagamento recuperado
update public.subscriptions
set status = 'active'
where org_id = '<uuid da org de teste>';

-- 5. Confirma reativação automática pelo trigger
select suspended_at, suspended_reason, suspended_by
from public.organizations where id = '<uuid da org de teste>';
-- Expected: todos NULL de novo
```

- [ ] **Step 4: Teste do guard-rail de suspensão manual (não deve reativar)**

```sql
-- Suspende manualmente (simulando o admin-actions: suspended_by preenchido)
update public.organizations
set suspended_at = now(), suspended_reason = 'Abuso', suspended_by = (select id from auth.users limit 1)
where id = '<uuid da org de teste>';

-- Pagamento "recupera" de novo
update public.subscriptions set status = 'past_due' where org_id = '<uuid da org de teste>';
update public.subscriptions set status = 'active' where org_id = '<uuid da org de teste>';

select suspended_at, suspended_reason, suspended_by
from public.organizations where id = '<uuid da org de teste>';
-- Expected: AINDA suspensa (suspended_reason = 'Abuso', suspended_by preenchido)
-- — o trigger NÃO deve limpar isso.
```

- [ ] **Step 5: Limpar o estado de teste**

```sql
update public.organizations
set suspended_at = null, suspended_reason = null, suspended_by = null
where id = '<uuid da org de teste>';
update public.subscriptions
set status = 'active', grace_period_end = null
where org_id = '<uuid da org de teste>';
```

---

### Task 3: Template de e-mail de reativação

**Files:**
- Modify: `supabase/functions/_shared/transactional-templates.ts:267` (imediatamente depois do fim de `accountSuspendedTemplate`, antes do comentário `// ─── 4. COMPRA DE PACOTE EXTRA DE LEADS`)

- [ ] **Step 1: Adicionar a função do template**

Inserir este bloco logo depois da linha 267 (`}` de fechamento de `accountSuspendedTemplate`):

```typescript
// ─── 3c. CONTA REATIVADA (pagamento recuperado automaticamente) ───
export function accountReactivatedTemplate(opts: {
  userName: string
}): { subject: string; html: string } {
  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>! Seu pagamento foi confirmado e sua conta no DizPara foi <strong>reativada automaticamente</strong>.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0;color:#166534;font-size:15px;font-weight:600">Acesso liberado — pode usar normalmente</p>
      </td></tr>
    </table>
    <p style="color:#71717a;line-height:1.6;margin:0;font-size:13px">
      Todos os seus dados e configurações foram preservados durante o período de suspensão.
    </p>
  `

  return {
    subject: `Sua conta foi reativada — DizPara`,
    html: wrap({
      preheader: `Pagamento confirmado — acesso à sua conta liberado novamente.`,
      heading: `Conta reativada`,
      bodyHtml: body,
      ctaLabel: 'Acessar o DizPara',
      ctaUrl: `${APP_URL}/dashboard`,
      accent: 'lime',
    }),
  }
}
```

- [ ] **Step 2: Commit**

```bash
git add supabase/functions/_shared/transactional-templates.ts
git commit -m "feat(billing): adicionar template de e-mail de reativacao automatica"
```

---

### Task 4: Wire do novo tipo de e-mail em send-transactional-email

**Files:**
- Modify: `supabase/functions/send-transactional-email/index.ts:13-25` (import), `:45` (union `EmailType`), `:101` (array de validação), `:225-230` (switch)

- [ ] **Step 1: Adicionar ao import (linha 24, dentro do bloco de import de `../_shared/transactional-templates.ts`)**

Trocar:
```typescript
  accountSuspendedTemplate,
} from '../_shared/transactional-templates.ts'
```
Por:
```typescript
  accountSuspendedTemplate,
  accountReactivatedTemplate,
} from '../_shared/transactional-templates.ts'
```

- [ ] **Step 2: Adicionar ao union `EmailType` (linha 45)**

Trocar:
```typescript
type EmailType = 'purchase' | 'renewal' | 'cancellation' | 'grace_warning' | 'topup_purchase' | 'ai_topup_purchase' | 'ai_quota_exhausted' | 'cleanup_warning' | 'plan_change' | 'account_deletion' | 'account_suspended'
```
Por:
```typescript
type EmailType = 'purchase' | 'renewal' | 'cancellation' | 'grace_warning' | 'topup_purchase' | 'ai_topup_purchase' | 'ai_quota_exhausted' | 'cleanup_warning' | 'plan_change' | 'account_deletion' | 'account_suspended' | 'account_reactivated'
```

- [ ] **Step 3: Adicionar ao array de validação (linha 101)**

Trocar:
```typescript
  if (!['purchase', 'renewal', 'cancellation', 'grace_warning', 'topup_purchase', 'ai_topup_purchase', 'ai_quota_exhausted', 'cleanup_warning', 'plan_change', 'account_deletion', 'account_suspended'].includes(type)) {
```
Por:
```typescript
  if (!['purchase', 'renewal', 'cancellation', 'grace_warning', 'topup_purchase', 'ai_topup_purchase', 'ai_quota_exhausted', 'cleanup_warning', 'plan_change', 'account_deletion', 'account_suspended', 'account_reactivated'].includes(type)) {
```

- [ ] **Step 4: Adicionar o case no switch (depois da linha 230, `break` do case `account_suspended`)**

Trocar:
```typescript
    case 'account_suspended':
      rendered = accountSuspendedTemplate({
        userName,
        reason: body.reason ?? 'Suspensa por administrador',
      })
      break
  }
```
Por:
```typescript
    case 'account_suspended':
      rendered = accountSuspendedTemplate({
        userName,
        reason: body.reason ?? 'Suspensa por administrador',
      })
      break
    case 'account_reactivated':
      rendered = accountReactivatedTemplate({ userName })
      break
  }
```

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/send-transactional-email/index.ts
git commit -m "feat(billing): adicionar tipo account_reactivated ao send-transactional-email"
```

---

### Task 5: Deploy dos 2 arquivos de Edge Function + verificação manual

**Files:** nenhum arquivo novo — deploy via SSH, mesmo padrão já usado nesta sessão pro fix do e-mail de suspensão.

- [ ] **Step 1: Copiar os 2 arquivos via SFTP (paramiko) pro caminho real das functions**

```python
import paramiko
client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect("<IP-DO-VPS: ver Acessos/Servidor VPS.md>", username="root", password="<ver Acessos/Servidor VPS.md>", timeout=20)
sftp = client.open_sftp()
BASE = "/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions"
sftp.put(
    r"c:\Users\santo\Documents\Github\diz-para\supabase\functions\_shared\transactional-templates.ts",
    f"{BASE}/_shared/transactional-templates.ts",
)
sftp.put(
    r"c:\Users\santo\Documents\Github\diz-para\supabase\functions\send-transactional-email\index.ts",
    f"{BASE}/send-transactional-email/index.ts",
)
sftp.close()
client.close()
```

- [ ] **Step 2: Reiniciar o container de functions**

```python
stdin, stdout, stderr = client.exec_command(
    "cd /etc/easypanel/projects/dizpara/supabase/code/supabase/code && "
    "docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.override.yml "
    "-f docker-compose.dizpara-secrets.yml restart functions"
)
print(stdout.read().decode()); print(stderr.read().decode())
```
Expected: `Container dizpara_supabase-functions-1 Started` no stderr (é onde o Docker Compose escreve o progresso).

- [ ] **Step 3: Verificar saúde do container**

```python
stdin, stdout, stderr = client.exec_command(
    'docker inspect dizpara_supabase-functions-1 --format "{{.State.Status}}"'
)
print(stdout.read().decode().strip())
```
Expected: `running`

- [ ] **Step 4: Verificar o conteúdo deployado pelo nome real do símbolo**

```python
stdin, stdout, stderr = client.exec_command(
    f'grep -c "accountReactivatedTemplate" {BASE}/_shared/transactional-templates.ts'
)
print(stdout.read().decode().strip())  # Expected: >= 1
stdin, stdout, stderr = client.exec_command(
    f'grep -c "account_reactivated" {BASE}/send-transactional-email/index.ts'
)
print(stdout.read().decode().strip())  # Expected: >= 1
```

- [ ] **Step 5: Teste real de envio (dispara manualmente contra a org de teste da Task 2)**

Reexecutar o Step 3 da Task 2 (simular inadimplência + `auto_suspend_overdue_orgs()` + status volta pra `active`) e confirmar no e-mail da org de teste que chegaram os 2 e-mails (`account_suspended` e depois `account_reactivated`) — ou checar os logs do container:

```python
stdin, stdout, stderr = client.exec_command(
    "docker logs dizpara_supabase-functions-1 --tail 30 | grep -i 'send-transactional-email'"
)
print(stdout.read().decode())
```
Expected: linhas como `[send-transactional-email] type=account_suspended org=... messageId=...` e `type=account_reactivated org=... messageId=...`, sem `SMTP error`.

---

### Task 6: Polling defensivo no OrgContext (fix da latência do Realtime)

**Files:**
- Modify: `src/contexts/OrgContext.tsx:269` (imediatamente depois do `}, [org?.id])` que fecha o `useEffect` de Realtime, antes da linha `const plan: Plan = org?.plan ?? 'basico'`)

- [ ] **Step 1: Adicionar o novo `useEffect`**

Inserir logo depois da linha 269 (fechamento do `useEffect` de Realtime existente):

```typescript
  // Rede de segurança pro Realtime de suspensão: o Realtime self-hosted não
  // tem replay/retry — um evento postgres_changes ocasionalmente perdido
  // deixa o usuário com acesso liberado numa org já suspensa até recarregar
  // a página. Poll leve (só as 2 colunas de suspensão, não o contexto
  // inteiro) fecha essa lacuna em no máximo ~45s sem depender do Realtime.
  useEffect(() => {
    if (!org?.id) return
    const orgId = org.id
    const interval = setInterval(async () => {
      const { data } = await supabase
        .from('organizations')
        .select('suspended_at, suspended_reason')
        .eq('id', orgId)
        .maybeSingle()
      if (data) {
        setOrg(prev => prev ? { ...prev, ...data } : prev)
      }
    }, 45_000)
    return () => clearInterval(interval)
  }, [org?.id])
```

- [ ] **Step 2: Commit**

```bash
git add src/contexts/OrgContext.tsx
git commit -m "fix(billing): polling defensivo pra suspensao convergir mesmo se o realtime perder o evento"
```

---

### Task 7: Deploy do frontend + verificação manual end-to-end

**Files:** nenhum arquivo novo — redeploy via API do Easypanel (mesmo mecanismo já usado nesta sessão pro fix do e-mail hardcoded).

- [ ] **Step 1: Disparar o redeploy do `dizpara-front`**

```bash
curl -s -X POST "https://d1bqam.easypanel.host/api/trpc/services.app.deployService" \
  -H "Authorization: Bearer <ver Acessos/Easypanel.md>" \
  -H "Content-Type: application/json" \
  -d '{"json":{"projectName":"dizpara","serviceName":"dizpara-front"}}' \
  -w "\nHTTP_STATUS:%{http_code}\n"
```
Expected: `HTTP_STATUS:200`. (Comando bloqueia até o build Docker terminar — pode levar minutos; rodar em background se necessário.)

- [ ] **Step 2: Confirmar o commit implantado avançou**

```bash
curl -s -G "https://d1bqam.easypanel.host/api/trpc/projects.inspectProject" \
  -H "Authorization: Bearer <ver Acessos/Easypanel.md>" \
  --data-urlencode 'input={"json":{"projectName":"dizpara"}}' \
  | python -c "import sys,json; d=json.load(sys.stdin); svc=[s for s in d['json']['services'] if s['name']=='dizpara-front'][0]; print(svc.get('commit'))"
```
Expected: `sha` igual ao commit atual de `git rev-parse HEAD` (deve incluir os commits das Tasks 1, 3, 4, 6).

- [ ] **Step 3: QA manual end-to-end (não automatizável — precisa de 2 sessões de browser reais)**

1. Logar como membro (não-admin) de uma org de teste em uma aba.
2. Em outra aba/sessão, logar como platform admin e suspender essa org manualmente via `/admin/orgs/<id>` (motivo qualquer, ex.: "Teste QA").
3. Na aba do membro, **sem recarregar a página e sem clicar em nada**, observar se a tela de "Conta suspensa" aparece sozinha em até ~45s (antes exigia reload/interação).
4. Reativar a org pelo painel admin.
5. Na aba do membro, confirmar que o acesso volta sozinho (comportamento que já funcionava antes).
6. Deixar a org de teste sem nenhum resquício de suspensão ao final (reativada, `suspended_at` NULL).

---

## Self-Review

**Cobertura da spec:**
- Janela de 14 dias após grace expirado → Task 1 (`grace_period_end <= now() - interval '14 days'`). ✅
- Marcador `suspended_by IS NULL` distinguindo automático de manual → Task 1 (ambas as funções) + testado explicitamente na Task 2 Step 4. ✅
- Sem entrada no `admin_audit_log` → nenhuma task escreve nessa tabela (decisão documentada na spec, não uma omissão). ✅
- Sem alteração no `stripe-webhook/index.ts` → confirmado, nenhuma task toca esse arquivo. ✅
- E-mail de reativação reaproveitando visual do `account_suspended` → Task 3. ✅
- Anti-lateral-movement (não suspender org com platform admin) → Task 1, replicado da lógica de `admin-actions/index.ts`. ✅
- Fix de latência do Realtime via polling defensivo de 45s → Task 6. ✅
- Deploy seguindo o runbook manual do projeto → Tasks 2, 5, 7. ✅

**Scan de placeholders:** nenhum "TBD"/"implementar depois" — todo código é completo e literal, exceto os 2 pontos explicitamente marcados como "preencher com dado real" (`<uuid da org de teste>`, `<ver Acessos/...>`), que são segredos/dados que não pertencem num arquivo versionado.

**Consistência de tipos/nomes:** `suspended_by`/`suspended_at`/`suspended_reason` usados de forma idêntica em todas as tasks; `account_reactivated` como string literal idêntica em Task 3 (payload disparado pela migration), Task 4 (union type + validação + switch) — confirmado sem divergência de grafia.
