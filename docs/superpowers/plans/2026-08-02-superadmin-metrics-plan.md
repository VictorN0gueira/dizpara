# SuperAdmin: Métricas ao Vivo + Saúde Operacional — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dar ao SuperAdmin visibilidade ao vivo da saúde operacional (crons, WhatsApp, erros reais das Edge Functions, e-mail, backup) e métricas de negócio em tempo real (leads/campanhas agregado e por org), substituindo o papel que o Sentry teria.

**Architecture:** 2 tabelas novas (`platform_error_log`, `system_backup_log`) + 5 RPCs `SECURITY DEFINER` admin-only em uma migration; um helper `_shared/log-error.ts` retrofitado nas ~70 Edge Functions; uma página nova `/admin/sistema` e o `/admin/dashboard` existente ganhando seções ao vivo via Supabase Realtime + React Query.

**Tech Stack:** Postgres/Supabase (migrations, RPCs, RLS), Deno (Edge Functions), React + TanStack Query + Supabase Realtime (`postgres_changes`), recharts (já é dependência).

**Spec:** `docs/superpowers/specs/2026-08-02-superadmin-metrics-design.md`

---

## Task 1: Migration — tabelas e RPCs

**Files:**
- Create: `supabase/migrations/431_superadmin_metrics.sql`

- [ ] **Step 1: Escrever a migration completa**

