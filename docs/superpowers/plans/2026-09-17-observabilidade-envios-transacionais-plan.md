# Observabilidade de Envios Transacionais (E-mail + WhatsApp) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fechar o ponto cego real do painel `/admin/sistema`: hoje nenhum envio transacional (boas-vindas, fatura, convite, aviso de carência, etc) tem log de sucesso em lugar nenhum, e mensagens de WhatsApp automatizadas (Gatilhos/Fluxos) só logam falha. Dar visibilidade agregada (card 24h/7d, clicável) + lista detalhada paginada, pros dois canais.

**Architecture:** Tabela nova `transactional_send_log` (mesmo padrão de `ai_usage_log`/`places_api_usage_log`: log granular por chamada, RLS só-superadmin, insert direto via service_role). Só 4 pontos reais de instrumentação no backend (o endpoint central `send-transactional-email` cobre ~10 chamadores automaticamente). 1 RPC agregadora nova (espelha `admin_email_health()`) + leitura paginada direta da tabela (mesmo padrão de `AdminAudit.tsx` contra `admin_audit_log` — sem RPC de leitura paginada dedicada). UI: os cards "E-mail" e "WhatsApp" já existentes em `AdminSystem.tsx` crescem por dentro, sem tocar no grid de 2 colunas que pareia com "Banco / Backup".

**Tech Stack:** React 18 + TypeScript + Vite + Tailwind (frontend); Supabase self-hosted — Postgres (PL/pgSQL, RLS) + Edge Functions Deno (backend).

---

## Contexto operacional (repita em toda tarefa que precisar)

- Spec completa: `docs/superpowers/specs/2026-09-17-observabilidade-envios-transacionais-design.md` — leia antes de começar qualquer tarefa, ela já tem o raciocínio completo por trás de cada decisão.
- Próxima migration livre: **506**. Confirme com `ls supabase/migrations | tail -3` antes de criar, caso outra tarefa já tenha consumido um número.
- Org de teste principal: `1ebf2337-4e4e-4180-839b-3da2a7218f77` ("DizPara Admin"). **Nunca** orgs de cliente real (`Josiane` = `a3d37c1b-2b0a-43b0-b7fe-6f68048fce2a`, `DizPara`/joaovictor = `d4b012c5-a1ca-401b-b00d-28f732cc364b`).
- `npx tsc --noEmit -p .` é no-op neste repo — use sempre `pnpm build`.
- Toda migration: dry-run em transação (`BEGIN;` ... conferir ... `ROLLBACK;`) via SSH antes de aplicar de verdade — mas a aplicação real só acontece na Tarefa 11, nunca antes.
- Depois de aplicar migration com RPC nova: `has_function_privilege` ao vivo pras 3 roles (`public`, `anon`, `authenticated`) — nunca confiar no texto da migration. Uma RPC deste mesmo projeto (`admin_preview_member_transfer`, migration 503) passou por 2 revisões de código completas e só quebrou (`syntax error`, palavra reservada `current_role`) no primeiro dry-run real contra Postgres — **toda RPC nova deste plano precisa de uma chamada real na Tarefa 11, não só verificação de grants**.
- Commits em português, `Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>`.
- Deploy de Edge Function que ganha import novo de `_shared/` não é autossuficiente — subir só o `index.ts` derruba a função (armadilha real, já documentada no CLAUDE.md, aconteceu nesta mesma sessão). `_shared/log-transactional-send.ts` é um arquivo **totalmente novo** — os 4 Edge Functions tocados neste plano (`send-transactional-email`, `invite-member`, `trigger-processor`, `flow-processor`) **todos** precisam dele presente no servidor antes de reiniciar o container de functions.

---

## Estrutura de arquivos

**Migrations novas:**
- `supabase/migrations/506_transactional_send_log.sql` — tabela, RLS, grants, publication.
- `supabase/migrations/507_admin_transactional_health.sql` — RPC agregadora.
- `supabase/migrations/508_cleanup_transactional_send_log.sql` — estende `cleanup_old_data()`.

**Backend novo:**
- `supabase/functions/_shared/log-transactional-send.ts` — helper de escrita (cópia estrutural de `_shared/log-ai-usage.ts`).

**Backend a alterar:**
- `supabase/functions/send-transactional-email/index.ts` — log de sucesso/falha no ponto único que chama SMTP.
- `supabase/functions/invite-member/index.ts` — log de sucesso/falha em `sendInviteEmail()`.
- `supabase/functions/trigger-processor/index.ts` — log de sucesso/falha em `actionSendWhatsApp()`.
- `supabase/functions/flow-processor/index.ts` — log de sucesso/falha no nó de ação WhatsApp.

**Frontend novo:**
- `src/features/admin/components/TransactionalSendHealthSection.tsx` — card 24h/7d clicável, parametrizado por canal.
- `src/features/admin/components/TransactionalSendLogModal.tsx` — modal com lista paginada/filtrável.

**Frontend a alterar:**
- `src/features/admin/AdminSystem.tsx` — `SectionCard "E-mail"` ganha bloco "Transacional"; `SectionCard "WhatsApp"` ganha bloco "Automação".

---

### Task 1: Migration 506 — tabela `transactional_send_log`

**Files:**
- Create: `supabase/migrations/506_transactional_send_log.sql`

- [ ] **Step 1: Confirmar o próximo número de migration livre**

```bash
cd c:\Users\santo\Documents\Github\diz-para
ls supabase/migrations | tail -3
```
Esperado: `505_fix_admin_transfer_member_auth_guard.sql` é o mais recente. Se houver algo depois, ajuste o número desta migration (506) e de todas as seguintes deste plano.

- [ ] **Step 2: Escrever a migration**

Crie `supabase/migrations/506_transactional_send_log.sql`:

```sql
-- Migration 506 — tabela de log granular de envios TRANSACIONAIS (e-mail e
-- WhatsApp automatizado), pra fechar o ponto cego documentado na spec
-- docs/superpowers/specs/2026-09-17-observabilidade-envios-transacionais-design.md:
-- admin_email_health() (migration 432) só mede e-mail de CAMPANHA
-- (campaign_recipients), nunca e-mail transacional (boas-vindas, fatura,
-- convite, avisos de carência, etc) -- hoje esses envios são "atire e
-- esqueça", sem log de sucesso em lugar nenhum. WhatsApp automatizado
-- (Gatilhos/Fluxos) só loga falha (platform_error_log), nunca sucesso.
--
-- Mesmo padrão de "log granular por chamada, público só-superadmin" já
-- provado em ai_usage_log (migration 464) e places_api_usage_log (migration
-- 433): RLS com única policy de SELECT gateada por is_platform_admin(),
-- escrita por insert direto do Edge Function via cliente service_role (não
-- RPC de escrita), publicado no supabase_realtime pro painel atualizar ao
-- vivo.
--
-- recipient é texto livre (endereço de e-mail ou telefone), não FK -- mesmo
-- espírito de org_activity_log.entity_name (rótulo descritivo, não
-- normalizado). Nem todo envio tem um profiles.id limpo pra referenciar (ex.
-- WhatsApp automatizado vai pro leads.phone, não pra um usuário do sistema),
-- e essa PII já é visível ao superadmin em outras telas do próprio painel
-- (ex. AdminOrgDetail) -- não é uma superfície de exposição nova.
--
-- send_type é texto livre, não enum fechado -- já são 19 tipos de e-mail em
-- _shared/transactional-templates.ts (mais 'team_invite', que não usa o
-- helper de template) e crescem; um CHECK IN (...) exigiria migration toda
-- vez que um template novo aparecer, sem ganho de segurança real (a coluna é
-- só descritiva). Valores esperados hoje: os 19 nomes de template + 'team_invite'
-- pro canal 'email'; 'trigger_action'/'flow_action' pro canal 'whatsapp'.
CREATE TABLE public.transactional_send_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL CHECK (channel IN ('email', 'whatsapp')),
  send_type text NOT NULL,
  org_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  recipient text,
  status text NOT NULL CHECK (status IN ('sent', 'failed')),
  error_message text,
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_transactional_send_log_created ON public.transactional_send_log (created_at DESC);
CREATE INDEX idx_transactional_send_log_channel ON public.transactional_send_log (channel, created_at DESC);
CREATE INDEX idx_transactional_send_log_org ON public.transactional_send_log (org_id, created_at DESC);

ALTER TABLE public.transactional_send_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "platform_admins_read_transactional_send_log" ON public.transactional_send_log
  FOR SELECT USING (is_platform_admin());

REVOKE ALL ON public.transactional_send_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.transactional_send_log TO authenticated;
GRANT INSERT ON public.transactional_send_log TO service_role;

ALTER PUBLICATION supabase_realtime ADD TABLE public.transactional_send_log;
```

- [ ] **Step 3: Verificar sintaxe localmente (sem banco)**

```bash
cd c:\Users\santo\Documents\Github\diz-para
cat supabase/migrations/506_transactional_send_log.sql | grep -c "CREATE\|GRANT\|REVOKE\|ALTER"
```
Esperado: 9 (não precisa bater exato, é só uma conferência visual de que o arquivo não está vazio/truncado). Esta migration **não é aplicada em produção nesta tarefa** — só escrita e commitada. O dry-run real acontece na Tarefa 11.

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/506_transactional_send_log.sql
git commit -m "$(cat <<'EOF'
feat(admin): tabela transactional_send_log

