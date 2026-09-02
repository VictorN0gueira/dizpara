# Templates + Envio de Campanha pelo Superadmin (Frente 3 de 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dar ao superadmin uma tela pra criar templates de e-mail (promoção/novidade/atualização/outro) e disparar campanhas manuais pra audiência combinada e deduplicada de `landing_leads` (Frente 1) + `profiles.email_marketing_opt_in` (Frente 2), com descadastro de 1 clique nos dois formatos e limpeza automática de `landing_leads` antigos.

**Architecture:** 2 migrations (tabelas+função de audiência+envio registrado; função+cron de retenção), 1 Edge Function nova (`send-platform-campaign`, auth via `_shared/admin-auth.ts`, envio síncrono em loop — sem fila/retry persistente, escopo deliberadamente pequeno), 1 página admin nova (`AdminCampaigns.tsx`, CRUD direto via Supabase client gated por RLS `is_platform_admin()`) + wiring de rota/menu nos mesmos 4 pontos já usados pelas 5 páginas admin existentes.

**Tech Stack:** Supabase Postgres (migrations, pg_cron), Deno Edge Function + nodemailer (mesma credencial SMTP Hostinger de `capture-landing-lead`), React + TanStack Query + Tailwind (frontend).

---

### Task 1: Migration 442 — tabelas de template/envio + função de audiência

**Files:**
- Create: `supabase/migrations/442_platform_campaign_templates.sql`

- [ ] **Step 1: Escrever a migration**

```sql
-- Frente 3 de 3 (templates + envio de campanha pelo superadmin) — consome as
-- duas preferências já construídas nas Frentes 1/2 (landing_leads.subscribed_
-- newsletter/unsubscribed e profiles.email_marketing_opt_in). Ver spec em
-- docs/superpowers/specs/2026-08-05-platform-campaign-templates-design.md.

-- ── platform_campaign_templates ─────────────────────────────────────────
CREATE TABLE public.platform_campaign_templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category    text NOT NULL CHECK (category IN ('promocao', 'novidade', 'atualizacao', 'outro')),
  subject     text NOT NULL,
  html_body   text NOT NULL,
  created_by  uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.platform_campaign_templates ENABLE ROW LEVEL SECURITY;

-- CRUD direto do cliente (mesmo padrão de profiles/platform_admins lidos
-- direto pelo AdminUsers.tsx) — a única defesa real é a RLS abaixo.
CREATE POLICY "platform_admins_manage_campaign_templates" ON public.platform_campaign_templates
  FOR ALL USING (is_platform_admin()) WITH CHECK (is_platform_admin());

REVOKE ALL ON public.platform_campaign_templates FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.platform_campaign_templates TO authenticated;

CREATE OR REPLACE FUNCTION public.update_platform_campaign_templates_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER platform_campaign_templates_updated_at
  BEFORE UPDATE ON public.platform_campaign_templates
  FOR EACH ROW EXECUTE FUNCTION public.update_platform_campaign_templates_updated_at();

-- ── platform_campaign_sends (histórico de disparos) ─────────────────────
CREATE TABLE public.platform_campaign_sends (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id      uuid NOT NULL REFERENCES public.platform_campaign_templates(id) ON DELETE CASCADE,
  sent_by          uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  sent_at          timestamptz NOT NULL DEFAULT now(),
  recipient_count  integer NOT NULL,
  success_count    integer NOT NULL,
  failure_count    integer NOT NULL
);
CREATE INDEX platform_campaign_sends_sent_at_idx ON public.platform_campaign_sends (sent_at DESC);

ALTER TABLE public.platform_campaign_sends ENABLE ROW LEVEL SECURITY;

CREATE POLICY "platform_admins_read_campaign_sends" ON public.platform_campaign_sends
  FOR SELECT USING (is_platform_admin());

-- Só a Edge Function (service_role) insere — o histórico é somente-leitura
-- pro cliente, mesmo padrão de platform_error_log (migration 431).
REVOKE ALL ON public.platform_campaign_sends FROM anon, authenticated;
GRANT SELECT ON public.platform_campaign_sends TO authenticated;
GRANT INSERT ON public.platform_campaign_sends TO service_role;

-- ── platform_campaign_audience() ────────────────────────────────────────
-- Só chamada pela Edge Function send-platform-campaign via service_role —
-- não gated por is_platform_admin() porque auth.uid() é NULL numa conexão
-- service_role (a checagem real já aconteceu em requireAdmin() na function).
-- Mesmo raciocínio de check_wa_reconcile_cron_health()/cleanup_unconfirmed_
-- users() (migrations 438/148): GRANT restrito a service_role já é a defesa.
--
-- Dedup por e-mail: se a mesma pessoa está em landing_leads E em profiles
-- (comprou depois de deixar o e-mail na Landing), conta uma vez só,
-- preferindo a origem 'profile' — é o link de descadastro que continua
-- válido (a linha de landing_leads dela é limpa pela Task 2, cleanup de
-- convertidos).
CREATE OR REPLACE FUNCTION public.platform_campaign_audience()
RETURNS TABLE (email text, origin text, ref_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH profile_emails AS (
    SELECT u.email AS email, p.id AS profile_id
    FROM public.profiles p
    JOIN auth.users u ON u.id = p.id
    WHERE p.email_marketing_opt_in = true AND u.email IS NOT NULL
  ),
  combined AS (
    SELECT lower(pe.email) AS email_lower, pe.email AS email_out, 'profile'::text AS origin_out, pe.profile_id AS ref_id_out
    FROM profile_emails pe
    UNION ALL
    SELECT lower(ll.email), ll.email, 'landing_lead'::text, ll.id
    FROM public.landing_leads ll
    WHERE ll.subscribed_newsletter = true AND ll.unsubscribed = false
  )
  SELECT DISTINCT ON (c.email_lower) c.email_out, c.origin_out, c.ref_id_out
  FROM combined c
  ORDER BY c.email_lower, (c.origin_out = 'profile') DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.platform_campaign_audience() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.platform_campaign_audience() TO service_role;
```

- [ ] **Step 2: Dry-run em produção via SSH (BEGIN/ROLLBACK)**