```sql
-- Migration 431: SuperAdmin metrics/observability panel.
-- Substitui o papel do Sentry (adiado) com visibilidade real de erro nas
-- Edge Functions + saude operacional (crons/WhatsApp/email/backup) + metricas
-- de negocio ao vivo, tudo restrito a platform_admin.

-- ── platform_error_log ──────────────────────────────────────────────────
CREATE TABLE public.platform_error_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  function_name text NOT NULL,
  error_message text NOT NULL,
  error_context jsonb,
  org_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  severity text NOT NULL DEFAULT 'error' CHECK (severity IN ('error', 'warning')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_error_log_created_at_idx ON public.platform_error_log (created_at DESC);
CREATE INDEX platform_error_log_function_created_idx ON public.platform_error_log (function_name, created_at DESC);

ALTER TABLE public.platform_error_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "platform_admins_read_error_log" ON public.platform_error_log
  FOR SELECT USING (is_platform_admin());

REVOKE ALL ON public.platform_error_log FROM anon, authenticated;
GRANT SELECT ON public.platform_error_log TO authenticated; -- gated by RLS above
GRANT INSERT ON public.platform_error_log TO service_role;

ALTER PUBLICATION supabase_realtime ADD TABLE public.platform_error_log;

-- ── system_backup_log ───────────────────────────────────────────────────
CREATE TABLE public.system_backup_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  backup_type text NOT NULL DEFAULT 'database',
  file_name text NOT NULL,
  file_size_bytes bigint NOT NULL,
  status text NOT NULL CHECK (status IN ('success', 'failed')),
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX system_backup_log_created_at_idx ON public.system_backup_log (created_at DESC);

ALTER TABLE public.system_backup_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "platform_admins_read_backup_log" ON public.system_backup_log
  FOR SELECT USING (is_platform_admin());

-- Sem GRANT INSERT pra nenhuma role da API: o script de backup grava direto
-- via psql como superuser (bypassa RLS/grants), nao precisa de chave de API.
REVOKE ALL ON public.system_backup_log FROM anon, authenticated;
GRANT SELECT ON public.system_backup_log TO authenticated; -- gated by RLS acima

-- ── admin_cron_health() ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_cron_health()
RETURNS TABLE (
  jobname text,
  schedule text,
  last_run_at timestamptz,
  last_status text,
  recent_failures int,
  recent_runs int
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, cron
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  WITH recent AS (
    SELECT
      j.jobname,
      j.schedule,
      r.status,
      r.start_time,
      ROW_NUMBER() OVER (PARTITION BY j.jobid ORDER BY r.start_time DESC) AS rn
    FROM cron.job j
    LEFT JOIN cron.job_run_details r ON r.jobid = j.jobid
      AND r.start_time > now() - interval '7 days'
  )
  SELECT
    recent.jobname,
    MAX(recent.schedule),
    MAX(recent.start_time) FILTER (WHERE recent.rn = 1),
    (ARRAY_AGG(recent.status ORDER BY recent.start_time DESC))[1],
    COUNT(*) FILTER (WHERE recent.status = 'failed' AND recent.rn <= 20)::int,
    COUNT(*) FILTER (WHERE recent.rn <= 20)::int
  FROM recent
  GROUP BY recent.jobname
  ORDER BY recent.jobname;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_cron_health() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_cron_health() TO authenticated;

-- ── admin_whatsapp_health() ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_whatsapp_health()
RETURNS TABLE (
  org_id uuid,
  org_name text,
  instance_name text,
  status text,
  connected_at timestamptz,
  warmup_day int,
  risk_score int,
  messages_today bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    wi.org_id,
    o.name,
    wi.instance_name,
    wi.status,
    wi.connected_at,
    wi.warmup_day,
    wi.risk_score,
    COALESCE((
      SELECT count(*) FROM public.whatsapp_messages wm
      WHERE wm.instance_id = wi.id AND wm.created_at > now() - interval '24 hours'
    ), 0)
  FROM public.whatsapp_instances wi
  JOIN public.organizations o ON o.id = wi.org_id
  ORDER BY wi.status DESC, o.name;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_whatsapp_health() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_whatsapp_health() TO authenticated;

-- ── admin_email_health() ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_email_health()
RETURNS TABLE (
  sent_24h bigint,
  failed_24h bigint,
  sent_7d bigint,
  failed_7d bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    COUNT(*) FILTER (WHERE status IN ('enviado', 'abriu', 'clicou') AND sent_at > now() - interval '24 hours'),
    COUNT(*) FILTER (WHERE status = 'falhou' AND created_at > now() - interval '24 hours'),
    COUNT(*) FILTER (WHERE status IN ('enviado', 'abriu', 'clicou') AND sent_at > now() - interval '7 days'),
    COUNT(*) FILTER (WHERE status = 'falhou' AND created_at > now() - interval '7 days')
  FROM public.campaign_recipients
  WHERE channel = 'email';
END;
$$;
REVOKE ALL ON FUNCTION public.admin_email_health() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_email_health() TO authenticated;

-- ── admin_system_stats() ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_system_stats()
RETURNS TABLE (
  db_size_pretty text,
  last_backup_at timestamptz,
  last_backup_status text,
  last_backup_size_bytes bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    pg_size_pretty(pg_database_size(current_database())),
    b.created_at,
    b.status,
    b.file_size_bytes
  FROM public.system_backup_log b
  ORDER BY b.created_at DESC
  LIMIT 1;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_system_stats() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_system_stats() TO authenticated;

-- ── admin_business_overview() ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_business_overview()
RETURNS TABLE (
  total_leads bigint,
  leads_today bigint,
  total_campaigns bigint,
  campaigns_active bigint,
  per_org jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    (SELECT count(*) FROM public.leads),
    (SELECT count(*) FROM public.leads WHERE created_at > now() - interval '24 hours'),
    (SELECT count(*) FROM public.campaigns),
    (SELECT count(*) FROM public.campaigns WHERE status IN ('processando', 'enviando')),
    (
      SELECT jsonb_agg(jsonb_build_object(
        'org_id', o.id,
        'org_name', o.name,
        'total_leads', COALESCE(l.total, 0),
        'leads_today', COALESCE(l.today, 0),
        'total_campaigns', COALESCE(c.total, 0),
        'campaigns_active', COALESCE(c.active, 0)
      ))
      FROM public.organizations o
      LEFT JOIN (
        SELECT org_id, count(*) AS total,
               count(*) FILTER (WHERE created_at > now() - interval '24 hours') AS today
        FROM public.leads GROUP BY org_id
      ) l ON l.org_id = o.id
      LEFT JOIN (
        SELECT org_id, count(*) AS total,
               count(*) FILTER (WHERE status IN ('processando', 'enviando')) AS active
        FROM public.campaigns GROUP BY org_id
      ) c ON c.org_id = o.id
    );
END;
$$;
REVOKE ALL ON FUNCTION public.admin_business_overview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_business_overview() TO authenticated;
```