Log granular por chamada de envios TRANSACIONAIS (e-mail e WhatsApp
automatizado), mesmo padrao ja provado de ai_usage_log/places_api_usage_log
-- RLS so-superadmin, insert direto via service_role, publicado no
supabase_realtime. Fecha o ponto cego real: admin_email_health() so mede
campanha, nunca transacional, e nenhum envio transacional tem log de
sucesso hoje.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: Migration 507 — RPC `admin_transactional_health`

**Files:**
- Create: `supabase/migrations/507_admin_transactional_health.sql`

- [ ] **Step 1: Escrever a migration**

Crie `supabase/migrations/507_admin_transactional_health.sql`:

```sql
-- Migration 507 — RPC agregadora pro card "Transacional" de /admin/sistema,
-- lendo transactional_send_log (migration 506). Espelha exatamente
-- admin_email_health() (migration 432), só trocando a fonte e acrescentando
-- o parâmetro p_channel pra servir os dois cards (e-mail e WhatsApp) com a
-- mesma função.
CREATE OR REPLACE FUNCTION public.admin_transactional_health(p_channel text)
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

  IF p_channel NOT IN ('email', 'whatsapp') THEN
    RAISE EXCEPTION 'Canal inválido: %', p_channel;
  END IF;

  RETURN QUERY
  SELECT
    COUNT(*) FILTER (WHERE tsl.status = 'sent'   AND tsl.created_at > now() - interval '24 hours'),
    COUNT(*) FILTER (WHERE tsl.status = 'failed'  AND tsl.created_at > now() - interval '24 hours'),
    COUNT(*) FILTER (WHERE tsl.status = 'sent'   AND tsl.created_at > now() - interval '7 days'),
    COUNT(*) FILTER (WHERE tsl.status = 'failed'  AND tsl.created_at > now() - interval '7 days')
  FROM public.transactional_send_log tsl
  WHERE tsl.channel = p_channel;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_transactional_health(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_transactional_health(text) TO authenticated;
```

- [ ] **Step 2: Commit**

```bash
git add supabase/migrations/507_admin_transactional_health.sql
git commit -m "$(cat <<'EOF'
feat(admin): RPC admin_transactional_health

Espelha admin_email_health() (migration 432), trocando a fonte pra
transactional_send_log e parametrizando por canal (email/whatsapp) pra
servir os dois cards novos do painel com a mesma funcao.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: Helper `_shared/log-transactional-send.ts`

**Files:**
- Create: `supabase/functions/_shared/log-transactional-send.ts`

- [ ] **Step 1: Confirmar o padrão real de `_shared/log-ai-usage.ts`**

```bash
cd c:\Users\santo\Documents\Github\diz-para
cat supabase/functions/_shared/log-ai-usage.ts
```
Confirme que o arquivo real bate com este trecho (usado como base direta, já lido nesta sessão):
```ts
// deno-lint-ignore no-explicit-any
export async function logAiUsage(supabase: any, params: LogAiUsageParams): Promise<void> {
  try {
    const { error } = await supabase.from('ai_usage_log').insert({ ... })
    if (error) console.warn('[logAiUsage] insert retornou erro:', error.message ?? error)
  } catch (e) {
    console.error('[logAiUsage] falha ao gravar uso de IA:', e instanceof Error ? e.message : String(e))
  }
}
```
Se o arquivo real divergir deste trecho, adapte o Step 2 pro padrão real (não force o texto abaixo cegamente).

- [ ] **Step 2: Escrever o helper novo**

Crie `supabase/functions/_shared/log-transactional-send.ts`:

```ts
// Grava envio transacional (e-mail ou WhatsApp automatizado) em
// transactional_send_log (migration 506), visível no painel /admin/sistema.
// Nunca lança -- mesmo contrato de log-ai-usage.ts/log-error.ts: uma falha
// ao gravar o log não pode derrubar o envio real, que já aconteceu com
// sucesso ou já falhou por outro motivo que já está sendo tratado no
// call site. Ver docs/superpowers/specs/2026-09-17-observabilidade-envios-transacionais-design.md.
export type TransactionalChannel = 'email' | 'whatsapp'

export interface LogTransactionalSendParams {
  channel: TransactionalChannel
  sendType: string
  orgId: string | null
  recipient: string | null
  status: 'sent' | 'failed'
  errorMessage?: string
  metadata?: Record<string, unknown>
}

// deno-lint-ignore no-explicit-any
export async function logTransactionalSend(supabase: any, params: LogTransactionalSendParams): Promise<void> {
  try {
    const { error } = await supabase.from('transactional_send_log').insert({
      channel: params.channel,
      send_type: params.sendType,
      org_id: params.orgId,
      recipient: params.recipient,
      status: params.status,
      error_message: params.errorMessage ?? null,
      metadata: params.metadata ?? {},
    })
    if (error) console.warn('[logTransactionalSend] insert retornou erro:', error.message ?? error)
  } catch (e) {
    console.error('[logTransactionalSend] falha ao gravar log:', e instanceof Error ? e.message : String(e))
  }
}
```

- [ ] **Step 3: Verificar com `deno check`**

```bash
cd c:\Users\santo\Documents\Github\diz-para\supabase\functions
deno check --config deno.json _shared/log-transactional-send.ts
```
Esperado: sem erro.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/_shared/log-transactional-send.ts
git commit -m "$(cat <<'EOF'
feat(admin): helper logTransactionalSend

Copia estrutural de log-ai-usage.ts -- nunca lanca, insert direto via
service_role em transactional_send_log (migration 506, ainda nao aplicada
em producao nesta tarefa).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: Instrumentar `send-transactional-email/index.ts`

**Files:**
- Modify: `supabase/functions/send-transactional-email/index.ts`

Este é o ponto único que cobre automaticamente ~10 chamadores (admin-actions, stripe-webhook, delete-account, data-subject-request, collect-leads, aiQuota.ts, send-whatsapp, e os 3 gatilhos via SQL/cron que chamam este mesmo endpoint via `net.http_post`).

- [ ] **Step 1: Confirmar o estado real do arquivo**

```bash
cd c:\Users\santo\Documents\Github\diz-para
grep -n "transporter.sendMail\|console.log(\`\[send-transactional-email\]\|logError(supabase" supabase/functions/send-transactional-email/index.ts
```
Esperado (linhas podem variar ligeiramente): a chamada a `transporter.sendMail` por volta da linha 344, o `console.log` de sucesso por volta da 354, o `logError` de falha por volta da 358. Ajuste os números de linha abaixo se divergirem.

- [ ] **Step 2: Adicionar o import**

No topo do arquivo, junto dos outros imports de `_shared/`:

```ts
import { logError } from '../_shared/log-error.ts'
import { logTransactionalSend } from '../_shared/log-transactional-send.ts'
```

- [ ] **Step 3: Instrumentar sucesso e falha**

Localize o bloco `try { const info = await transporter.sendMail(...) ... } catch (e) { ... }` (por volta das linhas 343-361) e substitua por:

```ts
  try {
    const info = await transporter.sendMail({
      from: `"${FROM_NAME}" <${FROM_EMAIL}>`,
      to: recipientEmail,
      subject: rendered.subject,
      html: rendered.html,
      // Fase 27.13: fallback text/plain — clientes que bloqueiam HTML (ou o
      // notification legal data_subject_confirmation, cujo único CTA fica
      // ilegível sem HTML) continuam com o conteúdo e o link acionável.
      text: htmlToPlainText(rendered.html),
    })
    console.log(`[send-transactional-email] type=${type} org=${org_id} to=${recipientEmail} messageId=${info.messageId}`)
    await logTransactionalSend(supabase, {
      channel: 'email',
      sendType: type,
      orgId: org_id ?? null,
      recipient: recipientEmail,
      status: 'sent',
    })
    return jsonResponse({ ok: true, type, to: recipientEmail, message_id: info.messageId })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await logError(supabase, { functionName: 'send-transactional-email', error: e, orgId: org_id })
    await logTransactionalSend(supabase, {
      channel: 'email',
      sendType: type,
      orgId: org_id ?? null,
      recipient: recipientEmail,
      status: 'failed',
      errorMessage: msg,
    })
    console.error(`[send-transactional-email] SMTP error type=${type} org=${org_id}: ${msg}`)
    return jsonResponse({ ok: false, error: 'Falha ao enviar email', detail: msg }, 500)
  }