Enviar o arquivo por SFTP pra `/root/442_platform_campaign_templates.sql` no servidor (<IP-DO-VPS: ver Acessos/Servidor VPS.md>), depois:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c 'BEGIN;' -f /dev/stdin -c 'ROLLBACK;' < /root/442_platform_campaign_templates.sql
```

Expected: sequência de `CREATE TABLE`/`ALTER TABLE`/`CREATE POLICY`/`REVOKE`/`GRANT`/`CREATE FUNCTION`/`CREATE TRIGGER` seguida de `ROLLBACK` — sem erro.

- [ ] **Step 3: Aplicar de verdade**

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f /dev/stdin < /root/442_platform_campaign_templates.sql
```

Depois confirmar:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -c "\d public.platform_campaign_templates" -c "\d public.platform_campaign_sends"
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -c "SELECT proname FROM pg_proc WHERE proname = 'platform_campaign_audience';"
```

Expected: as duas tabelas existem com as colunas definidas, e a função aparece na segunda query.

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/442_platform_campaign_templates.sql
git commit -m "feat(db): tabelas de template/envio + platform_campaign_audience()"
```

---

### Task 2: Migration 443 — retenção de `landing_leads` + cron

**Files:**
- Create: `supabase/migrations/443_landing_leads_retention_cron.sql`

- [ ] **Step 1: Escrever a migration**

```sql
-- Frente 3 de 3 — achado do usuário durante o brainstorming: landing_leads
-- (Frente 1) cresce indefinidamente sem limpeza. Dois gatilhos, não só idade:
-- 1) Convertido: e-mail já existe em auth.users → redundante (a preferência
--    já vive em profiles.email_marketing_opt_in) → apagado na hora.
-- 2) Nunca convertido: expira em 12 meses (decisão do usuário no brainstorm).
CREATE OR REPLACE FUNCTION public.cleanup_old_landing_leads()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_converted INTEGER := 0;
  v_expired   INTEGER := 0;
BEGIN
  DELETE FROM public.landing_leads ll
  WHERE EXISTS (
    SELECT 1 FROM auth.users u WHERE u.email = ll.email
  );
  GET DIAGNOSTICS v_converted = ROW_COUNT;

  DELETE FROM public.landing_leads
  WHERE captured_at < now() - interval '12 months';
  GET DIAGNOSTICS v_expired = ROW_COUNT;

  RETURN jsonb_build_object(
    'converted_removed', v_converted,
    'expired_removed', v_expired,
    'ran_at', now()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_old_landing_leads() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_old_landing_leads() TO service_role;

-- 1x/dia, madrugada — mesmo espírito de baixo-tráfego dos outros crons de
-- limpeza deste projeto (cleanup-unconfirmed-users roda de hora em hora
-- porque lida com contas recém-criadas; aqui o gatilho de 12 meses não
-- precisa de frequência alta).
DO $cron_setup$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dizpara-cleanup-landing-leads') THEN
    PERFORM cron.unschedule('dizpara-cleanup-landing-leads');
  END IF;
  PERFORM cron.schedule(
    'dizpara-cleanup-landing-leads',
    '30 4 * * *',
    'SELECT public.cleanup_old_landing_leads();'
  );
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_cron não disponível (%) — cleanup deve ser chamado manualmente', SQLERRM;
END $cron_setup$;
```

- [ ] **Step 2: Dry-run em produção via SSH (BEGIN/ROLLBACK)**

Enviar por SFTP pra `/root/443_landing_leads_retention_cron.sql`, depois:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c 'BEGIN;' -f /dev/stdin -c 'ROLLBACK;' < /root/443_landing_leads_retention_cron.sql
```

Expected: sem erro.

- [ ] **Step 3: Aplicar de verdade e confirmar o cron registrado**

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f /dev/stdin < /root/443_landing_leads_retention_cron.sql
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -c "SELECT jobname, schedule FROM cron.job WHERE jobname = 'dizpara-cleanup-landing-leads';"
```

Expected: uma linha com `schedule = '30 4 * * *'`.

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/443_landing_leads_retention_cron.sql
git commit -m "feat(db): retencao automatica de landing_leads (convertidos + 12 meses)"
```

---

### Task 3: Registrar tipos em `database.ts`

**Files:**
- Modify: `src/types/database.ts`

**Contexto:** `DbPlatformErrorLog` (linha ~830) e seu registro em `Database.public.Tables.platform_error_log` (linha ~1032, dentro do bloco `type TableDef<R, I, U>` que começa na linha ~844) são a referência EXATA de como registrar uma tabela nova. Este task adiciona duas interfaces + dois registros no mesmo bloco.

- [ ] **Step 1: Adicionar as duas interfaces**

Logo depois do fechamento de `DbPlatformErrorLog` (linha ~840, antes do comentário `// ── TableDef helper`), adicionar:

```typescript
export interface DbPlatformCampaignTemplate {
  id: string
  category: 'promocao' | 'novidade' | 'atualizacao' | 'outro'
  subject: string
  html_body: string
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface DbPlatformCampaignSend {
  id: string
  template_id: string
  sent_by: string | null
  sent_at: string
  recipient_count: number
  success_count: number
  failure_count: number
}
```

- [ ] **Step 2: Registrar as duas tabelas em `Database.public.Tables`**

Localizar o bloco (por volta da linha 1032):

```typescript
      platform_error_log: TableDef<
        DbPlatformErrorLog,
        Omit<DbPlatformErrorLog, 'id' | 'created_at'>,
        Partial<Omit<DbPlatformErrorLog, 'id' | 'created_at'>>
      >
    }
```

Substituir por:

```typescript
      platform_error_log: TableDef<
        DbPlatformErrorLog,
        Omit<DbPlatformErrorLog, 'id' | 'created_at'>,
        Partial<Omit<DbPlatformErrorLog, 'id' | 'created_at'>>
      >
      platform_campaign_templates: TableDef<
        DbPlatformCampaignTemplate,
        Omit<DbPlatformCampaignTemplate, 'id' | 'created_at' | 'updated_at'>,
        Partial<Omit<DbPlatformCampaignTemplate, 'id' | 'created_at' | 'updated_at'>>
      >
      platform_campaign_sends: TableDef<
        DbPlatformCampaignSend,
        Omit<DbPlatformCampaignSend, 'id' | 'sent_at'>,
        Partial<Omit<DbPlatformCampaignSend, 'id' | 'sent_at'>>
      >
    }
```