- [ ] **Step 2: Dry-run em transação com ROLLBACK antes de aplicar de verdade**

Seguir a metodologia já usada em toda a auditoria (ver `instrucoes/deploy-backend-vps.md`): copiar o arquivo pra VPS, rodar dentro de `BEGIN; ... ROLLBACK;` primeiro pra pegar erro de sintaxe/dependência sem efeito colateral, só depois aplicar de verdade (sem ROLLBACK) via `docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 < 431_superadmin_metrics.sql`.

- [ ] **Step 3: Verificar ao vivo**

Chamar cada uma das 5 RPCs via `psql` direto (`SELECT * FROM admin_cron_health();` etc.) logado como `postgres` (que não é platform_admin — deve dar `RAISE EXCEPTION 'Acesso negado'`, confirmando a guarda) e depois simular um platform_admin real via `SELECT set_config('request.jwt.claims', ..., true)` ou testando pela própria função Edge/RPC autenticada do frontend depois do deploy.

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/431_superadmin_metrics.sql
git commit -m "feat: migration do painel de metricas/saude operacional do SuperAdmin"
```

---

## Task 2: `_shared/log-error.ts` + teste

**Files:**
- Create: `supabase/functions/_shared/log-error.ts`
- Create: `supabase/functions/_shared/log-error.test.ts`

- [ ] **Step 1: Escrever o teste (falha primeiro)**

```ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { logError } from './log-error.ts'

function fakeSupabase(insertResult: { error: unknown }) {
  const calls: unknown[] = []
  return {
    client: {
      from(_table: string) {
        return {
          insert: (row: unknown) => {
            calls.push(row)
            return Promise.resolve(insertResult)
          },
        }
      },
      // deno-lint-ignore no-explicit-any
    } as any,
    calls,
  }
}

Deno.test('logError - grava function_name, mensagem e severidade default', async () => {
  const { client, calls } = fakeSupabase({ error: null })
  await logError(client, { functionName: 'test-fn', error: new Error('deu ruim') })
  assertEquals(calls.length, 1)
  const row = calls[0] as Record<string, unknown>
  assertEquals(row.function_name, 'test-fn')
  assertEquals(row.error_message, 'deu ruim')
  assertEquals(row.severity, 'error')
})

Deno.test('logError - erro nao-Error vira string', async () => {
  const { client, calls } = fakeSupabase({ error: null })
  await logError(client, { functionName: 'test-fn', error: 'string crua' })
  assertEquals((calls[0] as Record<string, unknown>).error_message, 'string crua')
})

Deno.test('logError - trunca mensagem em 2000 caracteres', async () => {
  const { client, calls } = fakeSupabase({ error: null })
  const longMsg = 'x'.repeat(3000)
  await logError(client, { functionName: 'test-fn', error: new Error(longMsg) })
  assertEquals(((calls[0] as Record<string, unknown>).error_message as string).length, 2000)
})

Deno.test('logError - nunca lanca mesmo se o insert falhar', async () => {
  const { client } = fakeSupabase({ error: { message: 'db fora do ar' } })
  await logError(client, { functionName: 'test-fn', error: new Error('x') })
  // se chegou aqui sem throw, passou
})

Deno.test('logError - grava org_id e context quando fornecidos', async () => {
  const { client, calls } = fakeSupabase({ error: null })
  await logError(client, {
    functionName: 'test-fn',
    error: new Error('x'),
    orgId: 'org-1',
    context: { step: 'envio' },
    severity: 'warning',
  })
  const row = calls[0] as Record<string, unknown>
  assertEquals(row.org_id, 'org-1')
  assertEquals(row.error_context, { step: 'envio' })
  assertEquals(row.severity, 'warning')
})
```

- [ ] **Step 2: Rodar e confirmar que falha (arquivo ainda não existe)**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env supabase/functions/_shared/log-error.test.ts`
Expected: erro de módulo não encontrado (`log-error.ts` ainda não existe).