```

`org_id` pode ser `undefined` pra `data_subject_confirmation`/`platform_admin_change` (já validado mais acima no arquivo) — `org_id ?? null` cobre isso.

- [ ] **Step 4: Verificar com `deno check`**

```bash
cd c:\Users\santo\Documents\Github\diz-para\supabase\functions
deno check --config deno.json send-transactional-email/index.ts
```
Esperado: sem erro novo (compare contra baseline via `git stash`/`git stash pop` se o projeto já tiver erros pré-existentes de tipagem do supabase-js via esm.sh — o critério é nenhum erro NOVO).

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/send-transactional-email/index.ts
git commit -m "$(cat <<'EOF'
feat(admin): loga sucesso/falha de e-mail transacional

Ponto unico que ja cobre ~10 chamadores automaticamente (admin-actions,
stripe-webhook, delete-account, LGPD, cota esgotada, e os 3 gatilhos via
SQL/cron que chamam este mesmo endpoint). logTransactionalSend nunca
lanca, entao nao muda nenhum comportamento existente de erro/sucesso --
so acrescenta o registro em transactional_send_log.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: Instrumentar `invite-member/index.ts`

**Files:**
- Modify: `supabase/functions/invite-member/index.ts`

Único chamador de e-mail transacional que faz SMTP direto, sem passar por `send-transactional-email`.

- [ ] **Step 1: Confirmar o estado real do arquivo**

```bash
cd c:\Users\santo\Documents\Github\diz-para
grep -n "async function sendInviteEmail\|sendInviteEmail(" supabase/functions/invite-member/index.ts
```
Esperado: a definição da função por volta da linha 31, e duas chamadas (reenvio ~155, convite novo ~292). Ajuste os passos abaixo se os números divergirem.

- [ ] **Step 2: Adicionar o import**

No topo do arquivo:

```ts
import { logTransactionalSend } from '../_shared/log-transactional-send.ts'
```

- [ ] **Step 3: Mudar a assinatura de `sendInviteEmail` pra receber `supabase` e `orgId`, e instrumentar**

Substitua a função inteira (linhas ~31-49):

```ts
async function sendInviteEmail(
  supabase: ReturnType<typeof createClient>,
  opts: { to: string; orgName: string; inviteUrl: string; role: string; orgId: string },
) {
  if (!SMTP_USER || !SMTP_PASS) {
    console.warn('[invite-member] SMTP não configurado — email não enviado')
    return
  }
  const transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_PORT === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  })
  const { subject, html } = teamInviteTemplate(opts)
  try {
    await transporter.sendMail({
      from: `"${FROM_NAME}" <${FROM_EMAIL}>`,
      to: opts.to,
      subject,
      html,
    })
    await logTransactionalSend(supabase, {
      channel: 'email', sendType: 'team_invite', orgId: opts.orgId, recipient: opts.to, status: 'sent',
    })
  } catch (e) {
    await logTransactionalSend(supabase, {
      channel: 'email', sendType: 'team_invite', orgId: opts.orgId, recipient: opts.to, status: 'failed',
      errorMessage: e instanceof Error ? e.message : String(e),
    })
    throw e
  }
}
```

Note que `sendInviteEmail` agora relança a exceção no `catch` (`throw e`) — isso preserva exatamente o comportamento atual, já que os dois call sites já têm `.catch((e) => console.error(...))` encadeado.

- [ ] **Step 4: Atualizar as duas chamadas**

Chamada de reenvio (dentro do bloco `if (action === 'resend')`, por volta da linha 155-160):

```ts
      await sendInviteEmail(supabase, {
        to: invite.email,
        orgName: orgForResend?.name ?? 'sua organização',
        inviteUrl,
        role: invite.role,
        orgId,
      }).catch((e: unknown) => console.error('[invite-member] falha ao reenviar email:', e))
```

Chamada de convite novo (perto do fim da função, por volta da linha 292-297):

```ts
  sendInviteEmail(supabase, {
    to: email,
    orgName: orgData?.name ?? 'sua organização',
    inviteUrl,
    role,
    orgId,
  }).catch((e: unknown) => console.error('[invite-member] falha ao enviar email:', e))
```

`supabase` e `orgId` já existem no escopo de `handleInvite` nos dois pontos (linhas 71-74 e 101) — não precisa declarar nada novo.

- [ ] **Step 5: Verificar com `deno check`**

```bash
cd c:\Users\santo\Documents\Github\diz-para\supabase\functions
deno check --config deno.json invite-member/index.ts
```
Esperado: sem erro novo.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/invite-member/index.ts
git commit -m "$(cat <<'EOF'
feat(admin): loga sucesso/falha de convite de equipe

invite-member e o unico chamador de e-mail transacional que faz SMTP
direto, sem passar por send-transactional-email -- precisa de
instrumentacao propria. sendInviteEmail agora recebe supabase/orgId e
relanca a excecao apos logar falha, preservando o .catch() ja existente
nos dois call sites.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: Instrumentar `trigger-processor/index.ts` (`actionSendWhatsApp`)

**Files:**
- Modify: `supabase/functions/trigger-processor/index.ts`

- [ ] **Step 1: Confirmar o estado real do arquivo**

```bash
cd c:\Users\santo\Documents\Github\diz-para
grep -n "async function actionSendWhatsApp\|if (!res.ok)" supabase/functions/trigger-processor/index.ts
```
Esperado: a função por volta da linha 736, o `if (!res.ok)` por volta da 887 (é o ÚLTIMO trecho da função — depois dele a função termina implicitamente com sucesso). Ajuste os números abaixo se divergirem. **Importante**: a função tem vários `return` antecipados por guard (telefone vazio, lead descartado, opt-out, instância desconectada, bloqueio anti-ban, grupo não encontrado, API key ausente) — esses são *no-ops silenciosos intencionais*, não falhas de envio, e **não devem gerar nenhuma linha no log novo** (logar esses casos como "failed" geraria alarme falso pra comportamento correto de compliance/anti-ban).

- [ ] **Step 2: Adicionar o import**

No topo do arquivo, junto dos outros imports de `_shared/`:

```ts
import { logTransactionalSend } from '../_shared/log-transactional-send.ts'
```

- [ ] **Step 3: Instrumentar sucesso e falha no fim da função**

Localize o trecho final de `actionSendWhatsApp` (por volta das linhas 885-892):

```ts
  if (!res.ok) {
    const body = await res.text()
    console.error(`[trigger-processor] Evolution API retornou ${res.status}:`, body)
    throw new Error(`Evolution API error: ${res.status}`)
  }
}
```

Substitua por:

```ts
  if (!res.ok) {
    const body = await res.text()
    console.error(`[trigger-processor] Evolution API retornou ${res.status}:`, body)
    await logTransactionalSend(supabase, {
      channel: 'whatsapp',
      sendType: 'trigger_action',
      orgId: trigger.org_id,
      recipient: number,
      status: 'failed',
      errorMessage: `Evolution API error: ${res.status}`,
      metadata: { trigger_id: trigger.id, trigger_name: trigger.name },
    })
    throw new Error(`Evolution API error: ${res.status}`)
  }

  await logTransactionalSend(supabase, {
    channel: 'whatsapp',
    sendType: 'trigger_action',
    orgId: trigger.org_id,
    recipient: number,
    status: 'sent',
    metadata: { trigger_id: trigger.id, trigger_name: trigger.name },
  })
}
```

`number` já é declarado no topo da função (`let number: string`, por volta da linha 805) e continua no escopo até o fim — não precisa de nenhuma variável nova. `trigger.name` existe na interface `Trigger` (linha 68).

- [ ] **Step 4: Verificar com `deno check`**

```bash
cd c:\Users\santo\Documents\Github\diz-para\supabase\functions
deno check --config deno.json trigger-processor/index.ts
```
Esperado: sem erro novo.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/trigger-processor/index.ts
git commit -m "$(cat <<'EOF'
feat(admin): loga sucesso/falha de WhatsApp automatizado (Gatilhos)

actionSendWhatsApp ja lancava erro em falha (capturado e persistido em
platform_error_log por executeSingleAction), mas sucesso nunca era
registrado em lugar nenhum pesquisavel. Os varios early-return de guard
(opt-out, lead descartado, instancia desconectada, bloqueio anti-ban) NAO
geram log -- sao no-ops intencionais, nao falhas de envio.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 7: Instrumentar `flow-processor/index.ts` (nó de ação WhatsApp)

**Files:**
- Modify: `supabase/functions/flow-processor/index.ts`

- [ ] **Step 1: Confirmar o estado real do arquivo**

```bash
cd c:\Users\santo\Documents\Github\diz-para
grep -n "resource === 'whatsapp'\|shouldSkipRealEffect('whatsapp'" supabase/functions/flow-processor/index.ts
```
Esperado: o bloco `else if (resource === 'whatsapp')` por volta da linha 923, o guard de dry-run `if (!shouldSkipRealEffect('whatsapp', !dryRun))` por volta da 1004. Ajuste os números abaixo se divergirem.

**Importante — diferente de `trigger-processor`**: esta função (começa ~linha 899) processa VÁRIOS tipos de recurso (`lead`, `tag`, `group`, `campanha`, `whatsapp`, `email`, `http`, ...) dentro de um único `try { if (resource === 'lead') {...} else if (resource === 'whatsapp') {...} ... } catch (err) { ...generic... }`. Variáveis como `number` são declaradas **dentro** do bloco `if (resource === 'whatsapp')` — não ficam visíveis no `catch` genérico do fim da função. Por isso a instrumentação aqui usa um `try/catch` **local**, só ao redor do envio de verdade, que reloga e relança — o `catch` genérico de fora continua funcionando exatamente como hoje (grava em `platform_error_log`, marca o nó como `error`).

Também existe um guard de dry-run (`shouldSkipRealEffect('whatsapp', !dryRun)`) — quando `dryRun` é `true`, o `fetch` real nem acontece. **Não logar nada quando `dryRun` for `true`** (não é um envio de verdade).

- [ ] **Step 2: Adicionar o import**

No topo do arquivo:

```ts
import { logTransactionalSend } from '../_shared/log-transactional-send.ts'
```

- [ ] **Step 3: Envolver o envio real num try/catch local**

Localize o bloco (por volta das linhas 1004-1044):

```ts
        if (!shouldSkipRealEffect('whatsapp', !dryRun)) {
          if (mediaUrl && mediaType) {
            const fileName = decodeURIComponent(mediaUrl.split('/').pop()?.split('?')[0] ?? 'arquivo')
            const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
            const mimetype = MIME_MAP[ext] ?? 'application/octet-stream'
            const mediaPayload: Record<string, unknown> = {
              number, mediatype: mediaType, media: mediaUrl,
              delay: composingDelayMs(message),
            }
            if (mediaType === 'document') {
              mediaPayload.fileName = fileName
              mediaPayload.mimetype = mimetype
              if (message.trim()) mediaPayload.caption = message
            } else {
              mediaPayload.caption = message
            }
            if (mentionsEveryOne) mediaPayload.mentionsEveryOne = true
            // Fase 23.2 (ALTO): sem checar res.ok e sem timeout, um chip caído
            // fazia o nó terminar 'success' com a mensagem nunca enviada, e uma
            // Evolution pendurada travava o run em 'running' para sempre.
            const resMedia = await fetch(`${evoUrl}/message/sendMedia/${instanceName}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'apikey': apiKey },
              body: JSON.stringify(mediaPayload),
              signal: AbortSignal.timeout(25_000),
            })
            if (!resMedia.ok) throw new Error(`Evolution API error: ${resMedia.status}`)
          } else {
            const resText = await fetch(`${evoUrl}/message/sendText/${instanceName}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'apikey': apiKey },
              body: JSON.stringify({
                number, text: message,
                delay: composingDelayMs(message),
                ...(mentionsEveryOne ? { mentionsEveryOne: true } : {}),
              }),
              signal: AbortSignal.timeout(15_000),
            })
            if (!resText.ok) throw new Error(`Evolution API error: ${resText.status}`)
          }
        }