- [ ] **Step 3: Build local**

Run: `pnpm build`
Expected: sem erros de TypeScript.

- [ ] **Step 4: Commit**

```bash
git add src/types/database.ts
git commit -m "feat(types): registra platform_campaign_templates/sends"
```

---

### Task 4: Edge Function `send-platform-campaign`

**Files:**
- Create: `supabase/functions/send-platform-campaign/index.ts`

**Contexto que o implementador precisa:**
- `_shared/admin-auth.ts` já existe e exporta `requireAdmin(req)` (valida JWT + `is_platform_admin()`, devolve `{ adminId, adminEmail, ipAddress, adminClient }` com `adminClient` = cliente service_role), `AdminAuthError`, `jsonResponse(body, status, req)`, `corsHeaders(req)`, `isValidUuid`.
- `_shared/log-error.ts` exporta `logError(supabase, { functionName, error, context? })` — grava em `platform_error_log`, nunca lança.
- `capture-landing-lead/index.ts` (Frente 1) já implementa `GET ?unsubscribe=<email>` pra origem `landing_lead` — REUTILIZAR esse endpoint como está, não duplicar. Esta function nova só precisa cobrir a origem `profile`, que não existia antes.
- Credenciais SMTP: mesmas variáveis de ambiente de `capture-landing-lead` (`LANDING_SMTP_HOST`/`SMTP_HOST`, `LANDING_SMTP_PORT`/`SMTP_PORT`, `LANDING_SMTP_USER`/`SMTP_USER`, `LANDING_SMTP_PASSWORD`/`SMTP_PASSWORD`, `LANDING_FROM_EMAIL`) — já configuradas no servidor, não precisa criar nada novo no Vault/env.
- `platform_campaign_audience()` (Task 1) retorna `{ email, origin, ref_id }[]` — `origin` é `'profile'` ou `'landing_lead'`, `ref_id` é o `profiles.id` ou `landing_leads.id` conforme a origem.

- [ ] **Step 1: Escrever a Edge Function completa**

```typescript
// Edge Function: send-platform-campaign
// Frente 3 de 3 (templates + envio de campanha pelo superadmin) — ver spec em
// docs/superpowers/specs/2026-08-05-platform-campaign-templates-design.md.
//
// POST { template_id }            → só superadmin (requireAdmin). Monta a
//                                    audiência (platform_campaign_audience(),
//                                    via service_role), envia por SMTP
//                                    Hostinger (mesma credencial de
//                                    subscribe-blog/capture-landing-lead),
//                                    registra o resultado em
//                                    platform_campaign_sends.
// GET  ?count=true                → só superadmin. Só a contagem, sem enviar.
// GET  ?unsubscribe_profile_id=<uuid> → público (sem auth), 1-clique, seta
//                                    profiles.email_marketing_opt_in=false.
//                                    (origem landing_lead reusa o endpoint já
//                                    existente em capture-landing-lead.)
//
// Fora de escopo (ver spec): agendamento, fila/retry persistente entre
// invocações — reenviar após uma falha parcial reenvia pra quem já recebeu.
// Aceitável dado o volume atual pequeno e a natureza manual/pontual do
// disparo (mesma linha da spec: "sem fila/cron de processamento em segundo
// plano" até o volume justificar).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import nodemailer from 'npm:nodemailer'
import { requireAdmin, AdminAuthError, jsonResponse, corsHeaders, isValidUuid } from '../_shared/admin-auth.ts'
import { logError } from '../_shared/log-error.ts'

const SMTP_HOST  = Deno.env.get('LANDING_SMTP_HOST')     ?? Deno.env.get('SMTP_HOST')     ?? 'smtp.hostinger.com'
const SMTP_PORT  = parseInt(Deno.env.get('LANDING_SMTP_PORT') ?? Deno.env.get('SMTP_PORT') ?? '465', 10)
const SMTP_USER  = Deno.env.get('LANDING_SMTP_USER')     ?? Deno.env.get('SMTP_USER')     ?? ''
const SMTP_PASS  = Deno.env.get('LANDING_SMTP_PASSWORD') ?? Deno.env.get('SMTP_PASSWORD') ?? ''
const FROM_EMAIL = Deno.env.get('LANDING_FROM_EMAIL')    ?? 'noreply@vnone.com.br'
const FROM_NAME  = 'DizPara'
const PUBLIC_API_URL = Deno.env.get('PUBLIC_API_URL') ?? 'https://api.dizpara.com'

// Falhas reais consecutivas que abortam o envio — mesmo threshold/filosofia
// de send-email.ts (credencial revogada, bloqueio do provedor SMTP).
const CIRCUIT_BREAKER_THRESHOLD = 5

interface AudienceRow { email: string; origin: 'profile' | 'landing_lead'; ref_id: string }

function unsubscribeConfirmationHtml(): string {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Descadastro confirmado — DizPara</title>
<style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f1f5f9}.card{background:#fff;border-radius:16px;box-shadow:0 2px 16px rgba(0,0,0,.08);padding:48px 40px;max-width:420px;text-align:center}h1{font-size:1.25rem;color:#0f172a;margin:0 0 12px}p{font-size:.875rem;color:#64748b;line-height:1.6;margin:0}</style>
</head>
<body><div class="card">
<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#16a34a" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="margin:0 auto 20px"><polyline points="20 6 9 17 4 12"/></svg>
<h1>Descadastro confirmado</h1>
<p>Você não receberá mais e-mails de novidades/promoções do DizPara neste endereço.</p>
</div></body></html>`
}