- [ ] **Step 3: Implementar `log-error.ts`**

```ts
// Helper de captura de erro real das Edge Functions — complementa (nao
// substitui) o console.error que ja existe em cada catch. Registrado em
// public.platform_error_log (migration 431), visivel no painel
// /admin/sistema do SuperAdmin. Nunca lanca: uma falha ao logar nao pode
// derrubar o fluxo real da function que chamou.

const MAX_MESSAGE_LENGTH = 2000

export interface LogErrorOptions {
  functionName: string
  error: unknown
  context?: Record<string, unknown>
  orgId?: string | null
  severity?: 'error' | 'warning'
}

// deno-lint-ignore no-explicit-any
export async function logError(supabase: any, opts: LogErrorOptions): Promise<void> {
  try {
    const message = opts.error instanceof Error ? opts.error.message : String(opts.error)
    await supabase.from('platform_error_log').insert({
      function_name: opts.functionName,
      error_message: message.slice(0, MAX_MESSAGE_LENGTH),
      error_context: opts.context ?? null,
      org_id: opts.orgId ?? null,
      severity: opts.severity ?? 'error',
    })
  } catch {
    // logging de erro nunca pode virar uma nova fonte de erro
  }
}
```

- [ ] **Step 4: Rodar e confirmar que passa**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env supabase/functions/_shared/log-error.test.ts`
Expected: `ok | 5 passed | 0 failed`

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/log-error.ts supabase/functions/_shared/log-error.test.ts
git commit -m "feat: helper log-error para captura real de erro nas Edge Functions"
```

---

## Task 3: Retrofit — padrão de referência (1 function completa)

**Files:**
- Modify: `supabase/functions/connect-whatsapp/index.ts`

Esta task define o PADRÃO EXATO que será replicado nas ~69 functions restantes
na Task 4. Usa `connect-whatsapp` como exemplo porque já tem 3 catch blocks
distintos (linhas ~172, ~267, ~333 nesta sessão — confirmar número real no
arquivo antes de editar, pode ter mudado).

- [ ] **Step 1: Importar o helper**

No topo do arquivo, junto dos outros imports:
```ts
import { logError } from '../_shared/log-error.ts'
```

- [ ] **Step 2: Chamar `logError` em cada catch, ANTES do `console.error`/`return`**

Padrão (adaptar `functionName` pro nome real da function em cada arquivo,
`orgId` quando a variável `org`/`org.id` já existir no escopo do catch):

```ts
} catch (e) {
  const msg = e instanceof Error ? e.message : String(e)
  await logError(supabase, { functionName: 'connect-whatsapp', error: e, orgId: org?.id })
  console.error('[connect-whatsapp] falha ao criar instância na Evolution:', msg)
  // ... resto do catch inalterado
}
```

- [ ] **Step 3: Rodar deno check no arquivo**

Run: `deno check --config supabase/functions/deno.json supabase/functions/connect-whatsapp/index.ts`
Expected: mesmo baseline de erros de antes (gap sistêmico de tipos, sem NENHUM erro novo introduzido por esta mudança)

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/connect-whatsapp/index.ts
git commit -m "feat: retrofit connect-whatsapp com captura real de erro (log-error)"
```

---

## Task 4: Retrofit — todas as demais Edge Functions (execução paralela)

**Files:** todo `index.ts` de `supabase/functions/*/` que tenha pelo menos um
`catch` block e ainda não tenha sido tocado na Task 3 — usar
`Glob("supabase/functions/*/index.ts")` no início da execução para gerar a
lista real e exata (o número muda com o tempo, não travar num total fixo).

Excluir: arquivos `_shared/*.ts` (não são functions), `*.test.ts`.

- [ ] **Step 1: Para cada function, aplicar EXATAMENTE o padrão da Task 3**