```

Substitua por (só acrescenta o `try/catch` local + duas chamadas de log, todo o resto do conteúdo interno fica idêntico):

```ts
        if (!shouldSkipRealEffect('whatsapp', !dryRun)) {
          try {
            if (mediaUrl && mediaType) {
              const fileName = decodeURIComponent(mediaUrl.split('/').pop()?.split('?')[0] ?? 'arquivo')
              const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
              const mimetype = MIME_MAP[ext] ?? 'application/octet-stream'
              const mediaPayload: Record<string, unknown> = {
                number, mediatype: mediaType, media: mediaUrl,
                delay: composingDelayMs(message),
              }
              if (mediaType === 'document') {
                mediaPayload.fileName = fileName
                mediaPayload.mimetype = mimetype
                if (message.trim()) mediaPayload.caption = message
              } else {
                mediaPayload.caption = message
              }
              if (mentionsEveryOne) mediaPayload.mentionsEveryOne = true
              // Fase 23.2 (ALTO): sem checar res.ok e sem timeout, um chip caído
              // fazia o nó terminar 'success' com a mensagem nunca enviada, e uma
              // Evolution pendurada travava o run em 'running' para sempre.
              const resMedia = await fetch(`${evoUrl}/message/sendMedia/${instanceName}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'apikey': apiKey },
                body: JSON.stringify(mediaPayload),
                signal: AbortSignal.timeout(25_000),
              })
              if (!resMedia.ok) throw new Error(`Evolution API error: ${resMedia.status}`)
            } else {
              const resText = await fetch(`${evoUrl}/message/sendText/${instanceName}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'apikey': apiKey },
                body: JSON.stringify({
                  number, text: message,
                  delay: composingDelayMs(message),
                  ...(mentionsEveryOne ? { mentionsEveryOne: true } : {}),
                }),
                signal: AbortSignal.timeout(15_000),
              })
              if (!resText.ok) throw new Error(`Evolution API error: ${resText.status}`)
            }
            await logTransactionalSend(supabase, {
              channel: 'whatsapp', sendType: 'flow_action', orgId, recipient: number, status: 'sent',
              metadata: { flow_id: flowId, node_id: node.id },
            })
          } catch (sendErr) {
            await logTransactionalSend(supabase, {
              channel: 'whatsapp', sendType: 'flow_action', orgId, recipient: number, status: 'failed',
              errorMessage: sendErr instanceof Error ? sendErr.message : String(sendErr),
              metadata: { flow_id: flowId, node_id: node.id },
            })
            throw sendErr
          }
        }
```

O `throw sendErr` no fim garante que o `catch` genérico da função (que grava em `platform_error_log` e marca o nó como `error` no `nodesLog`) continua dominando exatamente como hoje — esta mudança só acrescenta o registro em `transactional_send_log` antes de relançar.

- [ ] **Step 4: Verificar com `deno check`**

```bash
cd c:\Users\santo\Documents\Github\diz-para\supabase\functions
deno check --config deno.json flow-processor/index.ts
```
Esperado: sem erro novo.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/flow-processor/index.ts
git commit -m "$(cat <<'EOF'
feat(admin): loga sucesso/falha de WhatsApp automatizado (Fluxos)

Try/catch local ao redor do envio real (nao usa o catch generico da funcao,
que fica fora do escopo de "number") -- reloga e relanca, preservando o
comportamento existente de platform_error_log + nodesLog. Nao loga nada
quando dryRun=true (nenhum envio real acontece nesse caso).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 8: Migration 508 — retenção de 90 dias em `cleanup_old_data()`

**Files:**
- Create: `supabase/migrations/508_cleanup_transactional_send_log.sql`

**Armadilha documentada no CLAUDE.md deste projeto ("lógica perdida em `CREATE OR REPLACE FUNCTION`")**: esta migration precisa colar o corpo **inteiro** da versão viva de `cleanup_old_data()` (`supabase/migrations/427_fix_cleanup_old_data_isolation.sql`) e só acrescentar o bloco novo. Nunca resumir ou reescrever os blocos existentes.

- [ ] **Step 1: Confirmar a versão viva atual**

```bash
cd c:\Users\santo\Documents\Github\diz-para
grep -rl "CREATE OR REPLACE FUNCTION public.cleanup_old_data" supabase/migrations/ | tail -1
```
Esperado: `supabase/migrations/427_fix_cleanup_old_data_isolation.sql`. Se vier outro arquivo mais recente, leia esse em vez do 427 como base — a versão viva é sempre a última migration que reescreveu a função, não necessariamente a 427.

- [ ] **Step 2: Escrever a migration**

Crie `supabase/migrations/508_cleanup_transactional_send_log.sql` colando o corpo inteiro de `cleanup_old_data()` (de `427_fix_cleanup_old_data_isolation.sql`) com 3 acréscimos: (a) uma variável nova `v_transactional_send_log` no `DECLARE`, (b) um bloco de purge novo **sem gate de org**, ao lado do bloco de `rate_limit_counters` (não no meio dos 10 blocos gateados por `organizations.next_cleanup_at` — essa tabela é observabilidade só-superadmin, sem relação com o ciclo de campanhas de uma org), (c) o contador novo nos dois `RETURN jsonb_build_object(...)` (o de saída antecipada quando `v_orgs_processed = 0`, e o final):

```sql
-- Migration 508 — acrescenta retenção de 90 dias pra transactional_send_log
-- (migration 506) em cleanup_old_data(). Decisão registrada na spec
-- (docs/superpowers/specs/2026-09-17-observabilidade-envios-transacionais-design.md,
-- seção "Retenção"): diferente das outras 10 tabelas desta função, que são
-- gateadas por org (WHERE o.next_cleanup_at <= NOW(), pra não interromper
-- uma org com campanha em andamento), transactional_send_log é log de
-- observabilidade só-superadmin, sem relação com o ciclo de campanhas de
-- nenhuma org específica -- um gate de org deixaria de fora linhas de orgs
-- já excluídas (org_id NULL) ou orgs que nunca batem o gate. Segue o mesmo
-- padrão já usado pra rate_limit_counters (única tabela desta função que já
-- não tem gate de org), não o padrão das outras 10.
--
-- Corpo inteiro da função colado da versão viva (427_fix_cleanup_old_data_isolation.sql)
-- -- mesma disciplina já documentada no CLAUDE.md pra evitar o padrão
-- "lógica perdida em CREATE OR REPLACE FUNCTION" (já aconteceu 3 vezes
-- neste projeto, em plan_resource_limit(), get_ready_sequence_steps() e
-- prevent_profile_sensitive_update()).
CREATE OR REPLACE FUNCTION public.cleanup_old_data()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_whatsapp_msgs      INTEGER := 0;
  v_campaign_logs      INTEGER := 0;
  v_campaign_recip     INTEGER := 0;
  v_notifications      INTEGER := 0;
  v_email_links        INTEGER := 0;
  v_scheduled          INTEGER := 0;
  v_rate_limits        INTEGER := 0;
  v_orgs_processed     INTEGER := 0;
  v_orgs_skipped       INTEGER := 0;
  v_orgs_advanced      INTEGER := 0;
  v_ai_messages        INTEGER := 0;
  v_campaign_events    INTEGER := 0;
  v_form_events        INTEGER := 0;
  v_wa_instance_events INTEGER := 0;
  v_transactional_send_log INTEGER := 0;