// LGPD Art. 7º I: todo e-mail de campanha inclui link de descadastro.
function appendUnsubscribeFooter(html: string, unsubscribeUrl: string): string {
  const footer = `
<div style="margin-top:40px;padding-top:20px;border-top:1px solid #e2e8f0;text-align:center;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <p style="font-size:13px;color:#64748b;margin:0 0 14px 0;line-height:1.6;">
    Não quer mais receber nossos e-mails?
  </p>
  <a href="${unsubscribeUrl}"
     style="display:inline-block;background-color:#f1f5f9;color:#475569;text-decoration:none;padding:10px 28px;border-radius:8px;font-size:13px;font-weight:500;border:1px solid #cbd5e1;line-height:1.4;">
    Descadastrar-me desta lista
  </a>
</div>`
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${footer}</body>`)
  return html + footer
}

async function sendSmtp(to: string, subject: string, html: string, unsubscribeUrl: string): Promise<void> {
  const transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_PORT === 465,
    requireTLS: SMTP_PORT !== 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
    connectionTimeout: 15000,
    greetingTimeout: 10000,
  })
  await transporter.sendMail({
    from: `"${FROM_NAME}" <${FROM_EMAIL}>`,
    to,
    subject,
    html,
    headers: {
      'List-Unsubscribe': `<${unsubscribeUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  })
}

Deno.serve(async (req) => {
  const url = new URL(req.url)

  // ── Descadastro de 1 clique (origem profile) — público, sem auth ─────────
  const unsubProfileId = url.searchParams.get('unsubscribe_profile_id')
  if (req.method === 'GET' && unsubProfileId) {
    if (!isValidUuid(unsubProfileId)) {
      return new Response(JSON.stringify({ error: 'id inválido' }), {
        status: 400, headers: { 'Content-Type': 'application/json' },
      })
    }
    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const { error } = await supabase.from('profiles').update({ email_marketing_opt_in: false }).eq('id', unsubProfileId)
    if (error) {
      await logError(supabase, { functionName: 'send-platform-campaign', error, context: { stage: 'unsubscribe_profile' } })
      return new Response(JSON.stringify({ error: 'Erro ao processar descadastro' }), {
        status: 500, headers: { 'Content-Type': 'application/json' },
      })
    }
    return new Response(unsubscribeConfirmationHtml(), {
      status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' },
    })
  }

  const CORS = corsHeaders(req)
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: { ...CORS, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' } })
  }

  let ctx
  try {
    ctx = await requireAdmin(req)
  } catch (e) {
    if (e instanceof AdminAuthError) return jsonResponse({ error: e.message }, e.status, req)
    return jsonResponse({ error: 'Erro de autenticação' }, 500, req)
  }

  // ── GET ?count=true — só a contagem da audiência, sem enviar ─────────────
  if (req.method === 'GET') {
    const { data: audience, error: audErr } = await ctx.adminClient.rpc('platform_campaign_audience')
    if (audErr) return jsonResponse({ error: 'Erro ao calcular audiência: ' + audErr.message }, 500, req)
    return jsonResponse({ count: ((audience ?? []) as AudienceRow[]).length }, 200, req)
  }

  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405, req)

  let templateId: string | undefined
  try {
    const body = await req.json()
    templateId = body?.template_id
  } catch {
    return jsonResponse({ error: 'JSON inválido' }, 400, req)
  }
  if (!isValidUuid(templateId)) return jsonResponse({ error: 'template_id inválido' }, 400, req)

  const { data: template, error: templErr } = await ctx.adminClient
    .from('platform_campaign_templates')
    .select('id, subject, html_body')
    .eq('id', templateId)
    .single()
  if (templErr || !template) return jsonResponse({ error: 'Template não encontrado' }, 404, req)

  const { data: audienceRaw, error: audErr } = await ctx.adminClient.rpc('platform_campaign_audience')
  if (audErr) return jsonResponse({ error: 'Erro ao calcular audiência: ' + audErr.message }, 500, req)
  const audience = (audienceRaw ?? []) as AudienceRow[]

  let success = 0
  let failure = 0
  let consecFailures = 0

  for (const recipient of audience) {
    const unsubscribeUrl = recipient.origin === 'profile'
      ? `${PUBLIC_API_URL}/functions/v1/send-platform-campaign?unsubscribe_profile_id=${recipient.ref_id}`
      : `${PUBLIC_API_URL}/functions/v1/capture-landing-lead?unsubscribe=${encodeURIComponent(recipient.email)}`
    const html = appendUnsubscribeFooter(template.html_body, unsubscribeUrl)
    try {
      await sendSmtp(recipient.email, template.subject, html, unsubscribeUrl)
      success++
      consecFailures = 0
    } catch (err) {
      failure++
      consecFailures++
      await logError(ctx.adminClient, {
        functionName: 'send-platform-campaign',
        error: err,
        context: { template_id: templateId, recipient_email: recipient.email },
      })
      if (consecFailures >= CIRCUIT_BREAKER_THRESHOLD) {
        console.error(`[send-platform-campaign] circuit breaker: ${consecFailures} falhas seguidas — abortando envio`)
        break
      }
    }
    await new Promise(r => setTimeout(r, 200))
  }

  const { error: sendLogErr } = await ctx.adminClient.from('platform_campaign_sends').insert({
    template_id: templateId,
    sent_by: ctx.adminId,
    recipient_count: audience.length,
    success_count: success,
    failure_count: failure,
  })
  if (sendLogErr) console.error('[send-platform-campaign] falha ao registrar platform_campaign_sends:', sendLogErr.message)

  return jsonResponse({
    ok: true, recipient_count: audience.length, success_count: success, failure_count: failure,
  }, 200, req)
})
```

- [ ] **Step 2: Deploy da Edge Function em produção**

Não existe backup a fazer (arquivo novo). SFTP do arquivo completo pra `/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions/send-platform-campaign/index.ts` no servidor (<IP-DO-VPS: ver Acessos/Servidor VPS.md>), depois:

```bash
docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.dizpara-secrets.yml restart functions
docker inspect dizpara_supabase-functions-1 --format "{{.State.Status}}"
```

Expected: `running`.

- [ ] **Step 3: Commit**

```bash
git add supabase/functions/send-platform-campaign/index.ts
git commit -m "feat(email): edge function send-platform-campaign (envio de campanha do superadmin)"
```

---

### Task 5: Helpers de frontend em `src/lib/admin.ts`

**Files:**
- Modify: `src/lib/admin.ts`

**Contexto:** `fetchMrr()` (linha ~47) é a referência EXATA pra chamar uma Edge Function dedicada (não `admin-actions`) direto com o token de sessão. Este task adiciona duas funções seguindo o mesmo padrão.

- [ ] **Step 1: Adicionar as duas funções**

No final do arquivo, depois de `formatBRL`, adicionar:

```typescript
export interface PlatformCampaignSendResult {
  ok: boolean
  recipient_count: number
  success_count: number
  failure_count: number
}