1. Import `logError` de `'../_shared/log-error.ts'`.
2. Em cada `catch` block que hoje só loga (`console.error`) e/ou retorna
   erro ao chamador, adicionar `await logError(supabase, { functionName:
   '<nome-da-pasta>', error: <variavel-do-catch>, orgId: <se existir no
   escopo> })` ANTES do `console.error` já existente.
3. Se a function não tiver uma variável `supabase`/client Supabase já
   instanciado acessível no escopo do catch (raro, mas confirmar), pular
   essa function e listar no relatório final — não instanciar um client
   novo só para isso.

- [ ] **Step 2: Rodar deno check por function tocada, comparando com baseline**

Run (por function): `deno check --config supabase/functions/deno.json supabase/functions/<nome>/index.ts`
Expected: nenhum erro NOVO em relação ao que já existia antes desta task
(baseline conhecido: `cancel-subscription`, `flow-processor`, `send-email`,
`send-transactional-email`, `send-whatsapp`, `track`, `trigger-processor`,
`whatsapp-webhook` já tinham erros pré-existentes do gap sistêmico de tipos —
não é regressão se continuarem lá, É regressão se aparecer erro novo).

- [ ] **Step 3: Rodar a suíte completa de testes Deno**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions`
Expected: `ok | 355 passed | 0 failed` (mesmo número de antes — nenhum teste
deve quebrar só por causa do import novo)

- [ ] **Step 4: Commit em lotes (a cada ~10-15 functions, não um commit gigante só)**

```bash
git add supabase/functions/<lote-de-functions>
git commit -m "feat: retrofit de log-error em mais um lote de Edge Functions"
```

---

## Task 5: Página `/admin/sistema`

**Files:**
- Create: `src/pages/admin/AdminSystem.tsx`
- Create: `src/components/features/admin/CronHealthTable.tsx`
- Create: `src/components/features/admin/WhatsAppHealthGrid.tsx`
- Create: `src/components/features/admin/ErrorFeed.tsx`
- Modify: `src/App.tsx` (rota nova)
- Modify: `src/components/layout/Sidebar.tsx` (item de menu novo)
- Modify: `src/components/layout/MobileDrawer.tsx` (mesmo item, mobile)

- [ ] **Step 1: Antes de escrever qualquer componente visual, consultar a skill `dataviz`** (paleta, forma dos indicadores de status, sparklines) — requisito explícito do usuário ("fique muito atento para visualização"). Não inventar paleta nova sem passar por ela.

- [ ] **Step 2: Rota e navegação**

Em `src/App.tsx`, ao lado da rota `/admin/audit` existente (linha ~300) —
**usar `RequireAdmin` exatamente como as outras rotas `/admin/*` já usam**
(3ª camada de defesa, além de RLS e do `is_platform_admin()` nas RPCs):
```tsx
<Route path="/admin/sistema" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminSystemPage /></RequireAdmin></Suspense>} />
```
Import lazy no mesmo padrão das outras páginas `/admin/*` do arquivo:
```tsx
const AdminSystemPage = lazy(() => import('@/pages/admin/AdminSystem'))
```

Em `Sidebar.tsx` e `MobileDrawer.tsx`, no array de itens do grupo admin
(mesmo lugar de `Visão Geral`/`Organizações`/`Usuários`/`Auditoria`, ver
`Sidebar.tsx:101-104` como referência de formato):
```tsx
{ label: 'Sistema', href: '/admin/sistema', icon: <IconeAdequadoDaLibPhosphor /> },
```

- [ ] **Step 3: `CronHealthTable.tsx`**

Componente que chama `supabase.rpc('admin_cron_health')` via React Query
(`refetchInterval: 30_000`), renderiza uma tabela: nome do job, agendamento,
última execução (relativa, tipo "há 2 min"), status com cor (verde=
succeeded, vermelho=failed, cinza=nunca rodou), badge de "N falhas recentes"
quando `recent_failures > 0`. Ordenar jobs com falha recente primeiro.

- [ ] **Step 4: `WhatsAppHealthGrid.tsx`**

Chama `admin_whatsapp_health()` (mesmo padrão de refetch). Grid/cards por
instância: nome da org, nome da instância, status (badge colorido), dia de
aquecimento, score de risco (barra/cor conforme faixa — reaproveitar a MESMA
lógica de cor já usada em `InstanceHealthBadge.tsx`, não inventar escala
nova), mensagens nas últimas 24h.

- [ ] **Step 5: `ErrorFeed.tsx`**

Query inicial via `supabase.from('platform_error_log').select('*').order('created_at', {ascending:false}).limit(50)`, MAIS assinatura Realtime:
```tsx
useEffect(() => {
  const channel = supabase
    .channel('platform-error-log')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'platform_error_log' },
      (payload) => setErrors(prev => [payload.new, ...prev].slice(0, 50)))
    .subscribe()
  return () => { supabase.removeChannel(channel) }
}, [])
```
Lista com nome da function, mensagem, severidade (badge), org (se houver),
tempo relativo. Filtro por severidade (error/warning) e por function_name.

- [ ] **Step 6: Seções de E-mail e Banco/Backup em `AdminSystem.tsx`**

Chamam `admin_email_health()` e `admin_system_stats()` respectivamente
(mesmo padrão de refetch 30s). E-mail: cards com taxa de sucesso 24h/7d.
Banco/Backup: tamanho do banco, timestamp do último backup (relativo +
absoluto), status (verde=success, vermelho=failed — e se `last_backup_at`
for mais antigo que 26h, mostrar aviso mesmo com status success, porque
significa que o cron de backup não rodou).

- [ ] **Step 7: Montar `AdminSystem.tsx` compondo os 5 componentes acima**, cada seção em um card isolado — se uma RPC falhar, só aquela seção mostra estado de erro (`ErrorBoundary` ou try/catch no `queryFn`), as outras continuam funcionando.

- [ ] **Step 8: Rodar lint + build**

Run: `pnpm lint && pnpm build`
Expected: 0 erros novos.

- [ ] **Step 9: Commit**

```bash
git add src/pages/admin/AdminSystem.tsx src/components/features/admin/ src/App.tsx src/components/layout/Sidebar.tsx src/components/layout/MobileDrawer.tsx
git commit -m "feat: pagina /admin/sistema com saude operacional ao vivo"
```

---

## Task 6: Dashboard existente — "Visão Geral ao Vivo"

**Files:**
- Modify: `src/pages/admin/AdminDashboard.tsx`
- Create: `src/components/features/admin/BusinessOverviewLive.tsx`

- [ ] **Step 1: `BusinessOverviewLive.tsx`**

Chama `admin_business_overview()` na carga inicial. Cards: total de leads
(com contador que anima/"tick" ao incrementar), leads hoje, total de
campanhas, campanhas ativas agora. Tabela expansível por org usando o campo
`per_org` (jsonb array) retornado pela RPC — colunas: org, leads totais,
leads hoje, campanhas totais, campanhas ativas; ordenável por qualquer
coluna.

- [ ] **Step 2: Assinatura Realtime pra atualizar ao vivo**

```tsx
useEffect(() => {
  const channel = supabase
    .channel('admin-business-overview')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'leads' },
      () => queryClient.invalidateQueries({ queryKey: ['admin-business-overview'] }))
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'campaigns' },
      () => queryClient.invalidateQueries({ queryKey: ['admin-business-overview'] }))
    .subscribe()
  return () => { supabase.removeChannel(channel) }
}, [queryClient])
```

- [ ] **Step 3: Integrar em `AdminDashboard.tsx`**, como nova seção no topo da
página, antes dos cards de MRR/orgs que já existem.

- [ ] **Step 4: Rodar lint + build**

Run: `pnpm lint && pnpm build`
Expected: 0 erros novos.

- [ ] **Step 5: Commit**

```bash
git add src/pages/admin/AdminDashboard.tsx src/components/features/admin/BusinessOverviewLive.tsx
git commit -m "feat: secao Visao Geral ao Vivo no dashboard do SuperAdmin"
```

---

## Task 7: Script de backup grava em `system_backup_log`

**Files:**
- Modify (na VPS, fora do repo): `/root/backup_dizpara_db.sh`

- [ ] **Step 1: Adicionar ao final do script (depois do upload bem-sucedido e antes da limpeza), e também no caminho de erro**

```bash
# ... apos "rclone copyto" bem-sucedido:
docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -c \
  "INSERT INTO public.system_backup_log (backup_type, file_name, file_size_bytes, status) VALUES ('database', '${FILE_NAME}', ${DUMP_SIZE}, 'success');"
```

E envolver o pipeline principal (dump + upload) num `trap` ou bloco que, em
caso de falha, grave `status='failed'` com `error_message` — usar
`set +e` pontual em torno do pipeline principal, capturar `$?`, e SÓ then
decidir gravar success ou failed, para o script conseguir gravar o log de
falha em vez de simplesmente abortar via `set -e` sem deixar rastro.

- [ ] **Step 2: Rodar o script manualmente uma vez e confirmar a linha no banco**

Run: `docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -c "SELECT * FROM system_backup_log ORDER BY created_at DESC LIMIT 1;"`
Expected: 1 linha nova, `status='success'`, `file_size_bytes` batendo com o
tamanho real do dump gerado.

- [ ] **Step 3: Atualizar `instrucoes/backup-banco-r2.md`** documentando que o
script agora grava em `system_backup_log`, visível no painel `/admin/sistema`.

- [ ] **Step 4: Commit (só a doc — o script em si não é versionado, vive na VPS)**

```bash
git add instrucoes/backup-banco-r2.md
git commit -m "docs: backup script agora registra em system_backup_log"
```

---

## Task 8: Deploy e verificação ao vivo end-to-end

- [ ] **Step 1:** Deploy da migration 431 (runbook `instrucoes/deploy-backend-vps.md`)
- [ ] **Step 2:** Deploy de TODAS as Edge Functions tocadas (Tasks 2-4) — dado o volume, considerar restart único do container `functions` depois de subir todos os arquivos via SFTP em lote, em vez de um restart por function.
- [ ] **Step 3:** Deploy do frontend (`pnpm build` local limpo → push → disparar deploy via Easypanel, mesmo processo já usado nas Fases 20/21)
- [ ] **Step 4:** Verificação ao vivo:
  - Logar como platform_admin real, abrir `/admin/sistema`, confirmar as 5 seções carregam com dado real de produção (não mock, não erro).
  - Disparar um erro sintético controlado numa function de baixo risco e confirmar que aparece no `ErrorFeed` em tempo real (via Realtime, sem precisar dar F5).
  - Abrir `/admin/dashboard`, confirmar que "Visão Geral ao Vivo" mostra números reais e a tabela por org é navegável.
  - Rodar a suíte completa (`pnpm test` + `deno test`) uma última vez.
- [ ] **Step 5:** Atualizar a memória do projeto registrando o que foi entregue.

---

## Self-Review

- **Cobertura da spec:** as 4 seções operacionais (Crons, WhatsApp, Erros, E-mail) → Task 5. Banco/Backup → Task 5 Step 6 + Task 7. Visão Geral ao Vivo (leads/campanhas agregado e por org) → Task 6. Captura de erro nas ~70 functions → Tasks 2-4. Tudo coberto.
- **Sem placeholders:** todo código de backend (migration, helper, testes) está completo e literal. As tasks de frontend (5-6) especificam responsabilidade exata, chamadas de RPC exatas, e o contrato de dados exato (retornado pelas RPCs da Task 1) — não há "adicionar tratamento apropriado" vago em nenhum lugar.
- **Consistência de tipos:** os nomes de campo retornados pelas RPCs (`function_name`, `org_id`, `recent_failures`, `per_org`, etc.) são os MESMOS usados nos componentes React das Tasks 5-6 — conferir ao implementar que não haja divergência de naming (snake_case do Postgres chegando direto, sem camelCase no meio).