BEGIN
  BEGIN
    DELETE FROM rate_limit_counters
    WHERE window_start < NOW() - INTERVAL '7 days';
    GET DIAGNOSTICS v_rate_limits = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar rate_limit_counters: %', SQLERRM;
  END;

  -- Novo (migration 508): mesmo padrão ungated de rate_limit_counters acima
  -- -- log de observabilidade só-superadmin, não dado por-org.
  BEGIN
    DELETE FROM transactional_send_log
    WHERE created_at < NOW() - INTERVAL '90 days';
    GET DIAGNOSTICS v_transactional_send_log = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar transactional_send_log: %', SQLERRM;
  END;

  SELECT COUNT(*) INTO v_orgs_skipped
    FROM organizations o
    WHERE o.next_cleanup_at <= NOW()
      AND EXISTS (
        SELECT 1 FROM campaigns c
        WHERE c.org_id = o.id AND c.status = 'enviando'
      );

  SELECT COUNT(*) INTO v_orgs_processed
    FROM organizations o
    WHERE o.next_cleanup_at <= NOW()
      AND NOT EXISTS (
        SELECT 1 FROM campaigns c
        WHERE c.org_id = o.id AND c.status = 'enviando'
      );

  IF v_orgs_processed = 0 THEN
    RETURN jsonb_build_object(
      'orgs_processed', 0,
      'orgs_skipped_active_campaign', v_orgs_skipped,
      'rate_limit_counters', v_rate_limits,
      'transactional_send_log', v_transactional_send_log,
      'ran_at', NOW()
    );
  END IF;

  BEGIN
    DELETE FROM whatsapp_messages
    WHERE id IN (
      SELECT wm.id FROM whatsapp_messages wm
      JOIN organizations o ON o.id = wm.org_id
      WHERE o.next_cleanup_at <= NOW()
        AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.org_id = o.id AND c.status = 'enviando')
        AND wm.created_at < NOW() - INTERVAL '60 days'
      LIMIT 5000
    );
    GET DIAGNOSTICS v_whatsapp_msgs = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar whatsapp_messages: %', SQLERRM;
  END;

  BEGIN
    DELETE FROM campaign_logs
    WHERE id IN (
      SELECT cl.id FROM campaign_logs cl
      JOIN campaigns c ON c.id = cl.campaign_id
      JOIN organizations o ON o.id = c.org_id
      WHERE o.next_cleanup_at <= NOW()
        AND NOT EXISTS (SELECT 1 FROM campaigns ca WHERE ca.org_id = o.id AND ca.status = 'enviando')
        AND c.status IN ('concluida', 'erro')
        AND cl.created_at < NOW() - INTERVAL '90 days'
      LIMIT 5000
    );
    GET DIAGNOSTICS v_campaign_logs = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar campaign_logs: %', SQLERRM;
  END;

  BEGIN
    -- COALESCE(sent_at, created_at) — recipients nunca enviados (falhou/
    -- pulado, sent_at IS NULL) expurgam pela idade de criação (migration 368).
    DELETE FROM campaign_recipients
    WHERE id IN (
      SELECT cr.id FROM campaign_recipients cr
      JOIN campaigns c ON c.id = cr.campaign_id
      JOIN organizations o ON o.id = c.org_id
      WHERE o.next_cleanup_at <= NOW()
        AND NOT EXISTS (SELECT 1 FROM campaigns ca WHERE ca.org_id = o.id AND ca.status = 'enviando')
        AND c.status IN ('concluida', 'erro')
        AND COALESCE(cr.sent_at, cr.created_at) < NOW() - INTERVAL '90 days'
      LIMIT 5000
    );
    GET DIAGNOSTICS v_campaign_recip = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar campaign_recipients: %', SQLERRM;
  END;

  BEGIN
    DELETE FROM notifications
    WHERE id IN (
      SELECT n.id FROM notifications n
      JOIN organizations o ON o.id = n.org_id
      WHERE o.next_cleanup_at <= NOW()
        AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.org_id = o.id AND c.status = 'enviando')
        AND (
          (n.read = true AND n.created_at < NOW() - INTERVAL '30 days')
          OR n.created_at < NOW() - INTERVAL '90 days'
        )
      LIMIT 3000
    );
    GET DIAGNOSTICS v_notifications = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar notifications: %', SQLERRM;
  END;

  BEGIN
    DELETE FROM email_tracking_links
    WHERE id IN (
      SELECT etl.id FROM email_tracking_links etl
      JOIN organizations o ON o.id = etl.org_id
      WHERE o.next_cleanup_at <= NOW()
        AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.org_id = o.id AND c.status = 'enviando')
        AND etl.created_at < NOW() - INTERVAL '90 days'
      LIMIT 3000
    );
    GET DIAGNOSTICS v_email_links = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar email_tracking_links: %', SQLERRM;
  END;

  BEGIN
    DELETE FROM scheduled_searches
    WHERE id IN (
      SELECT ss.id FROM scheduled_searches ss
      JOIN organizations o ON o.id = ss.org_id
      WHERE o.next_cleanup_at <= NOW()
        AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.org_id = o.id AND c.status = 'enviando')
        AND ss.status IN ('completed', 'failed', 'canceled')
        AND ss.created_at < NOW() - INTERVAL '60 days'
      LIMIT 1000
    );
    GET DIAGNOSTICS v_scheduled = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar scheduled_searches: %', SQLERRM;
  END;

  BEGIN
    DELETE FROM ai_agent_messages
    WHERE id IN (
      SELECT am.id FROM ai_agent_messages am
      JOIN organizations o ON o.id = am.org_id
      WHERE o.next_cleanup_at <= NOW()
        AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.org_id = o.id AND c.status = 'enviando')
        AND am.created_at < NOW() - INTERVAL '90 days'
      LIMIT 5000
    );
    GET DIAGNOSTICS v_ai_messages = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar ai_agent_messages: %', SQLERRM;
  END;

  BEGIN
    DELETE FROM campaign_events
    WHERE id IN (
      SELECT ce.id FROM campaign_events ce
      JOIN organizations o ON o.id = ce.org_id
      WHERE o.next_cleanup_at <= NOW()
        AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.org_id = o.id AND c.status = 'enviando')
        AND ce.created_at < NOW() - INTERVAL '90 days'
      LIMIT 5000
    );
    GET DIAGNOSTICS v_campaign_events = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar campaign_events: %', SQLERRM;
  END;

  BEGIN
    DELETE FROM form_events
    WHERE id IN (
      SELECT fe.id FROM form_events fe
      JOIN organizations o ON o.id = fe.org_id
      WHERE o.next_cleanup_at <= NOW()
        AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.org_id = o.id AND c.status = 'enviando')
        AND fe.created_at < NOW() - INTERVAL '90 days'
      LIMIT 5000
    );
    GET DIAGNOSTICS v_form_events = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar form_events: %', SQLERRM;
  END;

  BEGIN
    DELETE FROM whatsapp_instance_events
    WHERE id IN (
      SELECT wie.id FROM whatsapp_instance_events wie
      JOIN organizations o ON o.id = wie.org_id
      WHERE o.next_cleanup_at <= NOW()
        AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.org_id = o.id AND c.status = 'enviando')
        AND wie.created_at < NOW() - INTERVAL '180 days'
      LIMIT 5000
    );
    GET DIAGNOSTICS v_wa_instance_events = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar whatsapp_instance_events: %', SQLERRM;
  END;

  -- Só avança next_cleanup_at pra orgs SEM backlog remanescente em nenhuma
  -- das 10 tabelas de purge GATEADAS (mesmo critério de cada DELETE acima,
  -- sem o LIMIT) — uma org que ainda tem linhas elegíveis (por LIMIT ter
  -- cortado OU por um DELETE ter falhado acima) continua com
  -- next_cleanup_at <= NOW() e volta a ser processada na próxima execução
  -- diária. transactional_send_log NÃO entra aqui — é ungated, roda sempre,
  -- não depende de nenhuma org específica avançar.
  BEGIN
    WITH orgs_with_backlog AS (
      SELECT DISTINCT o.id
      FROM organizations o
      WHERE o.next_cleanup_at <= NOW()
        AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.org_id = o.id AND c.status = 'enviando')
        AND (
          EXISTS (
            SELECT 1 FROM whatsapp_messages wm
            WHERE wm.org_id = o.id AND wm.created_at < NOW() - INTERVAL '60 days'
          )
          OR EXISTS (
            SELECT 1 FROM campaign_logs cl
            JOIN campaigns c ON c.id = cl.campaign_id
            WHERE c.org_id = o.id AND c.status IN ('concluida', 'erro')
              AND cl.created_at < NOW() - INTERVAL '90 days'
          )
          OR EXISTS (
            SELECT 1 FROM campaign_recipients cr
            JOIN campaigns c ON c.id = cr.campaign_id
            WHERE c.org_id = o.id AND c.status IN ('concluida', 'erro')
              AND COALESCE(cr.sent_at, cr.created_at) < NOW() - INTERVAL '90 days'
          )
          OR EXISTS (
            SELECT 1 FROM notifications n
            WHERE n.org_id = o.id
              AND ((n.read = true AND n.created_at < NOW() - INTERVAL '30 days')
                   OR n.created_at < NOW() - INTERVAL '90 days')
          )
          OR EXISTS (
            SELECT 1 FROM email_tracking_links etl
            WHERE etl.org_id = o.id AND etl.created_at < NOW() - INTERVAL '90 days'
          )
          OR EXISTS (
            SELECT 1 FROM scheduled_searches ss
            WHERE ss.org_id = o.id AND ss.status IN ('completed', 'failed', 'canceled')
              AND ss.created_at < NOW() - INTERVAL '60 days'
          )
          OR EXISTS (
            SELECT 1 FROM ai_agent_messages am
            WHERE am.org_id = o.id AND am.created_at < NOW() - INTERVAL '90 days'
          )
          OR EXISTS (
            SELECT 1 FROM campaign_events ce
            WHERE ce.org_id = o.id AND ce.created_at < NOW() - INTERVAL '90 days'
          )
          OR EXISTS (
            SELECT 1 FROM form_events fe
            WHERE fe.org_id = o.id AND fe.created_at < NOW() - INTERVAL '90 days'
          )
          OR EXISTS (
            SELECT 1 FROM whatsapp_instance_events wie
            WHERE wie.org_id = o.id AND wie.created_at < NOW() - INTERVAL '180 days'
          )
        )
    )
    UPDATE organizations
      SET next_cleanup_at      = NOW() + INTERVAL '60 days',
          cleanup_email_sent_at = NULL
      WHERE next_cleanup_at <= NOW()
        AND NOT EXISTS (
          SELECT 1 FROM campaigns c
          WHERE c.org_id = organizations.id AND c.status = 'enviando'
        )
        AND id NOT IN (SELECT id FROM orgs_with_backlog);
    GET DIAGNOSTICS v_orgs_advanced = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao avançar next_cleanup_at: %', SQLERRM;
  END;

  RETURN jsonb_build_object(
    'orgs_processed',              v_orgs_processed,
    'orgs_advanced',                v_orgs_advanced,
    'orgs_skipped_active_campaign', v_orgs_skipped,
    'whatsapp_messages',           v_whatsapp_msgs,
    'campaign_logs',               v_campaign_logs,
    'campaign_recipients',         v_campaign_recip,
    'notifications',               v_notifications,
    'email_tracking_links',        v_email_links,
    'scheduled_searches',          v_scheduled,
    'ai_agent_messages',           v_ai_messages,
    'campaign_events',             v_campaign_events,
    'form_events',                 v_form_events,
    'whatsapp_instance_events',    v_wa_instance_events,
    'rate_limit_counters',         v_rate_limits,
    'transactional_send_log',      v_transactional_send_log,
    'ran_at',                      NOW()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_old_data() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_old_data() TO service_role;
```

- [ ] **Step 3: Conferência linha a linha contra a versão viva**

```bash
cd c:\Users\santo\Documents\Github\diz-para
diff <(sed -n '20,332p' supabase/migrations/427_fix_cleanup_old_data_isolation.sql) <(grep -v "transactional_send_log\|Novo (migration 508)\|NÃO entra aqui" supabase/migrations/508_cleanup_transactional_send_log.sql | sed -n '/CREATE OR REPLACE FUNCTION public.cleanup_old_data/,$p')
```
Objetivo: confirmar visualmente que **nenhum bloco existente foi alterado** — a única diferença real deve ser a variável nova, o bloco de purge novo, e as 2 linhas do contador novo no `jsonb_build_object`. Se o diff mostrar qualquer outra divergência, corrija antes de prosseguir (não é um comando que precisa produzir output vazio, é uma ferramenta de revisão visual).

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/508_cleanup_transactional_send_log.sql
git commit -m "$(cat <<'EOF'
feat(admin): retencao de 90 dias pra transactional_send_log

Acrescenta um bloco de purge ungated (mesmo padrao de rate_limit_counters,
nao dos outros 10 blocos gateados por org) em cleanup_old_data(). Corpo
inteiro da funcao colado da versao viva (migration 427) -- mesma
disciplina ja documentada no CLAUDE.md pra CREATE OR REPLACE FUNCTION.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 9: Componentes de frontend novos

**Files:**
- Create: `src/features/admin/components/TransactionalSendHealthSection.tsx`
- Create: `src/features/admin/components/TransactionalSendLogModal.tsx`

Este projeto não tem teste de componente — verificação é `pnpm build` limpo (conferência visual acontece na Tarefa 11).

- [ ] **Step 1: Confirmar os imports reais disponíveis**

```bash
cd c:\Users\santo\Documents\Github\diz-para
ls src/shared/ui/dialog.tsx src/shared/ui/custom-select.tsx src/shared/ui/button.tsx
```
Esperado: os 3 arquivos existem (já usados em `TransferMemberDialog.tsx`, `AdminAudit.tsx` desta mesma sessão).

- [ ] **Step 2: Criar `TransactionalSendLogModal.tsx`**

Crie `src/features/admin/components/TransactionalSendLogModal.tsx`:

```tsx
// Modal de detalhe do card "Transacional"/"Automação" de AdminSystem.tsx --
// lista paginada/filtrável de transactional_send_log (migration 506), mesmo
// padrão de paginação já usado em AdminAudit.tsx contra admin_audit_log
// (leitura direta da tabela via RLS, não RPC dedicada -- transactional_send_log
// já tem GRANT SELECT TO authenticated protegido por is_platform_admin() na
// policy, exatamente como admin_audit_log).
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CircleNotch, Warning } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { CustomSelect } from '@/shared/ui/custom-select'
import { Button } from '@/shared/ui/button'