export async function getPlatformCampaignAudienceCount(): Promise<number> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Sessão inválida')

  const res = await fetch(`${SUPABASE_URL}/functions/v1/send-platform-campaign?count=true`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${session.access_token}` },
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error ?? 'Erro ao contar audiência')
  }
  const data = await res.json()
  return data.count as number
}

export async function sendPlatformCampaign(templateId: string): Promise<PlatformCampaignSendResult> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Sessão inválida')

  const res = await fetch(`${SUPABASE_URL}/functions/v1/send-platform-campaign`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({ template_id: templateId }),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error ?? 'Erro ao enviar campanha')
  }
  return res.json()
}
```

- [ ] **Step 2: Build local**

Run: `pnpm build`
Expected: sem erros de TypeScript.

- [ ] **Step 3: Commit**

```bash
git add src/lib/admin.ts
git commit -m "feat(admin): helpers de frontend pra send-platform-campaign"
```

---

### Task 6: Página `AdminCampaigns.tsx`

**Files:**
- Create: `src/pages/admin/AdminCampaigns.tsx`

**Contexto que o implementador precisa:**
- `AdminUsers.tsx` (`src/pages/admin/AdminUsers.tsx`) é a referência visual/estrutural EXATA: header com ícone colorido + título + contagem, card `bg-card border rounded-2xl overflow-hidden` com lista `divide-y`, modais via `Dialog`/`DialogContent`/`DialogHeader`/`DialogTitle`/`DialogFooter` (`@/components/ui/dialog`), confirmação destrutiva via `useAlertDialog()` (`@/components/ui/alert-dialog`), `CustomSelect` (`@/components/ui/custom-select`) pra campos de opção fixa, ícones de `@phosphor-icons/react`.
- Templates são lidos/escritos DIRETO via `supabase.from('platform_campaign_templates')` (RLS já garante `is_platform_admin()` — não precisa passar por `admin-actions`/`adminCall`).
- Contagem de audiência e envio passam pelos helpers da Task 5 (`getPlatformCampaignAudienceCount`, `sendPlatformCampaign`), que chamam a Edge Function `send-platform-campaign` direto (mesmo padrão de `fetchMrr`).
- Histórico de envios: `supabase.from('platform_campaign_sends').select('*').order('sent_at', { ascending: false })`.

- [ ] **Step 1: Escrever a página completa**

```tsx
import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  Megaphone, Plus, PencilSimple, Trash, Check, CircleNotch, Users, PaperPlaneTilt,
} from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import { getPlatformCampaignAudienceCount, sendPlatformCampaign } from '@/lib/admin'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { CustomSelect } from '@/components/ui/custom-select'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { useAlertDialog } from '@/components/ui/alert-dialog'
import type { DbPlatformCampaignTemplate, DbPlatformCampaignSend } from '@/types/database'

const CATEGORY_LABELS: Record<DbPlatformCampaignTemplate['category'], string> = {
  promocao: 'Promoção',
  novidade: 'Novidade',
  atualizacao: 'Atualização',
  outro: 'Outro',
}

export default function AdminCampaigns() {
  const qc = useQueryClient()
  const { confirm, dialog } = useAlertDialog()
  const [showCreate, setShowCreate] = useState(false)
  const [editingTemplate, setEditingTemplate] = useState<DbPlatformCampaignTemplate | null>(null)

  const { data: templates = [], isLoading: loadingTemplates } = useQuery<DbPlatformCampaignTemplate[]>({
    queryKey: ['admin-campaign-templates'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('platform_campaign_templates')
        .select('*')
        .order('created_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as DbPlatformCampaignTemplate[]
    },
  })

  const { data: sends = [] } = useQuery<DbPlatformCampaignSend[]>({
    queryKey: ['admin-campaign-sends'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('platform_campaign_sends')
        .select('*')
        .order('sent_at', { ascending: false })
        .limit(20)
      if (error) throw error
      return (data ?? []) as DbPlatformCampaignSend[]
    },
  })

  const templateById = new Map(templates.map(t => [t.id, t]))

  function invalidateAll() {
    qc.invalidateQueries({ queryKey: ['admin-campaign-templates'] })
    qc.invalidateQueries({ queryKey: ['admin-campaign-sends'] })
  }

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('platform_campaign_templates').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Template excluído'); invalidateAll() },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <div className="max-w-4xl space-y-5">
      {dialog}

      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-purple-500/10 border border-purple-500/30 flex items-center justify-center">
            <Megaphone size={20} weight="fill" className="text-purple-500" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">Campanhas</h1>
            <p className="text-sm text-muted-foreground">{templates.length} template{templates.length !== 1 ? 's' : ''}</p>
          </div>
        </div>
        <Button onClick={() => setShowCreate(true)}>
          <Plus size={14} /> Novo template
        </Button>
      </div>

      <div className="bg-card border rounded-2xl overflow-hidden">
        {loadingTemplates ? (
          <div className="py-10 flex justify-center">
            <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
          </div>
        ) : templates.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted-foreground">Nenhum template ainda</div>
        ) : (
          <div className="divide-y">
            {templates.map(t => (
              <TemplateRow
                key={t.id}
                template={t}
                onEdit={() => setEditingTemplate(t)}
                onDelete={() => confirm({
                  title: 'Excluir template?',
                  description: `"${t.subject}" será excluído permanentemente. Envios já feitos com ele continuam no histórico.`,
                  confirmLabel: 'Excluir',
                  variant: 'destructive',
                  onConfirm: () => deleteMutation.mutate(t.id),
                })}
                onSent={invalidateAll}
              />
            ))}
          </div>
        )}
      </div>

      {sends.length > 0 && (
        <div className="bg-card border rounded-2xl overflow-hidden">
          <div className="px-5 py-3 border-b">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Histórico de envios</p>
          </div>
          <div className="divide-y">
            {sends.map(s => {
              const t = templateById.get(s.template_id)
              return (
                <div key={s.id} className="px-5 py-3 flex items-center justify-between gap-3 text-sm">
                  <div className="min-w-0">
                    <p className="font-semibold truncate">{t?.subject ?? '(template excluído)'}</p>
                    <p className="text-[11px] text-muted-foreground">
                      {new Date(s.sent_at).toLocaleString('pt-BR')}
                    </p>
                  </div>
                  <div className="text-xs text-muted-foreground flex-shrink-0">
                    {s.success_count}/{s.recipient_count} enviados
                    {s.failure_count > 0 && <span className="text-amber-600"> · {s.failure_count} falha{s.failure_count !== 1 ? 's' : ''}</span>}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      <TemplateModal
        open={showCreate}
        template={null}
        onClose={() => setShowCreate(false)}
        onSaved={() => { invalidateAll(); setShowCreate(false) }}
      />
      <TemplateModal
        open={!!editingTemplate}
        template={editingTemplate}
        onClose={() => setEditingTemplate(null)}
        onSaved={() => { invalidateAll(); setEditingTemplate(null) }}
      />
    </div>
  )
}

function TemplateRow({
  template, onEdit, onDelete, onSent,
}: {
  template: DbPlatformCampaignTemplate
  onEdit: () => void
  onDelete: () => void
  onSent: () => void
}) {
  const { confirm, dialog } = useAlertDialog()
  const [counting, setCounting] = useState(false)
  const [audienceCount, setAudienceCount] = useState<number | null>(null)
  const [sending, setSending] = useState(false)

  async function checkCount(): Promise<number> {
    setCounting(true)
    try {
      const count = await getPlatformCampaignAudienceCount()
      setAudienceCount(count)
      return count
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao contar audiência')
      throw e
    } finally {
      setCounting(false)
    }
  }

  async function handleSendClick() {
    let count: number
    try {
      count = await checkCount()
    } catch {
      return
    }
    confirm({
      title: 'Enviar campanha agora?',
      description: `"${template.subject}" será enviado para ${count} destinatário${count !== 1 ? 's' : ''} agora mesmo. Esta ação não pode ser desfeita.`,
      confirmLabel: 'Enviar agora',
      onConfirm: async () => {
        setSending(true)
        try {
          const result = await sendPlatformCampaign(template.id)
          toast.success(`Enviado: ${result.success_count}/${result.recipient_count}${result.failure_count > 0 ? ` (${result.failure_count} falha${result.failure_count !== 1 ? 's' : ''})` : ''}`)
          onSent()
        } catch (e) {
          toast.error(e instanceof Error ? e.message : 'Erro ao enviar')
        } finally {
          setSending(false)
        }
      },
    })
  }

  return (
    <div className="px-5 py-3 flex items-center gap-3 text-sm">
      {dialog}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <p className="font-semibold truncate">{template.subject}</p>
          <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
            {CATEGORY_LABELS[template.category]}
          </span>
        </div>
        <p className="text-[11px] text-muted-foreground">
          Criado em {new Date(template.created_at).toLocaleDateString('pt-BR')}
          {audienceCount !== null && ` · ${audienceCount} destinatário${audienceCount !== 1 ? 's' : ''} agora`}
        </p>
      </div>
      <div className="flex items-center gap-1 flex-shrink-0">
        <Button size="sm" variant="ghost" onClick={checkCount} disabled={counting} title="Ver quantos vão receber">
          {counting ? <CircleNotch size={12} className="animate-spin" /> : <Users size={12} />}
        </Button>
        <Button size="sm" variant="ghost" onClick={onEdit} title="Editar template">
          <PencilSimple size={12} />
        </Button>
        <Button size="sm" variant="outline" onClick={onDelete} title="Excluir template">
          <Trash size={12} />
        </Button>
        <Button size="sm" onClick={handleSendClick} disabled={sending}>
          {sending ? <CircleNotch size={12} className="animate-spin" /> : <PaperPlaneTilt size={12} />}
          Enviar agora
        </Button>
      </div>
    </div>
  )
}

function TemplateModal({
  open, template, onClose, onSaved,
}: {
  open: boolean
  template: DbPlatformCampaignTemplate | null
  onClose: () => void
  onSaved: () => void
}) {
  const isEdit = !!template
  const [category, setCategory] = useState<DbPlatformCampaignTemplate['category']>('novidade')
  const [subject, setSubject] = useState('')
  const [htmlBody, setHtmlBody] = useState('')
  const [submitting, setSubmitting] = useState(false)

  // Sincroniza o form sempre que um template diferente é aberto pra edição —
  // mesmo padrão de UserEditModal (AdminUsers.tsx, useEffect keyed no id do
  // registro). Um `if` condicional no corpo do componente (sem efeito) tem um
  // bug real aqui: ao trocar direto de um template preenchido pra outro, os
  // campos de state já não estão mais vazios, então a condição nunca dispara
  // de novo e o form fica com os dados do template anterior.
  useEffect(() => {
    if (template) {
      setCategory(template.category)
      setSubject(template.subject)
      setHtmlBody(template.html_body)
    }
  }, [template?.id])

  function reset() {
    setCategory('novidade'); setSubject(''); setHtmlBody('')
  }

  async function submit() {
    if (!subject.trim() || !htmlBody.trim()) {
      toast.error('Assunto e corpo do e-mail são obrigatórios')
      return
    }
    setSubmitting(true)
    try {
      if (isEdit && template) {
        const { error } = await supabase
          .from('platform_campaign_templates')
          .update({ category, subject: subject.trim(), html_body: htmlBody })
          .eq('id', template.id)
        if (error) throw error
        toast.success('Template atualizado')
      } else {
        const { data: { user } } = await supabase.auth.getUser()
        const { error } = await supabase
          .from('platform_campaign_templates')
          .insert({ category, subject: subject.trim(), html_body: htmlBody, created_by: user?.id ?? null })
        if (error) throw error
        toast.success('Template criado')
        reset()
      }
      onSaved()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao salvar')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) { reset(); onClose() } }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{isEdit ? 'Editar template' : 'Novo template'}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-semibold">Categoria</label>
            <CustomSelect
              value={category}
              onValueChange={v => setCategory(v as DbPlatformCampaignTemplate['category'])}
              options={[
                { value: 'promocao', label: 'Promoção' },
                { value: 'novidade', label: 'Novidade' },
                { value: 'atualizacao', label: 'Atualização' },
                { value: 'outro', label: 'Outro' },
              ]}
              className="h-9"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold">Assunto do e-mail</label>
            <Input value={subject} onChange={e => setSubject(e.target.value)} placeholder="Ex: Novidades no DizPara 🎉" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold">Corpo do e-mail (HTML)</label>
            <textarea
              value={htmlBody}
              onChange={e => setHtmlBody(e.target.value)}
              rows={10}
              placeholder="<h1>Título</h1><p>Conteúdo...</p>"
              className="w-full rounded-lg border bg-background px-3 py-2 text-xs font-mono resize-y"
            />
            <p className="text-[11px] text-muted-foreground">
              O rodapé de descadastro é adicionado automaticamente no envio — não precisa incluir aqui.
            </p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => { reset(); onClose() }} disabled={submitting}>Cancelar</Button>
          <Button onClick={submit} disabled={submitting}>
            {submitting ? <CircleNotch size={14} className="animate-spin" /> : <Check size={14} />} Salvar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
```

- [ ] **Step 2: Build local**

Run: `pnpm build`
Expected: sem erros de TypeScript.

- [ ] **Step 3: Commit**

```bash
git add src/pages/admin/AdminCampaigns.tsx
git commit -m "feat(admin): pagina AdminCampaigns (templates + envio de campanha)"
```

---

### Task 7: Wiring de rota e menu (4 arquivos)

**Files:**
- Modify: `src/App.tsx`
- Modify: `src/components/layout/Sidebar.tsx`
- Modify: `src/components/layout/MobileDrawer.tsx`
- Modify: `src/lib/prefetchRoutes.ts`

**Contexto:** os 5 pontos de wiring das páginas admin existentes (`/admin/dashboard`, `/admin/orgs`, `/admin/users`, `/admin/audit`, `/admin/sistema`) seguem um padrão idêntico nesses 4 arquivos — este task adiciona a 6ª entrada (`/admin/campanhas`) em cada um, no mesmo formato.

- [ ] **Step 1: `src/App.tsx` — lazy import + rota**

Localizar (por volta da linha 167-172):

```typescript
const AdminDashboardPage = lazy(() => import('@/pages/admin/AdminDashboard'))
const AdminOrgsPage      = lazy(() => import('@/pages/admin/AdminOrgs'))
```

Adicionar logo abaixo do bloco de lazy imports admin (depois de `AdminSystemPage`, linha ~172):

```typescript
const AdminCampaignsPage = lazy(() => import('@/pages/admin/AdminCampaigns'))
```

Localizar a rota de `/admin/sistema` (linha ~302):

```tsx
          <Route path="/admin/sistema" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminSystemPage /></RequireAdmin></Suspense>} />
```

Adicionar logo abaixo:

```tsx
          <Route path="/admin/campanhas" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminCampaignsPage /></RequireAdmin></Suspense>} />
```

- [ ] **Step 2: `src/components/layout/Sidebar.tsx` — entrada no menu**

Localizar (linhas 98-108):

```typescript
const adminGroup: NavGroup = {
  label: 'Admin',
  accent: 'purple',
  items: [
    { label: 'Visão Geral', href: '/admin/dashboard', icon: Crown },
    { label: 'Organizações', href: '/admin/orgs', icon: Buildings },
    { label: 'Usuários', href: '/admin/users', icon: UsersThree },
    { label: 'Auditoria', href: '/admin/audit', icon: ListChecks },
    { label: 'Sistema', href: '/admin/sistema', icon: Pulse },
  ],
}
```

Substituir por:

```typescript
const adminGroup: NavGroup = {
  label: 'Admin',
  accent: 'purple',
  items: [
    { label: 'Visão Geral', href: '/admin/dashboard', icon: Crown },
    { label: 'Organizações', href: '/admin/orgs', icon: Buildings },
    { label: 'Usuários', href: '/admin/users', icon: UsersThree },
    { label: 'Auditoria', href: '/admin/audit', icon: ListChecks },
    { label: 'Sistema', href: '/admin/sistema', icon: Pulse },
    { label: 'Campanhas', href: '/admin/campanhas', icon: Megaphone },
  ],
}
```

Adicionar `Megaphone` ao import de ícones já existente no topo do arquivo (mesma linha que já importa `Crown, Buildings, UsersThree, ListChecks, Pulse` de `@phosphor-icons/react`).

- [ ] **Step 3: `src/components/layout/MobileDrawer.tsx` — entrada no menu mobile**

Localizar (linhas 39-47):

```typescript
const adminItems: Array<{ label: string; href: string; icon: React.ElementType }> = [
  { label: 'Visão Geral', href: '/admin/dashboard', icon: Crown },
  { label: 'Organizações', href: '/admin/orgs', icon: Buildings },
  { label: 'Usuários', href: '/admin/users', icon: UsersThree },
  { label: 'Auditoria', href: '/admin/audit', icon: ListChecks },
  { label: 'Sistema', href: '/admin/sistema', icon: Pulse },
]
```

Substituir por:

```typescript
const adminItems: Array<{ label: string; href: string; icon: React.ElementType }> = [
  { label: 'Visão Geral', href: '/admin/dashboard', icon: Crown },
  { label: 'Organizações', href: '/admin/orgs', icon: Buildings },
  { label: 'Usuários', href: '/admin/users', icon: UsersThree },
  { label: 'Auditoria', href: '/admin/audit', icon: ListChecks },
  { label: 'Sistema', href: '/admin/sistema', icon: Pulse },
  { label: 'Campanhas', href: '/admin/campanhas', icon: Megaphone },
]
```

Adicionar `Megaphone` ao import de ícones já existente no topo do arquivo (mesmo import de `@phosphor-icons/react` usado por `Crown, Buildings, UsersThree, ListChecks, Pulse`).

- [ ] **Step 4: `src/lib/prefetchRoutes.ts` — chunk pré-carregável**

Localizar (linhas 31-34):

```typescript
  '/admin/dashboard': () => import('@/pages/admin/AdminDashboard'),
  '/admin/orgs': () => import('@/pages/admin/AdminOrgs'),
  '/admin/users': () => import('@/pages/admin/AdminUsers'),
  '/admin/audit': () => import('@/pages/admin/AdminAudit'),
}
```

Substituir por:

```typescript
  '/admin/dashboard': () => import('@/pages/admin/AdminDashboard'),
  '/admin/orgs': () => import('@/pages/admin/AdminOrgs'),
  '/admin/users': () => import('@/pages/admin/AdminUsers'),
  '/admin/audit': () => import('@/pages/admin/AdminAudit'),
  '/admin/campanhas': () => import('@/pages/admin/AdminCampaigns'),
}
```

(Nota: `/admin/sistema` também não estava neste mapa antes desta Frente — não adicionar, fora do escopo deste plano; manter o padrão como está.)

- [ ] **Step 5: Build local**

Run: `pnpm build`
Expected: sem erros de TypeScript.

- [ ] **Step 6: Commit**

```bash
git add src/App.tsx src/components/layout/Sidebar.tsx src/components/layout/MobileDrawer.tsx src/lib/prefetchRoutes.ts
git commit -m "feat(admin): wiring de rota/menu pra /admin/campanhas"
```

---

### Task 8: Deploy e verificação ao vivo

- [ ] **Step 1: Confirmar migrations 442/443 já aplicadas (Tasks 1-2) e Edge Function já deployada (Task 4)**

Já feito nos steps de deploy de cada task anterior. Confirmar `git status -sb` mostra zero commits ahead depois do `git push origin main`.

- [ ] **Step 2: Deploy do frontend**

Disparar deploy Easypanel → aguardar container novo (`docker ps --filter name=dizpara-front`) ficar `healthy` → comparar hash do bundle (`curl https://dizpara.com/ | grep index-`) com o hash do `pnpm build` local mais recente.

- [ ] **Step 3: Verificação visual — criar template e ver na lista**

Logar na plataforma como superadmin (conta de teste em `Acessos/DizPara.md`), abrir `/admin/campanhas`, clicar "Novo template", preencher categoria "Novidade", assunto de teste, HTML simples (`<h1>Teste Frente 3</h1><p>Verificação ao vivo.</p>`), salvar. Confirmar que aparece na lista com o badge de categoria certo.

- [ ] **Step 4: Verificar contagem de audiência**

Clicar no ícone de "Ver quantos vão receber" no template criado. Confirmar que o número exibido bate com a soma manual esperada:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -c "SELECT * FROM public.platform_campaign_audience();"
```

- [ ] **Step 5: Envio real de teste**

Antes do teste, garantir que a própria conta de teste (`santoosvictor447@gmail.com`) está com `email_marketing_opt_in = true` (deve estar, é o default). Clicar "Enviar agora", confirmar no diálogo mostrando o número real, confirmar. Verificar:
- Toast de resultado (`Enviado: N/N`)
- E-mail chegou na caixa de entrada da conta de teste
- `platform_campaign_sends` tem uma linha nova:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -c "SELECT * FROM public.platform_campaign_sends ORDER BY sent_at DESC LIMIT 1;"
```

- [ ] **Step 6: Testar descadastro de origem `profile`**

Clicar no link de descadastro no e-mail recebido no Step 5. Confirmar que abre a página de confirmação e que o banco reflete:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -c "SELECT id, email_marketing_opt_in FROM public.profiles WHERE id = '<id da conta de teste>';"
```

Expected: `email_marketing_opt_in = false`. Depois, reverter manualmente pra `true` (pra não deixar a conta de teste fora das campanhas reais por engano):

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -c "UPDATE public.profiles SET email_marketing_opt_in = true WHERE id = '<id da conta de teste>';"
```

- [ ] **Step 7: Testar descadastro de origem `landing_lead`**

Usar um e-mail de teste em `landing_leads` (reaproveitar um já usado na verificação da Frente 1, ou criar um novo via `capture-landing-lead`), incluí-lo na campanha (deve aparecer automaticamente na audiência já que `subscribed_newsletter=true` é o default), disparar novo envio de teste, clicar no link de descadastro recebido (aponta pra `capture-landing-lead?unsubscribe=`, já testado na Frente 1 — só confirmando que a origem `landing_lead` continua funcionando dentro do fluxo novo). Confirmar `landing_leads.unsubscribed = true` pro e-mail usado.

- [ ] **Step 8: Testar a limpeza de retenção manualmente**

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -c "SELECT public.cleanup_old_landing_leads();"
```

Preparar os dois cenários antes de rodar (via SQL direto, pontual, só para o teste):
- Um e-mail em `landing_leads` que também existe em `auth.users` (ex.: usar o e-mail da própria conta de teste, se ele não estiver lá ainda, inserir um registro manual de teste com esse e-mail) → deve sumir de `landing_leads` (gatilho "convertido").
- Um e-mail só em `landing_leads`, com `captured_at` forçado para mais de 12 meses atrás → deve sumir (gatilho "expirado").
- Um e-mail recente, só em `landing_leads` → deve continuar existindo.

Confirmar os 3 resultados com:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -c "SELECT email, captured_at FROM public.landing_leads WHERE email IN ('<email-convertido>', '<email-expirado>', '<email-recente>');"
```

Expected: só a linha do e-mail recente aparece.

- [ ] **Step 9: Limpeza dos dados de teste**

Apagar o template de teste criado no Step 3 (via UI, "Excluir template") e qualquer linha de `landing_leads`/`platform_campaign_sends` inserida manualmente só para os testes dos Steps 6-8, preservando o envio real feito no Step 5 como registro legítimo se o usuário preferir manter.