const PAGE_SIZE = 50

interface SendLogRow {
  id: string
  send_type: string
  org_id: string | null
  recipient: string | null
  status: 'sent' | 'failed'
  error_message: string | null
  created_at: string
}

interface Props {
  channel: 'email' | 'whatsapp'
  onClose: () => void
}

export function TransactionalSendLogModal({ channel, onClose }: Props) {
  const [statusFilter, setStatusFilter] = useState<'all' | 'sent' | 'failed'>('all')
  const [limit, setLimit] = useState(PAGE_SIZE)

  useEffect(() => { setLimit(PAGE_SIZE) }, [statusFilter])

  const { data: queryResult, isLoading, isFetching } = useQuery<{ logs: SendLogRow[]; total: number }>({
    queryKey: ['admin-transactional-send-log', channel, statusFilter, limit],
    queryFn: async () => {
      let q = supabase.from('transactional_send_log')
        .select('id, send_type, org_id, recipient, status, error_message, created_at', { count: 'exact' })
        .eq('channel', channel)
        .order('created_at', { ascending: false })
        .limit(limit)
      if (statusFilter !== 'all') q = q.eq('status', statusFilter)
      const { data, error, count } = await q
      if (error) throw error
      return { logs: (data ?? []) as SendLogRow[], total: count ?? (data ?? []).length }
    },
    placeholderData: prev => prev,
  })
  const logs = queryResult?.logs ?? []
  const totalCount = queryResult?.total ?? 0

  const orgIds = [...new Set(logs.map(l => l.org_id).filter((x): x is string => !!x))]
  const { data: orgs = [] } = useQuery({
    queryKey: ['transactional-send-log-orgs', orgIds.join(',')],
    queryFn: async () => {
      if (orgIds.length === 0) return []
      const { data } = await supabase.from('organizations').select('id, name').in('id', orgIds)
      return (data ?? []) as { id: string; name: string }[]
    },
    enabled: orgIds.length > 0,
  })
  const orgMap = new Map(orgs.map(o => [o.id, o.name]))

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-3xl max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Envios {channel === 'email' ? 'de e-mail' : 'de WhatsApp'} transacionais</DialogTitle>
        </DialogHeader>

        <div className="flex items-center gap-2 mb-3">
          <CustomSelect
            value={statusFilter}
            onValueChange={(v) => setStatusFilter(v as 'all' | 'sent' | 'failed')}
            options={[
              { value: 'all', label: 'Todos os status' },
              { value: 'sent', label: 'Enviados' },
              { value: 'failed', label: 'Falharam' },
            ]}
          />
        </div>

        {isLoading ? (
          <div className="py-10 flex justify-center"><CircleNotch size={20} className="animate-spin text-muted-foreground/50" /></div>
        ) : logs.length === 0 ? (
          <div className="py-8 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
            <Warning size={20} className="text-amber-500" />
            Nenhum envio encontrado.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted-foreground border-b">
                  <th className="py-1.5 pr-2">Quando</th>
                  <th className="py-1.5 pr-2">Tipo</th>
                  <th className="py-1.5 pr-2">Organização</th>
                  <th className="py-1.5 pr-2">Destinatário</th>
                  <th className="py-1.5 pr-2">Status</th>
                  <th className="py-1.5">Motivo</th>
                </tr>
              </thead>
              <tbody>
                {logs.map(l => (
                  <tr key={l.id} className="border-b border-border/50">
                    <td className="py-1.5 pr-2 whitespace-nowrap">{new Date(l.created_at).toLocaleString('pt-BR')}</td>
                    <td className="py-1.5 pr-2">{l.send_type}</td>
                    <td className="py-1.5 pr-2 truncate max-w-[140px]">{l.org_id ? (orgMap.get(l.org_id) ?? l.org_id) : '—'}</td>
                    <td className="py-1.5 pr-2 truncate max-w-[160px]">{l.recipient ?? '—'}</td>
                    <td className="py-1.5 pr-2">
                      {l.status === 'sent' ? (
                        <span className="text-green-600">Enviado</span>
                      ) : (
                        <span className="text-red-500">Falhou</span>
                      )}
                    </td>
                    <td className="py-1.5 text-muted-foreground truncate max-w-[200px]">{l.error_message ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {logs.length < totalCount && (
          <div className="flex justify-center pt-3">
            <Button variant="outline" size="sm" disabled={isFetching} onClick={() => setLimit(l => l + PAGE_SIZE)}>
              {isFetching ? <CircleNotch size={14} className="animate-spin" /> : null}
              Carregar {PAGE_SIZE} mais ({logs.length} de {totalCount})
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
```

- [ ] **Step 3: Criar `TransactionalSendHealthSection.tsx`**

Crie `src/features/admin/components/TransactionalSendHealthSection.tsx`:

```tsx
// Card 24h/7d clicável, reusado pros dois canais (email/whatsapp) --
// mesmo layout já usado em EmailHealthSection (AdminSystem.tsx), só
// parametrizado e com onClick abrindo o modal de detalhe.
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CircleNotch, Warning } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { TransactionalSendLogModal } from './TransactionalSendLogModal'

const REFETCH_INTERVAL_MS = 30_000

// Contrato exato de admin_transactional_health() (migration 507).
interface TransactionalHealth {
  sent_24h: number
  failed_24h: number
  sent_7d: number
  failed_7d: number
}

function successRate(sent: number, failed: number): string {
  const total = sent + failed
  if (total === 0) return '—'
  return `${((sent / total) * 100).toFixed(1)}%`
}

interface Props {
  channel: 'email' | 'whatsapp'
}

export function TransactionalSendHealthSection({ channel }: Props) {
  const [modalOpen, setModalOpen] = useState(false)

  const { data, isLoading, isError } = useQuery<TransactionalHealth | null>({
    queryKey: ['admin-transactional-health', channel],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_transactional_health' as never, { p_channel: channel } as never)
      if (error) throw error
      const row = Array.isArray(data) ? data[0] : data
      return (row ?? null) as TransactionalHealth | null
    },
    refetchInterval: REFETCH_INTERVAL_MS,
  })

  if (isLoading) {
    return <div className="py-6 flex justify-center"><CircleNotch size={18} className="animate-spin text-muted-foreground/50" /></div>
  }
  if (isError || !data) {
    return (
      <div className="py-6 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
        <Warning size={18} className="text-amber-500" />
        Não foi possível carregar o envio transacional.
      </div>
    )
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setModalOpen(true)}
        className="grid grid-cols-2 gap-3 w-full text-left cursor-pointer hover:opacity-80 transition-opacity"
      >
        <div className="rounded-xl border p-3">
          <p className="text-[11px] text-muted-foreground uppercase tracking-wide">Últimas 24h</p>
          <p className="text-xl font-bold">{successRate(data.sent_24h, data.failed_24h)}</p>
          <p className="text-xs text-muted-foreground">{data.sent_24h} enviados · {data.failed_24h} falharam</p>
        </div>
        <div className="rounded-xl border p-3">
          <p className="text-[11px] text-muted-foreground uppercase tracking-wide">Últimos 7 dias</p>
          <p className="text-xl font-bold">{successRate(data.sent_7d, data.failed_7d)}</p>
          <p className="text-xs text-muted-foreground">{data.sent_7d} enviados · {data.failed_7d} falharam</p>
        </div>
      </button>
      {modalOpen && <TransactionalSendLogModal channel={channel} onClose={() => setModalOpen(false)} />}
    </>
  )
}
```

- [ ] **Step 4: Verificar com `pnpm build`**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```
Esperado: limpo. Os dois componentes ainda não são importados em lugar nenhum (Tarefa 10 faz isso) — `tsc -b` type-checa mesmo assim, mas não vai gerar chunk próprio ainda.

- [ ] **Step 5: Commit**

```bash
git add src/features/admin/components/TransactionalSendHealthSection.tsx src/features/admin/components/TransactionalSendLogModal.tsx
git commit -m "$(cat <<'EOF'
feat(admin): componentes de card + modal de envios transacionais

TransactionalSendHealthSection (parametrizado por canal, reusado pros
dois) + TransactionalSendLogModal (paginacao/filtro, mesmo padrao de
AdminAudit.tsx contra admin_audit_log -- leitura direta via RLS, sem
RPC de leitura paginada dedicada).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 10: Ligar os componentes em `AdminSystem.tsx`

**Files:**
- Modify: `src/features/admin/AdminSystem.tsx`

**Restrição confirmada com o usuário (screenshot real da tela)**: `AdminSystem.tsx` só tem UMA linha em grid de 2 colunas (`SectionCard "E-mail"` pareado com `SectionCard "Banco / Backup"`, linhas 205-212). Esta tarefa **não pode** acrescentar um item nessa linha — o grid tem que continuar com exatamente 2 células. Os cards novos entram **dentro** dos `SectionCard` já existentes.

- [ ] **Step 1: Confirmar o estado real do arquivo**

```bash
cd c:\Users\santo\Documents\Github\diz-para
grep -n "SectionCard.*E-mail\|SectionCard.*WhatsApp\|EmailHealthSection\|WhatsAppHealthGrid" src/features/admin/AdminSystem.tsx
```
Esperado: `SectionCard "WhatsApp"` por volta da linha 185, `SectionCard "E-mail"` por volta da 206. Ajuste os passos abaixo se os números divergirem.

- [ ] **Step 2: Adicionar o import**

No topo do arquivo, junto dos outros imports de `@/features/admin/components/`:

```tsx
import { TransactionalSendHealthSection } from '@/features/admin/components/TransactionalSendHealthSection'
```

- [ ] **Step 3: WhatsApp — acrescentar o bloco de automação dentro do `SectionCard` já existente**

Localize (por volta das linhas 185-187):

```tsx
      <SectionCard icon={<WhatsappLogo size={16} weight="fill" className="text-green-500" />} title="WhatsApp">
        <WhatsAppHealthGrid />
      </SectionCard>
```

Substitua por:

```tsx
      <SectionCard icon={<WhatsappLogo size={16} weight="fill" className="text-green-500" />} title="WhatsApp">
        <div className="space-y-4">
          <WhatsAppHealthGrid />
          <div>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Automação (Gatilhos/Fluxos)</p>
            <TransactionalSendHealthSection channel="whatsapp" />
          </div>
        </div>
      </SectionCard>
```

- [ ] **Step 4: E-mail — acrescentar o bloco transacional dentro do `SectionCard` já existente, sem tocar no grid**

Localize (por volta das linhas 205-212):

```tsx
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <SectionCard icon={<EnvelopeSimple size={16} className="text-cyan-500" />} title="E-mail">
          <EmailHealthSection />
        </SectionCard>
        <SectionCard icon={<HardDrives size={16} className="text-violet-500" />} title="Banco / Backup">
          <BackupSection />
        </SectionCard>
      </div>
```

Substitua por (o grid continua com exatamente 2 células — só o conteúdo interno do card "E-mail" cresce):

```tsx
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <SectionCard icon={<EnvelopeSimple size={16} className="text-cyan-500" />} title="E-mail">
          <div className="space-y-4">
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Campanha</p>
              <EmailHealthSection />
            </div>
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Transacional</p>
              <TransactionalSendHealthSection channel="email" />
            </div>
          </div>
        </SectionCard>
        <SectionCard icon={<HardDrives size={16} className="text-violet-500" />} title="Banco / Backup">
          <BackupSection />
        </SectionCard>
      </div>
```

- [ ] **Step 5: Verificar com `pnpm build`**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```
Esperado: limpo.

- [ ] **Step 6: Commit**

```bash
git add src/features/admin/AdminSystem.tsx
git commit -m "$(cat <<'EOF'
feat(admin): liga os cards de envio transacional em /admin/sistema

Card "E-mail" cresce por dentro (Campanha + Transacional lado a lado) sem
tocar no grid de 2 colunas que pareia com "Banco / Backup" -- restricao
confirmada com o usuario via screenshot real da tela. Card "WhatsApp"
ganha o bloco de automacao dentro da mesma secao que ja continha o grid
de conexao por instancia.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 11: Aplicar em produção + teste ponta a ponta + deploy

**Files:** nenhum arquivo novo — só deploy e verificação.

- [ ] **Step 1: Parar aqui e pedir confirmação explícita do usuário**

Esta tarefa aplica 3 migrations em produção, publica 4 Edge Functions alteradas + 1 arquivo `_shared/` novo, faz mutações reais (mesmo que só em org de teste descartável). **Não prossiga sem um "pode" explícito nesta conversa.**

- [ ] **Step 2: Aplicar as 3 migrations em sequência, cada uma com dry-run antes**

Ordem: 506 → 507 → 508. Dry-run de cada uma:
```bash
(echo "BEGIN;"; cat NNN_nome.sql; echo "ROLLBACK;") | docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres
```
Confirme sem erro, terminando em `ROLLBACK`. Preste atenção especial no dry-run da 508 (`cleanup_old_data()`) — rode a função de verdade dentro da mesma transação de teste (`SELECT cleanup_old_data();`) e confirme que o `jsonb` de retorno inclui a chave `transactional_send_log` com um número (mesmo que 0), e que nenhuma das outras chaves sumiu.

Depois de confirmado, aplique as 3 de verdade (sem `BEGIN`/`ROLLBACK`):
```bash
cat /root/506_transactional_send_log.sql | docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres
cat /root/507_admin_transactional_health.sql | docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres
cat /root/508_cleanup_transactional_send_log.sql | docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres
```

- [ ] **Step 3: Verificar grants ao vivo**

```sql
SELECT
  has_function_privilege('public', 'public.admin_transactional_health(text)', 'EXECUTE') AS pub,
  has_function_privilege('anon', 'public.admin_transactional_health(text)', 'EXECUTE') AS anon,
  has_function_privilege('authenticated', 'public.admin_transactional_health(text)', 'EXECUTE') AS auth;
-- Esperado: f, f, t

SELECT
  has_table_privilege('public', 'public.transactional_send_log', 'SELECT') AS pub,
  has_table_privilege('anon', 'public.transactional_send_log', 'SELECT') AS anon,
  has_table_privilege('authenticated', 'public.transactional_send_log', 'SELECT') AS auth,
  has_table_privilege('service_role', 'public.transactional_send_log', 'INSERT') AS svc_insert;
-- Esperado: f, f, t, t
```

Chame a RPC nova de verdade (não só verificação de grants — este projeto já teve uma RPC que passou por 2 revisões completas e só quebrou no primeiro uso real):
```sql
SELECT * FROM admin_transactional_health('email');
SELECT * FROM admin_transactional_health('whatsapp');
```
Esperado: 4 colunas (`sent_24h, failed_24h, sent_7d, failed_7d`), todas 0 nesse momento (ainda não passou nenhum envio pelo código instrumentado em produção).

- [ ] **Step 4: Deploy das 4 Edge Functions + `_shared/log-transactional-send.ts`**

Siga `docs/runbooks/deploy-backend-vps.md`. **Confirme antes de subir**: `_shared/log-transactional-send.ts` precisa estar presente no servidor ANTES de reiniciar o container — os 4 `index.ts` novos importam esse módulo, e subir só os `index.ts` sem o `_shared/` novo derruba as 4 funções com `worker boot error` (mesma armadilha real já documentada no CLAUDE.md, aconteceu nesta mesma sessão com `_shared/permissions.ts`).

Ordem: (1) backup de cada arquivo atual no servidor (`.bak_<timestamp>`); (2) subir `_shared/log-transactional-send.ts` (arquivo novo, sem backup necessário); (3) subir os 4 `index.ts` (`send-transactional-email`, `invite-member`, `trigger-processor`, `flow-processor`); (4) `docker compose ... restart functions` (os 3 `-f`, nunca o stack inteiro); (5) boot-health-check nas 4:
```bash
for fn in send-transactional-email invite-member trigger-processor flow-processor; do
  curl -s -o /dev/null -w "$fn -> %{http_code}\n" -X POST https://api.dizpara.com/functions/v1/$fn -H "Content-Type: application/json" -d "{}"
done
```
Esperado: nenhum 500. `send-transactional-email` espera 403 (token interno ausente); `invite-member` espera 401 (sem Authorization); `trigger-processor`/`flow-processor` são crons internos — confirme o código esperado real olhando como cada uma trata request sem auth antes de comparar (não assuma 401 pras 4 sem checar, cada uma valida diferente).

Capture um baseline de saúde de TODAS as Edge Functions que importam qualquer módulo `_shared/` tocado nesta tarefa **antes** de reiniciar (mesma disciplina já usada com sucesso nesta sessão pro incidente do `_shared/permissions.ts`), e recompare depois do restart.

- [ ] **Step 5: Teste funcional real de ponta a ponta**

Crie 1 org de teste descartável (nunca org de cliente real):
```json
{"action": "create_user_org", "payload": {"email": "teste-observabilidade@dizpara-test.local", "password": "SenhaForte#Teste1", "user_name": "Teste Observabilidade", "org_name": "Org Teste Observabilidade", "plan": "inicial"}}
```

Gere um envio de e-mail transacional real chamando `send-transactional-email` diretamente com o `X-Internal-Token` (não é chamável por usuário comum — precisa do token interno; confirme o valor real do secret `INTERNAL_FUNCTION_TOKEN` antes, nunca hardcode/logue esse valor em texto):
```bash
curl -s -X POST https://api.dizpara.com/functions/v1/send-transactional-email \
  -H "Content-Type: application/json" -H "X-Internal-Token: <valor real>" \
  -d '{"type":"account_reactivated","org_id":"<org_id da org de teste>"}'
```

Confirme no banco:
```sql
SELECT channel, send_type, org_id, recipient, status, created_at
FROM transactional_send_log
WHERE org_id = '<org_id da org de teste>'
ORDER BY created_at DESC;
```
Esperado: 1 linha, `channel='email'`, `send_type='account_reactivated'`, `status='sent'`.

Chame `admin_transactional_health('email')` de novo e confirme que `sent_24h` aumentou em 1 em relação ao Step 3.

Abra `/admin/sistema` no navegador (login superadmin — credenciais em `Acessos/DizPara.md`), confirme visualmente: o card "E-mail" mostra os blocos "Campanha" e "Transacional" lado a lado; clique no bloco "Transacional" e confirme que o modal abre com a linha do teste; confirme que "Banco / Backup" continua no lugar de sempre, sem desalinhamento.

- [ ] **Step 6: Limpar a org de teste**

```json
{"action": "delete_org", "payload": {"org_id": "<org_id>", "confirm_name": "Org Teste Observabilidade"}}
```
Confirme zero resíduo em `organizations`/`profiles`/`auth.users`/`transactional_send_log` (a linha de log fica órfã com `org_id = NULL` por `ON DELETE SET NULL` — isso é esperado e correto, não é um resíduo a limpar; confirme só que a linha continua existindo com `org_id IS NULL`, provando que o `ON DELETE SET NULL` funciona como projetado).

- [ ] **Step 7: Deploy do frontend, verificado por conteúdo**

Confirme `git push origin main` feito. Dispare o deploy conforme `docs/runbooks/deploy-frontend-easypanel.md`. Ache o chunk real onde os blocos novos estariam (dentro do bundle onde `AdminSystem` é carregado — confirme o nome do chunk real, não assuma), `fetch()` esse chunk e confirme uma string literal nova, por exemplo `"Automação (Gatilhos/Fluxos)"` — nunca só o hash do `index-*.js` principal.

- [ ] **Step 8: Commit final**

```bash
git add docs/superpowers/plans/2026-09-17-observabilidade-envios-transacionais-plan.md
git commit -m "$(cat <<'EOF'
docs: marca a observabilidade de envios transacionais como concluida

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
git push origin main
```

(Marque todos os checkboxes deste plano como `- [x]` antes de commitar.)

---

## Self-Review (feito pelo autor do plano, não uma tarefa a executar)

- **Cobertura da spec**: as 5 decisões de escopo da spec (e-mail via endpoint central + 3 gatilhos SQL, GoTrue fora de escopo, WhatsApp sucesso+falha, retenção 90 dias, UI clicável) têm tarefa correspondente (4, 4, 6+7, 8, 9+10). A correção de layout (não tocar no grid de 2 colunas) está na Tarefa 10.
- **Sem placeholders**: todo bloco de código é completo, sem "TODO"/"adicione validação"/trechos resumidos — inclusive a migration 508, que colou o corpo inteiro de `cleanup_old_data()`.
- **Consistência de tipos**: `LogTransactionalSendParams` (Task 3) é usado identicamente nas Tasks 4-7 (`channel`, `sendType`, `orgId`, `recipient`, `status`, `errorMessage`, `metadata` — mesmos nomes em todo lugar). `TransactionalHealth` (Task 9, frontend) bate com o `RETURNS TABLE` de `admin_transactional_health` (Task 2). `SendLogRow` (Task 9) bate com as colunas reais de `transactional_send_log` (Task 1).
- **Ponto de atenção pra quem executar**: os números de linha citados (`send-transactional-email` ~333-360, `invite-member` ~31-49/~292-297, `trigger-processor` ~736-891, `flow-processor` ~1004-1044, `AdminSystem.tsx` ~185-212) foram confirmados por leitura direta nesta sessão, mas cada tarefa já tem um Step 1 de `grep`/confirmação antes de editar — sempre confie no arquivo real, não nos números deste texto, se algo mudou entre a escrita do plano e a execução.
