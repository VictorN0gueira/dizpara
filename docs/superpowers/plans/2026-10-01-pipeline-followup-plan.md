# Follow-up configurável por estágio Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Permitir que o dono da conta configure, por estágio de pipeline, um follow-up automático (imediato ao entrar no estágio, ou por inatividade com recorrência) via e-mail ou WhatsApp (oficial ou não-oficial), com um limite de plano próprio (regras ativas + volume mensal), sem mexer no motor de automações clássico.

**Architecture:** Migration 552 cria as 2 tabelas (`pipeline_followup_rules`, `pipeline_followup_schedule`) + RLS + trigger de limite de regras ativas; migration 553 estende `plan_resource_limit()` com 2 chaves novas; migration 554 cria o cron SQL que varre agendamentos vencidos e dispara `pg_net.http_post` pro `trigger-processor`. No `trigger-processor`, 2 módulos novos puros (`pipeline-followup-schedule.ts`, testáveis em isolamento) + um módulo de handlers (`pipeline-followup-handlers.ts`, com fakes) são fiados em 2 pontos novos do dispatch de `index.ts`: um hook incondicional em `lead_status_changed` (cria/cancela agendamento, ou manda na hora) e um handler novo pro evento interno `pipeline_followup_due` (disparado só pelo cron, processa um agendamento vencido). As duas rotas de envio reusam as funções `actionSendEmail`/`actionSendWhatsApp` que já existem no mesmo arquivo — nunca duplicam SMTP, guard de WhatsApp, ou template Meta. Frontend: seção "Follow-up automático" dentro do editor de um estágio em `PipelineStagesSheet.tsx` (não em Configurações — é por coluna, não é feature de conta).

**Tech Stack:** Deno Edge Functions (Supabase self-hosted), PostgreSQL (RLS, RPCs `SECURITY DEFINER`, `pg_cron`, `pg_net`), React 18 + Vite + TanStack Query, Vitest, `deno test`.

**Spec:** [`docs/superpowers/specs/2026-10-01-pipeline-followup-design.md`](../specs/2026-10-01-pipeline-followup-design.md)

## Global Constraints

- Comentários em português explicando o PORQUÊ; cross-referenciar migration/arquivo quando relevante.
- Conventional Commits em português. Todo commit com **pathspec explícito** e conferido com `git show --stat HEAD` logo em seguida.
- Toda migration: dry-run `BEGIN;`/`ROLLBACK;` via SSH **antes** de aplicar de verdade (credenciais em `Acessos/Servidor VPS.md`; conectar como `-U supabase_admin`, NÃO `-U postgres` — `ai_usage_log`/outras tabelas são de `supabase_admin`, achado real da sessão do Plano 2).
- Todo `REVOKE` de função/tabela nomeia as três roles: `PUBLIC, anon, authenticated` — confirmado com `has_function_privilege`/`has_table_privilege` pras três.
- `plan_resource_limit()` é um CASE único gigante (9 branches hoje) — **Task 2 cola o CASE INTEIRO** lido ao vivo antes de editar, nunca só as 2 chaves novas (histórico de perda de recurso nas migrations 230/417, documentado no CLAUDE.md).
- Frontend: checar tipos com `pnpm exec tsc -b` (intermediário) e `pnpm build` (gate final). **Nunca** `npx tsc --noEmit -p .`.
- Edge Functions: `deno check` comparado contra baseline do mesmo arquivo (só erro NOVO importa).
- Testes ao vivo **só** na org "DizPara Admin" (`1ebf2337-4e4e-4180-839b-3da2a7218f77`).
- `$SCRATCH` = diretório temporário da sessão de execução (scratchpad), fora do repo.

**Fatos verificados ao vivo no código que este plano assume (não repetir a investigação):**
- `fire_lead_status_changed()` (definição viva na migration 380) dispara em TODO `UPDATE OF status` (gatilho de coluna, sem `WHEN`), com o guard `old != new` DENTRO da função; faz `net.http_post` pro `trigger-processor` com `{event:'lead_status_changed', lead_id, org_id, old_status, new_status}`. Este plano NÃO toca nesta função — o hook novo vive inteiramente do lado Deno.
- `trigger-processor/index.ts` (`Deno.serve`, linha ~119) NÃO tem nenhum handler incondicional por tipo de evento hoje — tudo passa por `processEventTriggersSafe`→`processEventTriggers`, que só age se existir uma linha configurada em `triggers` pro `event_type`. O ponto de injeção pro hook novo é logo após `if (eventType && lead_id && org_id) {` (linha ~270), ANTES de chamar `processEventTriggersSafe`.
- `actionSendEmail(supabase, trigger, lead)` (`index.ts:1086-1162`) já existe e faz TUDO que o envio por e-mail precisa (resolve `email_configs` por `trigger.action_payload.email_config_id`, busca senha SMTP via RPC `get_smtp_password`, guard SSRF `isUnsafeSmtpHost`, `interpolateVars`, `nodemailer`). Não está exportada — como o código novo deste plano também vive em `index.ts` (ou em módulos importados por ele), chama a função local diretamente, sem duplicar nada.
- `interpolateVars(template, lead, escapeHtml=false)` (`index.ts`) suporta `{nome} {email} {telefone} {cidade} {empresa} {status} {score} {tags} {data} {hora}`.
- `plan_resource_limit(p_plan text, p_resource text) RETURNS integer` (definição viva na migration 524) tem 9 branches `WHEN p_resource = '...'` hoje: `email_configs`, `whatsapp_instances`, `flow_automations`, `triggers`, `radar_monitors`, `campaign_schedules`, `whatsapp_templates`, `whatsapp_official_instances`, `official_automations`.

**Assumido mas NÃO confirmado ao vivo nesta investigação (confirmar na Task 8, ler a definição viva antes de usar):**
- `actionSendWhatsApp(supabase, trigger, lead)` — assumido com a MESMA assinatura de `actionSendEmail` (par sibling no mesmo dispatch de ações). Se a assinatura real divergir, é um ajuste pontual na Task 8, não uma mudança de arquitetura.
- Os tipos `Trigger`/`Lead` já existem em `index.ts` — a Task 8 usa um objeto `Trigger`-shaped sintético (só os campos que `actionSendEmail`/`actionSendWhatsApp` realmente leem) em vez de forçar uma linha real na tabela `triggers`.

**Comandos de teste:**
- Deno, um arquivo: `deno test --config supabase/functions/deno.json --no-check --allow-env <arquivo>.test.ts`
- Deno, suíte inteira: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions`
- Vitest, um arquivo: `pnpm vitest run <arquivo>`

**Mapa de arquivos:**

| Arquivo | Responsabilidade |
|---|---|
| `supabase/migrations/552_pipeline_followup_schema.sql` | tabelas, RLS, grants, trigger de limite de regras ativas |
| `supabase/migrations/553_pipeline_followup_plan_limits.sql` | `plan_resource_limit()` com 2 chaves novas |
| `supabase/migrations/554_pipeline_followup_cron.sql` | função SQL de varredura + registro do cron |
| `supabase/functions/trigger-processor/pipeline-followup-schema.ts` (+test) | tipos, constantes, `isStageEligibleForFollowup` |
| `supabase/functions/trigger-processor/pipeline-followup-schedule.ts` (+test) | `computeNextSchedule` (puro) |
| `supabase/functions/trigger-processor/pipeline-followup-handlers.ts` (+test, +fakes) | `onLeadStatusChanged`, `processFollowupDue` |
| `supabase/functions/trigger-processor/index.ts` | fiação dos 2 novos branches de evento |
| `src/shared/types/database.ts` | `DbPipelineFollowupRule`, `DbPipelineFollowupSchedule` |
| `src/features/pipeline/components/pipelineFollowupRules.ts` (+test) | helpers puros da UI |
| `src/features/pipeline/hooks/usePipelineFollowupRules.ts` | queries/mutations |
| `src/features/pipeline/components/PipelineFollowupRuleForm.tsx` (+test) | formulário de regra |
| `src/features/pipeline/components/PipelineStagesSheet.tsx` | monta a seção ao editar um estágio |
| `docs/ARQUITETURA.md`, `README.md` | documentação |

## Review Focus

- **Regra `inactivity` com `repeat_interval_hours` menor que o tempo de execução do próprio cron** (ex. 0 ou negativo) — `computeNextSchedule` precisa rejeitar/normalizar, senão um agendamento reagenda pra "agora mesmo" e vira um loop de envio a cada rodada do cron.
- **Lead excluído (soft ou hard delete) entre o agendamento e o cron rodar** — `processFollowupDue` precisa tratar "lead não encontrado" como cancelamento silencioso, nunca como erro que trava a fila inteira do cron.
- **Duas regras ativas pro MESMO estágio com o MESMO `trigger_type`** — a spec não proíbe isso explicitamente; um lead que entra no estágio dispararia os DOIS follow-ups (2 agendamentos ou 2 envios imediatos). Precisa de uma UNIQUE constraint OU documentar que é permitido de propósito (decisão: permitido, mas com teste explícito provando que os dois disparam independentemente — nenhum comportamento surpresa silencioso).
- **Org sem nenhuma conexão WhatsApp/e-mail configurada quando uma regra `channel_type` aponta pra uma config que foi excluída depois** (`email_config_id`/`instance_id` apontando pra uma linha que não existe mais) — precisa falhar como cancelamento registrado (log), nunca como exceção não tratada que derruba o cron inteiro.
- **Volume mensal contado errado na virada do mês** (`last_sent_at >= início_do_mês_corrente` calculado no fuso errado) — mesmo cuidado de fuso horário já documentado no projeto pra `nowSaoPauloIso`/`America/Sao_Paulo`.

---

### Task 1: Migration 552 — schema, RLS, limite de regras ativas

**Files:**
- Create: `supabase/migrations/552_pipeline_followup_schema.sql`
- Test (temporário, fora do repo): `$SCRATCH/verify_552.sql`

**Interfaces:**
- Produces: tabelas `public.pipeline_followup_rules` (colunas: `id, org_id, status, trigger_type, delay_hours, repeat_interval_hours, max_attempts, channel_type, email_config_id, instance_id, message_body, whatsapp_template_id, is_active, created_at, updated_at`) e `public.pipeline_followup_schedule` (`id, org_id, lead_id, rule_id, scheduled_for, attempts_sent, status, last_sent_at, created_at`); trigger `enforce_pipeline_followup_rules_limit`.

- [ ] **Step 1: Escrever o script de verificação**

Salve em `$SCRATCH/verify_552.sql`:

```sql
\echo '--- 1. colunas de pipeline_followup_rules (esperado: 16 linhas)'
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'pipeline_followup_rules'
ORDER BY ordinal_position;

\echo '--- 2. CHECKs de trigger_type/channel_type (esperado: 2 linhas)'
SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint WHERE conrelid = 'public.pipeline_followup_rules'::regclass AND contype = 'c'
ORDER BY conname;

\echo '--- 3. RLS ligada + policy FOR ALL nas 2 tabelas (esperado: 2 linhas, t/ALL)'
SELECT c.relname, c.relrowsecurity, p.cmd
FROM pg_class c JOIN pg_policies p ON p.schemaname='public' AND p.tablename=c.relname
WHERE c.relname IN ('pipeline_followup_rules', 'pipeline_followup_schedule');

\echo '--- 4. privilégios (esperado: public f/f, anon f/f, authenticated t/t, service_role t/t, nas 2 tabelas)'
SELECT t.relname AS tabela, r AS role,
  has_table_privilege(r, 'public.' || t.relname, 'SELECT') AS sel,
  has_table_privilege(r, 'public.' || t.relname, 'INSERT') AS ins
FROM unnest(ARRAY['pipeline_followup_rules', 'pipeline_followup_schedule']) AS t(relname)
CROSS JOIN unnest(ARRAY['public', 'anon', 'authenticated', 'service_role']) AS r;

\echo '--- 5. limite de regras ativas barra a 4a regra pro plano inicial (esperado: NOTICE OK)'
DO $$
BEGIN
  INSERT INTO public.pipeline_followup_rules (org_id, status, trigger_type, channel_type, message_body, is_active)
  SELECT '1ebf2337-4e4e-4180-839b-3da2a7218f77', 'novo', 'immediate', 'email', 'teste', true
  FROM generate_series(1, 20);
  RAISE NOTICE 'FALHOU: limite de regras ativas não barrou';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'OK: limite de regras ativas barrou (%)', SQLERRM;
END $$;

\echo '--- 6. trigger_type inválido é rejeitado (esperado: NOTICE OK)'
DO $$
BEGIN
  INSERT INTO public.pipeline_followup_rules (org_id, status, trigger_type, channel_type, message_body)
  VALUES ('1ebf2337-4e4e-4180-839b-3da2a7218f77', 'novo', 'bogus', 'email', 'teste');
  RAISE NOTICE 'FALHOU: trigger_type inválido não foi rejeitado';
EXCEPTION WHEN check_violation THEN
  RAISE NOTICE 'OK: trigger_type inválido rejeitado';
END $$;
```

- [ ] **Step 2: Rodar a verificação SEM a migration (tem que falhar)**

```bash
(echo "BEGIN;"; cat /root/verify_552.sql; echo "ROLLBACK;") | docker exec -i dizpara_supabase-db-1 psql -U supabase_admin -d postgres
```

Expected: FAIL — consulta 1 volta `(0 rows)`; demais dão `ERROR: relation "pipeline_followup_rules" does not exist` ou abortam.

- [ ] **Step 3: Escrever a migration**

Crie `supabase/migrations/552_pipeline_followup_schema.sql`:

```sql
-- Migration 552: Follow-up configurável por estágio do pipeline (Plano 3/3).
-- Ver docs/superpowers/specs/2026-10-01-pipeline-followup-design.md.
--
-- 2 tabelas: a regra que o usuário configura (1 por estágio+canal) e o
-- agendamento por lead (criado quando o lead entra num estágio com regra
-- 'inactivity'; o caminho 'immediate' NÃO cria agendamento pendente --
-- insere direto com status='sent', só pra contar no teto de volume/mês,
-- ver Task 5/comentário em pipeline-followup-handlers.ts).
CREATE TABLE IF NOT EXISTS public.pipeline_followup_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  -- Slug do estágio (sistema ou customizado) -- mesmo padrão de
  -- ai_pipeline_stage_rules.status (migration 550): NÃO é FK física,
  -- porque estágio de sistema pode não ter linha em pipeline_stages.
  status text NOT NULL CHECK (status ~ '^[a-z0-9_]{1,40}$'),
  trigger_type text NOT NULL CHECK (trigger_type IN ('immediate', 'inactivity')),
  delay_hours integer CHECK (delay_hours IS NULL OR delay_hours > 0),
  repeat_interval_hours integer CHECK (repeat_interval_hours IS NULL OR repeat_interval_hours > 0),
  max_attempts integer NOT NULL DEFAULT 1 CHECK (max_attempts >= 1),
  channel_type text NOT NULL CHECK (channel_type IN ('email', 'whatsapp')),
  email_config_id uuid REFERENCES public.email_configs(id) ON DELETE SET NULL,
  instance_id uuid REFERENCES public.whatsapp_instances(id) ON DELETE SET NULL,
  message_body text NOT NULL CHECK (char_length(message_body) <= 2000),
  whatsapp_template_id uuid REFERENCES public.whatsapp_templates(id) ON DELETE SET NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- 'inactivity' exige delay_hours; 'immediate' não pode ter delay_hours
  -- nem repeat_interval_hours (não tem conceito de "repetir" -- é reativo
  -- a um evento que só acontece uma vez por entrada no estágio).
  CONSTRAINT pipeline_followup_rules_trigger_shape CHECK (
    (trigger_type = 'immediate' AND delay_hours IS NULL AND repeat_interval_hours IS NULL)
    OR
    (trigger_type = 'inactivity' AND delay_hours IS NOT NULL)
  ),
  CONSTRAINT pipeline_followup_rules_channel_shape CHECK (
    (channel_type = 'email' AND email_config_id IS NOT NULL AND instance_id IS NULL)
    OR
    (channel_type = 'whatsapp' AND instance_id IS NOT NULL AND email_config_id IS NULL)
  )
);

DROP TRIGGER IF EXISTS pipeline_followup_rules_updated_at ON public.pipeline_followup_rules;
CREATE TRIGGER pipeline_followup_rules_updated_at
  BEFORE UPDATE ON public.pipeline_followup_rules
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE INDEX IF NOT EXISTS idx_pipeline_followup_rules_org_status
  ON public.pipeline_followup_rules (org_id, status) WHERE is_active;

-- 1 linha por (lead, regra) com follow-up agendado ou já processado.
-- Caminho 'immediate': inserida já com status='sent' (ver comentário acima).
-- Caminho 'inactivity': inserida com status='pending', scheduled_for no
-- futuro; o cron (migration 554) processa.
CREATE TABLE IF NOT EXISTS public.pipeline_followup_schedule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  rule_id uuid NOT NULL REFERENCES public.pipeline_followup_rules(id) ON DELETE CASCADE,
  scheduled_for timestamptz NOT NULL,
  attempts_sent integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'cancelled', 'exhausted')),
  last_sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pipeline_followup_schedule_due
  ON public.pipeline_followup_schedule (scheduled_for) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_pipeline_followup_schedule_lead
  ON public.pipeline_followup_schedule (lead_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_pipeline_followup_schedule_volume
  ON public.pipeline_followup_schedule (org_id, last_sent_at) WHERE status = 'sent';

-- RLS: owner/admin pra tudo (mesmo recorte de ai_pipeline_stage_rules,
-- migration 550) -- a UI de follow-up só aparece pra eles, e as regras
-- mudam o que é enviado em nome da equipe inteira. O motor (cron +
-- trigger-processor) lê/escreve com service_role (bypassa RLS).
ALTER TABLE public.pipeline_followup_rules ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "pipeline_followup_rules_admin_only" ON public.pipeline_followup_rules;
CREATE POLICY "pipeline_followup_rules_admin_only" ON public.pipeline_followup_rules
  FOR ALL TO authenticated
  USING (org_id = public.my_org_id() AND public.my_org_role() IN ('owner', 'admin'))
  WITH CHECK (org_id = public.my_org_id() AND public.my_org_role() IN ('owner', 'admin'));

ALTER TABLE public.pipeline_followup_schedule ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "pipeline_followup_schedule_admin_read" ON public.pipeline_followup_schedule;
-- Só leitura pro cliente (histórico/depuração) -- toda escrita é do motor via service_role.
CREATE POLICY "pipeline_followup_schedule_admin_read" ON public.pipeline_followup_schedule
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id() AND public.my_org_role() IN ('owner', 'admin'));

REVOKE ALL ON TABLE public.pipeline_followup_rules FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pipeline_followup_rules TO authenticated;
GRANT ALL ON TABLE public.pipeline_followup_rules TO service_role;

REVOKE ALL ON TABLE public.pipeline_followup_schedule FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.pipeline_followup_schedule TO authenticated;
GRANT ALL ON TABLE public.pipeline_followup_schedule TO service_role;

-- Limite de plano (dimensão 1/2: quantidade de regras ATIVAS). Trigger de
-- banco, nunca só frontend (convenção do projeto) -- a 2a dimensão (volume
-- mensal) é enforçada no motor de envio, não aqui (ver Task 5).
CREATE OR REPLACE FUNCTION public.enforce_pipeline_followup_rules_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan text;
  v_limit integer;
  v_count integer;
BEGIN
  IF NEW.is_active IS DISTINCT FROM true THEN
    RETURN NEW;
  END IF;

  SELECT plan INTO v_plan FROM public.organizations WHERE id = NEW.org_id;
  v_limit := public.plan_resource_limit(v_plan, 'pipeline_followup_rules');

  -- FOR UPDATE na linha da org serializa INSERTs concorrentes da mesma org
  -- (lição do CLAUDE.md: FOR SHARE não serializa, já causou bug real --
  -- migrations 231/493). Trava a linha de organizations antes de contar.
  PERFORM 1 FROM public.organizations WHERE id = NEW.org_id FOR UPDATE;

  SELECT count(*) INTO v_count
  FROM public.pipeline_followup_rules
  WHERE org_id = NEW.org_id AND is_active = true AND id <> COALESCE(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid);

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'Limite de % regras de follow-up ativas atingido para o plano %', v_limit, v_plan
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_pipeline_followup_rules_limit ON public.pipeline_followup_rules;
CREATE TRIGGER trg_enforce_pipeline_followup_rules_limit
  BEFORE INSERT OR UPDATE OF is_active ON public.pipeline_followup_rules
  FOR EACH ROW EXECUTE FUNCTION public.enforce_pipeline_followup_rules_limit();
```

- [ ] **Step 4: Dry-run da migration + verificação (tem que passar)**

```bash
(echo "BEGIN;"; cat /root/552_pipeline_followup_schema.sql; cat /root/verify_552.sql; echo "ROLLBACK;") | docker exec -i dizpara_supabase-db-1 psql -U supabase_admin -d postgres
```

Expected: PASS — nenhum `ERROR` fora dos blocos `DO $$` esperados; consulta 1 com 16 linhas; consulta 2 com 2 constraints (`pipeline_followup_rules_channel_shape`, `pipeline_followup_rules_trigger_shape` — note que os CHECKs de formato/comprimento também aparecem, então pode ser mais de 2; confirme que os 2 CHECKs compostos estão lá); consulta 3 com 2 linhas `t | ALL` e `t | SELECT`; consulta 4 com `public f f`/`anon f f`/`authenticated t t` (schedule: `ins=f` pro authenticated, já que só tem GRANT SELECT) /`service_role t t`; consultas 5 e 6 com `NOTICE: OK: ...`. Nota: `plan_resource_limit(v_plan, 'pipeline_followup_rules')` na Task 1 ainda retorna `0` (chave não existe até a Task 2) — por isso a consulta 5 do verify (inserir 20 regras) tem que falhar já na 1ª linha; isso É o comportamento esperado neste ponto do plano (fail-closed por padrão, nunca mais permissivo antes da Task 2 rodar).

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/552_pipeline_followup_schema.sql
git commit -m "feat(db): schema do follow-up por estagio (migration 552)" -- supabase/migrations/552_pipeline_followup_schema.sql
git show --stat HEAD
```

---

### Task 2: Migration 553 — `plan_resource_limit()` com 2 chaves novas

**Files:**
- Create: `supabase/migrations/553_pipeline_followup_plan_limits.sql`
- Test: `$SCRATCH/verify_553.sql`

**Interfaces:**
- Consumes: nada de tasks anteriores diretamente, mas DEPENDE da Task 1 já ter sido aplicada (testa `pipeline_followup_rules`).
- Produces: `plan_resource_limit(plan, 'pipeline_followup_rules')` e `plan_resource_limit(plan, 'pipeline_followup_volume_monthly')` retornando inteiros por plano.

- [ ] **Step 1: Ler a definição VIVA antes de escrever a migration**

No servidor, ANTES de escrever o arquivo:

```bash
echo "SELECT pg_get_functiondef('public.plan_resource_limit(text,text)'::regprocedure);" | docker exec -i dizpara_supabase-db-1 psql -U supabase_admin -d postgres -x
```

Expected: a função viva com os 9 branches já conhecidos (`email_configs`, `whatsapp_instances`, `flow_automations`, `triggers`, `radar_monitors`, `campaign_schedules`, `whatsapp_templates`, `whatsapp_official_instances`, `official_automations`). **Se a saída real divergir do que este plano assume** (um 10º branch já existe, ou os números por plano mudaram), copie a saída REAL e ajuste o Step 3 abaixo pra colar o CASE verdadeiro — nunca confie só no que este plano documentou, a definição viva manda.

- [ ] **Step 2: Escrever o script de verificação**

Salve em `$SCRATCH/verify_553.sql`:

```sql
\echo '--- 1. limite de regras ativas por plano (esperado: inicial=1, pro=3, business=10, default=0)'
SELECT plan_resource_limit('inicial', 'pipeline_followup_rules') AS inicial,
       plan_resource_limit('pro', 'pipeline_followup_rules') AS pro,
       plan_resource_limit('business', 'pipeline_followup_rules') AS business,
       plan_resource_limit('plano_desconhecido', 'pipeline_followup_rules') AS default_val;

\echo '--- 2. volume mensal por plano (esperado: inicial=100, pro=500, business=2000, default=0)'
SELECT plan_resource_limit('inicial', 'pipeline_followup_volume_monthly') AS inicial,
       plan_resource_limit('pro', 'pipeline_followup_volume_monthly') AS pro,
       plan_resource_limit('business', 'pipeline_followup_volume_monthly') AS business,
       plan_resource_limit('plano_desconhecido', 'pipeline_followup_volume_monthly') AS default_val;

\echo '--- 3. chaves pré-existentes continuam intactas (esperado: email_configs pro=5, whatsapp_instances pro=3)'
SELECT plan_resource_limit('pro', 'email_configs') AS email_configs_pro,
       plan_resource_limit('pro', 'whatsapp_instances') AS whatsapp_instances_pro;

\echo '--- 4. agora o limite de regras ativas da Task 1 barra de verdade (esperado: NOTICE OK, já com o número real)'
DO $$
BEGIN
  INSERT INTO public.pipeline_followup_rules (org_id, status, trigger_type, channel_type, email_config_id, message_body, is_active)
  SELECT '1ebf2337-4e4e-4180-839b-3da2a7218f77', 'novo', 'immediate', 'email',
         (SELECT id FROM public.email_configs WHERE org_id = '1ebf2337-4e4e-4180-839b-3da2a7218f77' LIMIT 1),
         'teste', true
  FROM generate_series(1, 20);
  RAISE NOTICE 'FALHOU: limite de regras ativas não barrou';
EXCEPTION WHEN check_violation THEN
  RAISE NOTICE 'OK: limite de regras ativas barrou com a mensagem esperada: %', SQLERRM;
END $$;
```

- [ ] **Step 3: Escrever a migration (cole o CASE INTEIRO lido no Step 1, mais as 2 chaves novas)**

Crie `supabase/migrations/553_pipeline_followup_plan_limits.sql` — **o bloco abaixo assume que o Step 1 confirmou exatamente os 9 branches já documentados; se divergiu, substitua pelo texto real antes de prosseguir**:

```sql
-- Migration 553: 2 chaves novas em plan_resource_limit() pro follow-up por
-- estágio (Plano 3/3). CASE INTEIRO colado da definição viva (migration
-- 524) + 2 branches novos -- NUNCA só as chaves novas isoladas (histórico
-- de perda de recurso nas migrations 230/417, CLAUDE.md).
--
-- Números escolhidos espelhando a mesma progressão de outros limites do
-- projeto (ex. email_configs: 2/5/10): regras ativas mais contidas que
-- e-mail porque cada regra pode gerar envio recorrente; volume mensal
-- dimensionado pra não ser o gargalo prático de uma conta pequena/média.
CREATE OR REPLACE FUNCTION public.plan_resource_limit(p_plan text, p_resource text)
RETURNS integer
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
AS $function$
  SELECT CASE
    WHEN p_resource = 'email_configs' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 10
        ELSE 1
      END
    WHEN p_resource = 'whatsapp_instances' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 3
        WHEN 'business' THEN 5
        ELSE 0
      END
    WHEN p_resource = 'flow_automations' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 1
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 20
        ELSE 0
      END
    WHEN p_resource = 'triggers' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 3
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 50
        ELSE 0
      END
    WHEN p_resource = 'radar_monitors' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 1
        WHEN 'pro'      THEN 3
        WHEN 'business' THEN 10
        ELSE 0
      END
    WHEN p_resource = 'campaign_schedules' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 1
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 20
        ELSE 0
      END
    WHEN p_resource = 'whatsapp_templates' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 5
        WHEN 'pro'      THEN 20
        WHEN 'business' THEN 100
        ELSE 0
      END
    WHEN p_resource = 'whatsapp_official_instances' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 0
        WHEN 'pro'      THEN 1
        WHEN 'business' THEN 3
        ELSE 0
      END
    WHEN p_resource = 'official_automations' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 15
        ELSE 0
      END
    -- NOVO (migration 553): quantidade de pipeline_followup_rules com
    -- is_active=true ao mesmo tempo, por org.
    WHEN p_resource = 'pipeline_followup_rules' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 1
        WHEN 'pro'      THEN 3
        WHEN 'business' THEN 10
        ELSE 0
      END
    -- NOVO (migration 553): envios reais de follow-up por mês, por org
    -- (conta os caminhos immediate E inactivity juntos -- ver Task 5).
    WHEN p_resource = 'pipeline_followup_volume_monthly' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 100
        WHEN 'pro'      THEN 500
        WHEN 'business' THEN 2000
        ELSE 0
      END
    ELSE 0
  END;
$function$;
```

- [ ] **Step 4: Dry-run da migration + verificação (tem que passar)**

```bash
(echo "BEGIN;"; cat /root/553_pipeline_followup_plan_limits.sql; cat /root/verify_553.sql; echo "ROLLBACK;") | docker exec -i dizpara_supabase-db-1 psql -U supabase_admin -d postgres
```

Expected: PASS — consulta 1: `1 | 3 | 10 | 0`; consulta 2: `100 | 500 | 2000 | 0`; consulta 3: `5 | 3` (chaves antigas intactas); consulta 4: `NOTICE: OK: ...` (agora com o limite REAL de 1 regra pro plano da org de teste — confirme qual plano a org "DizPara Admin" tem antes de interpretar o número exato).

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/553_pipeline_followup_plan_limits.sql
git commit -m "feat(db): limite de plano do follow-up por estagio (migration 553)" -- supabase/migrations/553_pipeline_followup_plan_limits.sql
git show --stat HEAD
```

---

### Task 3: `pipeline-followup-schema.ts` — tipos, constantes, `isStageEligibleForFollowup`

**Files:**
- Create: `supabase/functions/trigger-processor/pipeline-followup-schema.ts`
- Test: `supabase/functions/trigger-processor/pipeline-followup-schema.test.ts`

**Interfaces:**
- Produces: `type FollowupTriggerType`, `type FollowupChannelType`, `interface PipelineFollowupRule`, `isStageEligibleForFollowup(status: string): boolean`, `INELIGIBLE_FOLLOWUP_STATUSES`.

- [ ] **Step 1: Write the failing test**

Crie `supabase/functions/trigger-processor/pipeline-followup-schema.test.ts`:

```ts
import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { INELIGIBLE_FOLLOWUP_STATUSES, isStageEligibleForFollowup } from './pipeline-followup-schema.ts'

Deno.test('isStageEligibleForFollowup - descartado e vendido nunca são elegíveis', () => {
  assert(!isStageEligibleForFollowup('descartado'))
  assert(!isStageEligibleForFollowup('vendido'))
})

Deno.test('isStageEligibleForFollowup - estágios de sistema não-terminais e customizados são elegíveis', () => {
  assert(isStageEligibleForFollowup('novo'))
  assert(isStageEligibleForFollowup('em_contato'))
  assert(isStageEligibleForFollowup('qualificado'))
  assert(isStageEligibleForFollowup('custom_ab12cd34'))
})

Deno.test('INELIGIBLE_FOLLOWUP_STATUSES - contém exatamente os 2 terminais', () => {
  assertEquals([...INELIGIBLE_FOLLOWUP_STATUSES].sort(), ['descartado', 'vendido'])
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env supabase/functions/trigger-processor/pipeline-followup-schema.test.ts`
Expected: FAIL — `error: Module not found "file:///.../trigger-processor/pipeline-followup-schema.ts"`.

- [ ] **Step 3: Write minimal implementation**

Crie `supabase/functions/trigger-processor/pipeline-followup-schema.ts`:

```ts
// Follow-up configurável por estágio do pipeline (Plano 3/3, migration
// 552). Ver docs/superpowers/specs/2026-10-01-pipeline-followup-design.md.
export type FollowupTriggerType = 'immediate' | 'inactivity'
export type FollowupChannelType = 'email' | 'whatsapp'
export type FollowupScheduleStatus = 'pending' | 'sent' | 'cancelled' | 'exhausted'

export interface PipelineFollowupRule {
  id: string
  org_id: string
  status: string
  trigger_type: FollowupTriggerType
  delay_hours: number | null
  repeat_interval_hours: number | null
  max_attempts: number
  channel_type: FollowupChannelType
  email_config_id: string | null
  instance_id: string | null
  message_body: string
  whatsapp_template_id: string | null
  is_active: boolean
}

export interface PipelineFollowupSchedule {
  id: string
  org_id: string
  lead_id: string
  rule_id: string
  scheduled_for: string
  attempts_sent: number
  status: FollowupScheduleStatus
  last_sent_at: string | null
}

// Estágios terminais (migration 546/550): não faz sentido "lembrar" um
// lead já descartado ou já vendido -- decisão de escopo confirmada com o
// dono na sessão de brainstorm.
export const INELIGIBLE_FOLLOWUP_STATUSES: ReadonlySet<string> = new Set(['descartado', 'vendido'])

export function isStageEligibleForFollowup(status: string): boolean {
  return !INELIGIBLE_FOLLOWUP_STATUSES.has(status)
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env supabase/functions/trigger-processor/pipeline-followup-schema.test.ts`
Expected: PASS — `ok | 3 passed | 0 failed`.
Run: `deno check --config supabase/functions/deno.json supabase/functions/trigger-processor/pipeline-followup-schema.ts`
Expected: sem erro.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/trigger-processor/pipeline-followup-schema.ts supabase/functions/trigger-processor/pipeline-followup-schema.test.ts
git commit -m "feat(followup): tipos e elegibilidade de estagio do follow-up" -- supabase/functions/trigger-processor/pipeline-followup-schema.ts supabase/functions/trigger-processor/pipeline-followup-schema.test.ts
git show --stat HEAD
```

---

### Task 4: `pipeline-followup-schedule.ts` — `computeNextSchedule` (puro)

**Files:**
- Create: `supabase/functions/trigger-processor/pipeline-followup-schedule.ts`
- Test: `supabase/functions/trigger-processor/pipeline-followup-schedule.test.ts`

**Interfaces:**
- Consumes: `FollowupTriggerType`/`PipelineFollowupRule` de `./pipeline-followup-schema.ts` (Task 3).
- Produces: `computeNextSchedule(rule: Pick<PipelineFollowupRule,'repeat_interval_hours'|'max_attempts'>, attemptsSentSoFar: number, now?: Date): { outcome: 'reschedule'; nextScheduledFor: Date } | { outcome: 'exhausted' }`.

- [ ] **Step 1: Write the failing test**

Crie `supabase/functions/trigger-processor/pipeline-followup-schedule.test.ts`:

```ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { computeNextSchedule } from './pipeline-followup-schedule.ts'

const NOW = new Date('2026-10-01T12:00:00Z')

Deno.test('computeNextSchedule - abaixo do teto de tentativas e com intervalo definido, reagenda', () => {
  const result = computeNextSchedule({ repeat_interval_hours: 24, max_attempts: 3 }, 1, NOW)
  assertEquals(result, { outcome: 'reschedule', nextScheduledFor: new Date('2026-10-02T12:00:00Z') })
})

Deno.test('computeNextSchedule - atingiu o teto de tentativas, exhausted', () => {
  const result = computeNextSchedule({ repeat_interval_hours: 24, max_attempts: 3 }, 3, NOW)
  assertEquals(result, { outcome: 'exhausted' })
})

Deno.test('computeNextSchedule - repeat_interval_hours nulo (tiro único) sempre exhausted após 1 envio', () => {
  const result = computeNextSchedule({ repeat_interval_hours: null, max_attempts: 1 }, 1, NOW)
  assertEquals(result, { outcome: 'exhausted' })
})

Deno.test('computeNextSchedule - max_attempts=1 e repeat_interval_hours definido por engano também é tiro único (max_attempts manda)', () => {
  const result = computeNextSchedule({ repeat_interval_hours: 24, max_attempts: 1 }, 1, NOW)
  assertEquals(result, { outcome: 'exhausted' })
})

Deno.test('computeNextSchedule - repeat_interval_hours <= 0 é tratado como tiro único (defesa contra config inválida -- achado do Review Focus)', () => {
  const result = computeNextSchedule({ repeat_interval_hours: 0, max_attempts: 5 }, 1, NOW)
  assertEquals(result, { outcome: 'exhausted' })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env supabase/functions/trigger-processor/pipeline-followup-schedule.test.ts`
Expected: FAIL — `error: Module not found "file:///.../trigger-processor/pipeline-followup-schedule.ts"`.

- [ ] **Step 3: Write minimal implementation**

Crie `supabase/functions/trigger-processor/pipeline-followup-schedule.ts`:

```ts
// Decisão puramente aritmética de "reagendar ou encerrar" -- sem I/O, sem
// Supabase client, testável em isolamento total. Ver Review Focus do
// plano: repeat_interval_hours<=0 (config inválida) tem que virar tiro
// único, nunca um reagendamento imediato em loop.
export type NextScheduleOutcome =
  | { outcome: 'reschedule'; nextScheduledFor: Date }
  | { outcome: 'exhausted' }

export function computeNextSchedule(
  rule: { repeat_interval_hours: number | null; max_attempts: number },
  attemptsSentSoFar: number,
  now: Date = new Date(),
): NextScheduleOutcome {
  const hasValidInterval = typeof rule.repeat_interval_hours === 'number' && rule.repeat_interval_hours > 0
  if (!hasValidInterval) return { outcome: 'exhausted' }
  if (attemptsSentSoFar >= rule.max_attempts) return { outcome: 'exhausted' }

  const nextScheduledFor = new Date(now.getTime() + (rule.repeat_interval_hours as number) * 60 * 60 * 1000)
  return { outcome: 'reschedule', nextScheduledFor }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env supabase/functions/trigger-processor/pipeline-followup-schedule.test.ts`
Expected: PASS — `ok | 5 passed | 0 failed`.
Run: `deno check --config supabase/functions/deno.json supabase/functions/trigger-processor/pipeline-followup-schedule.ts`
Expected: sem erro.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/trigger-processor/pipeline-followup-schedule.ts supabase/functions/trigger-processor/pipeline-followup-schedule.test.ts
git commit -m "feat(followup): calculo puro de reagendamento/esgotamento" -- supabase/functions/trigger-processor/pipeline-followup-schedule.ts supabase/functions/trigger-processor/pipeline-followup-schedule.test.ts
git show --stat HEAD
```

---

### Task 5: `pipeline-followup-handlers.ts` — `onLeadStatusChanged`

**Files:**
- Create: `supabase/functions/trigger-processor/pipeline-followup-handlers.ts`
- Create: `supabase/functions/trigger-processor/pipeline-followup-test-fakes.ts` (NÃO deployado — mesmo padrão de `ai-tools-test-fakes.ts` do Plano 2)
- Test: `supabase/functions/trigger-processor/pipeline-followup-handlers.test.ts`

**Interfaces:**
- Consumes: `isStageEligibleForFollowup`, `PipelineFollowupRule` de `./pipeline-followup-schema.ts` (Task 3).
- Produces: `onLeadStatusChanged(supabase, params: { orgId: string; leadId: string; oldStatus: string; newStatus: string }, sendImmediate: (rule: PipelineFollowupRule) => Promise<boolean>): Promise<void>`. `sendImmediate` é injetado (não importado) pra manter este módulo livre de I/O de envio real -- quem fia de verdade é `index.ts` na Task 8, passando uma função que chama `actionSendEmail`/`actionSendWhatsApp`.

- [ ] **Step 1: Write the failing test (+ fakes)**

Crie `supabase/functions/trigger-processor/pipeline-followup-test-fakes.ts`:

```ts
// Fakes compartilhados pelos testes do follow-up por estágio. NÃO é
// deployado -- mesmo contrato de ai-tools-test-fakes.ts (Plano 2).
export interface FakeCalls {
  inserts: Array<{ table: string; row: Record<string, unknown> }>
  updates: Array<{ table: string; values: Record<string, unknown>; match: Record<string, unknown> }>
}

type TableResult = { data: unknown; error: { message: string } | null }

// deno-lint-ignore no-explicit-any
export function makeFakeSupabase(tables: Record<string, TableResult> = {}): any {
  const calls: FakeCalls = { inserts: [], updates: [] }
  const client = {
    from(table: string) {
      const result = tables[table] ?? { data: null, error: null }
      // deno-lint-ignore no-explicit-any
      const chain: any = {}
      chain.select = () => chain
      chain.eq = (col: string, val: unknown) => { chain._match = { ...(chain._match ?? {}), [col]: val }; return chain }
      chain.is = (col: string, val: unknown) => { chain._match = { ...(chain._match ?? {}), [col]: val }; return chain }
      chain.insert = (row: Record<string, unknown>) => { calls.inserts.push({ table, row }); return Promise.resolve({ error: null }) }
      chain.update = (values: Record<string, unknown>) => {
        const updateChain = { ...chain }
        updateChain.eq = (col: string, val: unknown) => {
          calls.updates.push({ table, values, match: { ...(chain._match ?? {}), [col]: val } })
          return Promise.resolve({ error: null })
        }
        return updateChain
      }
      chain.maybeSingle = () => Promise.resolve(result)
      chain.then = (resolve: (r: TableResult) => void) => resolve(result) // suporta "await supabase.from(x).select(...)" sem maybeSingle
      return chain
    },
  }
  return { client, calls }
}

export function makeRule(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'rule-1',
    org_id: 'org-1',
    status: 'em_contato',
    trigger_type: 'immediate',
    delay_hours: null,
    repeat_interval_hours: null,
    max_attempts: 1,
    channel_type: 'email',
    email_config_id: 'cfg-1',
    instance_id: null,
    message_body: 'Olá {nome}',
    whatsapp_template_id: null,
    is_active: true,
    ...overrides,
  }
}
```

Crie `supabase/functions/trigger-processor/pipeline-followup-handlers.test.ts`:

```ts
import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { onLeadStatusChanged } from './pipeline-followup-handlers.ts'
import { makeFakeSupabase, makeRule } from './pipeline-followup-test-fakes.ts'

Deno.test('onLeadStatusChanged - regra immediate pro novo estágio chama sendImmediate e registra sent pra contar no volume', async () => {
  const rule = makeRule({ trigger_type: 'immediate' })
  const { client, calls } = makeFakeSupabase({ pipeline_followup_rules: { data: [rule], error: null } })
  let sendImmediateCalledWith: unknown = null
  const sendImmediate = (r: unknown) => { sendImmediateCalledWith = r; return Promise.resolve(true) }

  await onLeadStatusChanged(client, { orgId: 'org-1', leadId: 'lead-1', oldStatus: 'novo', newStatus: 'em_contato' }, sendImmediate)

  assertEquals(sendImmediateCalledWith, rule)
  const sentInsert = calls.inserts.find(i => i.table === 'pipeline_followup_schedule')
  assert(sentInsert)
  assertEquals(sentInsert.row.status, 'sent')
  assertEquals(sentInsert.row.rule_id, 'rule-1')
  assertEquals(sentInsert.row.lead_id, 'lead-1')
})

Deno.test('onLeadStatusChanged - regra inactivity pro novo estágio agenda scheduled_for no futuro, sem chamar sendImmediate', async () => {
  const rule = makeRule({ trigger_type: 'inactivity', delay_hours: 48 })
  const { client, calls } = makeFakeSupabase({ pipeline_followup_rules: { data: [rule], error: null } })
  let sendImmediateCalled = false
  const sendImmediate = () => { sendImmediateCalled = true; return Promise.resolve(true) }

  await onLeadStatusChanged(client, { orgId: 'org-1', leadId: 'lead-1', oldStatus: 'novo', newStatus: 'em_contato' }, sendImmediate)

  assertEquals(sendImmediateCalled, false)
  const pendingInsert = calls.inserts.find(i => i.table === 'pipeline_followup_schedule')
  assert(pendingInsert)
  assertEquals(pendingInsert.row.status, 'pending')
  const scheduledFor = pendingInsert.row.scheduled_for as Date
  assert(scheduledFor.getTime() > Date.now())
})

Deno.test('onLeadStatusChanged - estágio terminal (descartado) nunca cria regra nem agenda, mesmo com regra configurada', async () => {
  const rule = makeRule({ status: 'descartado' })
  const { client, calls } = makeFakeSupabase({ pipeline_followup_rules: { data: [rule], error: null } })
  await onLeadStatusChanged(client, { orgId: 'org-1', leadId: 'lead-1', oldStatus: 'em_contato', newStatus: 'descartado' }, () => Promise.resolve(true))
  assertEquals(calls.inserts.filter(i => i.table === 'pipeline_followup_schedule').length, 0)
})

Deno.test('onLeadStatusChanged - cancela agendamento pendente do ESTÁGIO ANTIGO ao sair dele', async () => {
  const { client, calls } = makeFakeSupabase({ pipeline_followup_rules: { data: [], error: null } })
  await onLeadStatusChanged(client, { orgId: 'org-1', leadId: 'lead-1', oldStatus: 'em_contato', newStatus: 'qualificado' }, () => Promise.resolve(true))
  const cancelUpdate = calls.updates.find(u => u.table === 'pipeline_followup_schedule' && u.values.status === 'cancelled')
  assert(cancelUpdate)
  assertEquals(cancelUpdate.match.lead_id, 'lead-1')
})

Deno.test('onLeadStatusChanged - nenhuma regra pro novo estágio não insere nada', async () => {
  const { client, calls } = makeFakeSupabase({ pipeline_followup_rules: { data: [], error: null } })
  await onLeadStatusChanged(client, { orgId: 'org-1', leadId: 'lead-1', oldStatus: 'novo', newStatus: 'qualificado' }, () => Promise.resolve(true))
  assertEquals(calls.inserts.filter(i => i.table === 'pipeline_followup_schedule').length, 0)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env supabase/functions/trigger-processor/pipeline-followup-handlers.test.ts`
Expected: FAIL — `error: Module not found "file:///.../trigger-processor/pipeline-followup-handlers.ts"`.

- [ ] **Step 3: Write minimal implementation**

Crie `supabase/functions/trigger-processor/pipeline-followup-handlers.ts`:

```ts
// Hook incondicional em lead_status_changed (Plano 3/3) -- diferente do
// motor de automações clássico (triggers table), este caminho roda SEMPRE
// que o evento chega, independente de qualquer linha configurada em
// `triggers`. Ver fiação em index.ts (Task 8) e "Fatos verificados ao
// vivo" no topo do plano sobre o ponto de injeção.
import { isStageEligibleForFollowup, type PipelineFollowupRule } from './pipeline-followup-schema.ts'

export interface LeadStatusChangedParams {
  orgId: string
  leadId: string
  oldStatus: string
  newStatus: string
}

// sendImmediate devolve true se o envio foi bem-sucedido (ou ao menos
// tentado sem erro fatal) -- mesmo em caso de falha de envio, a linha
// 'sent' É inserida (o custo real já ocorreu ou a tentativa já contou pro
// volume do mês; não é um reagendamento, é o caminho immediate, que nunca
// repete). Falha de envio em si já é logada por actionSendEmail/
// actionSendWhatsApp (index.ts), este módulo não duplica esse log.
export async function onLeadStatusChanged(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  params: LeadStatusChangedParams,
  sendImmediate: (rule: PipelineFollowupRule) => Promise<boolean>,
): Promise<void> {
  const { orgId, leadId, oldStatus, newStatus } = params

  // 1. Cancela qualquer agendamento pendente do estágio que o lead está DEIXANDO.
  await supabase
    .from('pipeline_followup_schedule')
    .update({ status: 'cancelled' })
    .eq('lead_id', leadId)
    .eq('status', 'pending')

  // 2. Estágio terminal nunca recebe follow-up novo, mesmo que exista regra configurada.
  if (!isStageEligibleForFollowup(newStatus)) return

  // 3. Busca regras ativas pro estágio de ENTRADA.
  const { data: rules, error } = await supabase
    .from('pipeline_followup_rules')
    .select('*')
    .eq('org_id', orgId)
    .eq('status', newStatus)
    .eq('is_active', true)
  if (error || !Array.isArray(rules)) {
    console.error(`[pipeline-followup] falha ao buscar regras (org=${orgId}, status=${newStatus}):`, error?.message)
    return
  }

  for (const rule of rules as PipelineFollowupRule[]) {
    if (rule.trigger_type === 'immediate') {
      await sendImmediate(rule)
      // Registro de AUDITORIA, não agendamento -- conta pro teto de volume
      // mensal (mesma tabela, mesma query de contagem que o caminho
      // inactivity usa, ver Task 6/Task 8).
      await supabase.from('pipeline_followup_schedule').insert({
        org_id: orgId, lead_id: leadId, rule_id: rule.id,
        scheduled_for: new Date().toISOString(),
        attempts_sent: 1, status: 'sent', last_sent_at: new Date().toISOString(),
      })
    } else {
      const delayMs = (rule.delay_hours ?? 0) * 60 * 60 * 1000
      await supabase.from('pipeline_followup_schedule').insert({
        org_id: orgId, lead_id: leadId, rule_id: rule.id,
        scheduled_for: new Date(Date.now() + delayMs),
        attempts_sent: 0, status: 'pending',
      })
    }
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env supabase/functions/trigger-processor/pipeline-followup-handlers.test.ts`
Expected: PASS — `ok | 5 passed | 0 failed`.
Run: `deno check --config supabase/functions/deno.json supabase/functions/trigger-processor/pipeline-followup-handlers.ts supabase/functions/trigger-processor/pipeline-followup-test-fakes.ts`
Expected: sem erro.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/trigger-processor/pipeline-followup-handlers.ts supabase/functions/trigger-processor/pipeline-followup-handlers.test.ts supabase/functions/trigger-processor/pipeline-followup-test-fakes.ts
git commit -m "feat(followup): hook de lead_status_changed cria/cancela agendamento" -- supabase/functions/trigger-processor/pipeline-followup-handlers.ts supabase/functions/trigger-processor/pipeline-followup-handlers.test.ts supabase/functions/trigger-processor/pipeline-followup-test-fakes.ts
git show --stat HEAD
```

---

### Task 6: `pipeline-followup-handlers.ts` — `processFollowupDue`

**Files:**
- Modify: `supabase/functions/trigger-processor/pipeline-followup-handlers.ts` (fim do arquivo)
- Modify: `supabase/functions/trigger-processor/pipeline-followup-test-fakes.ts` (fakes novos)
- Test: `supabase/functions/trigger-processor/pipeline-followup-handlers.test.ts`

**Interfaces:**
- Consumes: `computeNextSchedule` de `./pipeline-followup-schedule.ts` (Task 4).
- Produces: `processFollowupDue(supabase, scheduleId: string, deps: { send: (rule: PipelineFollowupRule) => Promise<boolean>; now?: Date }): Promise<'sent' | 'rescheduled' | 'exhausted' | 'cancelled' | 'skipped_volume_limit'>`.

- [ ] **Step 1: Write the failing test (+ fakes novos)**

Em `pipeline-followup-test-fakes.ts`, acrescente ao final:

```ts
export function makeSchedule(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'sched-1', org_id: 'org-1', lead_id: 'lead-1', rule_id: 'rule-1',
    scheduled_for: new Date(Date.now() - 1000).toISOString(),
    attempts_sent: 0, status: 'pending', last_sent_at: null,
    ...overrides,
  }
}

export function makeLead(overrides: Partial<Record<string, unknown>> = {}) {
  return { id: 'lead-1', org_id: 'org-1', status: 'em_contato', ...overrides }
}
```

Em `pipeline-followup-handlers.test.ts`, troque o import do topo:

```ts
import { onLeadStatusChanged } from './pipeline-followup-handlers.ts'
```

por:

```ts
import { onLeadStatusChanged, processFollowupDue } from './pipeline-followup-handlers.ts'
```

e troque:

```ts
import { makeFakeSupabase, makeRule } from './pipeline-followup-test-fakes.ts'
```

por:

```ts
import { makeFakeSupabase, makeLead, makeRule, makeSchedule } from './pipeline-followup-test-fakes.ts'
```

E acrescente ao FINAL do arquivo:

```ts
function makeFakeSupabaseForProcessing(opts: {
  schedule?: ReturnType<typeof makeSchedule>
  rule?: ReturnType<typeof makeRule>
  lead?: ReturnType<typeof makeLead>
  inboundSince?: unknown[]
  volumeCount?: number
} = {}) {
  const schedule = opts.schedule ?? makeSchedule()
  const rule = opts.rule ?? makeRule({ trigger_type: 'inactivity', delay_hours: 24, repeat_interval_hours: null, max_attempts: 1 })
  const lead = opts.lead ?? makeLead()
  const { client, calls } = makeFakeSupabase({
    pipeline_followup_schedule: { data: schedule, error: null },
    pipeline_followup_rules: { data: rule, error: null },
    leads: { data: lead, error: null },
    whatsapp_messages: { data: opts.inboundSince ?? [], error: null },
  })
  return { client, calls, schedule, rule, lead }
}

Deno.test('processFollowupDue - envia, sem repeat_interval_hours vira exhausted', async () => {
  const { client, calls } = makeFakeSupabaseForProcessing()
  const result = await processFollowupDue(client, 'sched-1', { send: () => Promise.resolve(true) })
  assertEquals(result, 'exhausted')
  const update = calls.updates.find(u => u.table === 'pipeline_followup_schedule')
  assert(update)
  assertEquals(update.values.status, 'exhausted')
})

Deno.test('processFollowupDue - envia e reagenda quando repeat_interval_hours permite mais tentativas', async () => {
  const rule = makeRule({ trigger_type: 'inactivity', delay_hours: 24, repeat_interval_hours: 48, max_attempts: 3 })
  const { client, calls } = makeFakeSupabaseForProcessing({ rule, schedule: makeSchedule({ attempts_sent: 0 }) })
  const result = await processFollowupDue(client, 'sched-1', { send: () => Promise.resolve(true) })
  assertEquals(result, 'rescheduled')
  const update = calls.updates.find(u => u.table === 'pipeline_followup_schedule')
  assert(update)
  assertEquals(update.values.status, 'pending')
  assertEquals(update.values.attempts_sent, 1)
})

Deno.test('processFollowupDue - lead mudou de estágio desde o agendamento: cancela, não envia', async () => {
  const { client, calls } = makeFakeSupabaseForProcessing({ lead: makeLead({ status: 'qualificado' }) })
  let sendCalled = false
  const result = await processFollowupDue(client, 'sched-1', { send: () => { sendCalled = true; return Promise.resolve(true) } })
  assertEquals(result, 'cancelled')
  assertEquals(sendCalled, false)
  const update = calls.updates.find(u => u.table === 'pipeline_followup_schedule')
  assertEquals(update?.values.status, 'cancelled')
})

Deno.test('processFollowupDue - lead não encontrado (excluído): cancela silenciosamente, não é erro (achado do Review Focus)', async () => {
  const { client } = makeFakeSupabaseForProcessing({ lead: undefined as unknown as ReturnType<typeof makeLead> })
  const client2 = client // reaproveita o client, mas sobrescreve a resposta de 'leads' pra simular "não encontrado"
  const originalFrom = client2.from.bind(client2)
  // deno-lint-ignore no-explicit-any
  client2.from = (table: string) => table === 'leads' ? { select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) } : originalFrom(table)
  const result = await processFollowupDue(client2, 'sched-1', { send: () => Promise.resolve(true) })
  assertEquals(result, 'cancelled')
})

Deno.test('processFollowupDue - teto de volume mensal estourado: pula o envio, mantém pending', async () => {
  const { client, calls } = makeFakeSupabaseForProcessing({ volumeCount: 999999 })
  let sendCalled = false
  const result = await processFollowupDue(client, 'sched-1', {
    send: () => { sendCalled = true; return Promise.resolve(true) },
    volumeLimitCheck: () => Promise.resolve(false), // já no teto
  } as never)
  assertEquals(result, 'skipped_volume_limit')
  assertEquals(sendCalled, false)
  assertEquals(calls.updates.filter(u => u.table === 'pipeline_followup_schedule').length, 0)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env supabase/functions/trigger-processor/pipeline-followup-handlers.test.ts`
Expected: FAIL — `SyntaxError: The requested module './pipeline-followup-handlers.ts' does not provide an export named 'processFollowupDue'`.

- [ ] **Step 3: Write minimal implementation**

Em `pipeline-followup-handlers.ts`, troque o import do topo:

```ts
import { isStageEligibleForFollowup, type PipelineFollowupRule } from './pipeline-followup-schema.ts'
```

por:

```ts
import { isStageEligibleForFollowup, type PipelineFollowupRule } from './pipeline-followup-schema.ts'
import { computeNextSchedule } from './pipeline-followup-schedule.ts'
```

E acrescente ao FINAL do arquivo:

```ts
export interface ProcessFollowupDueDeps {
  send: (rule: PipelineFollowupRule) => Promise<boolean>
  now?: Date
  // Opcional só pra teste (Step 1 acima) -- em produção, a Task 8 sempre
  // passa a checagem real de volume mensal via query em pipeline_followup_schedule.
  volumeLimitCheck?: (orgId: string) => Promise<boolean>
}

// Processa UM agendamento vencido (chamado pelo handler do evento interno
// pipeline_followup_due, disparado só pelo cron -- Task 8). Revalida tudo
// de novo no momento do envio (lead ainda no mesmo estágio? sem resposta
// nova?) -- mesmo padrão dos crons de auto-descarte (089/096) já em produção.
export async function processFollowupDue(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  scheduleId: string,
  deps: ProcessFollowupDueDeps,
): Promise<'sent' | 'rescheduled' | 'exhausted' | 'cancelled' | 'skipped_volume_limit'> {
  const now = deps.now ?? new Date()

  const { data: schedule } = await supabase.from('pipeline_followup_schedule').select('*').eq('id', scheduleId).maybeSingle()
  if (!schedule || schedule.status !== 'pending') return 'cancelled'

  const { data: rule } = await supabase.from('pipeline_followup_rules').select('*').eq('id', schedule.rule_id).maybeSingle()
  if (!rule || !rule.is_active) {
    await supabase.from('pipeline_followup_schedule').update({ status: 'cancelled' }).eq('id', scheduleId)
    return 'cancelled'
  }

  const { data: lead } = await supabase.from('leads').select('id, org_id, status').eq('id', schedule.lead_id).maybeSingle()
  if (!lead || lead.status !== rule.status) {
    // Lead sumiu OU já mudou de estágio (o cancelamento reativo da Task 5
    // deveria ter pego isso, mas revalida de novo -- defesa em profundidade
    // contra corrida entre o UPDATE de cancelamento e o cron já ter lido a
    // linha antes disso, achado do Review Focus).
    await supabase.from('pipeline_followup_schedule').update({ status: 'cancelled' }).eq('id', scheduleId)
    return 'cancelled'
  }

  const { data: inboundSince } = await supabase
    .from('whatsapp_messages')
    .select('id')
    .eq('lead_id', schedule.lead_id)
    .eq('direction', 'inbound')
    .gte('sent_at', schedule.last_sent_at ?? schedule.created_at)
  if (Array.isArray(inboundSince) && inboundSince.length > 0) {
    await supabase.from('pipeline_followup_schedule').update({ status: 'cancelled' }).eq('id', scheduleId)
    return 'cancelled'
  }

  const underVolumeLimit = deps.volumeLimitCheck ? await deps.volumeLimitCheck(schedule.org_id) : true
  if (!underVolumeLimit) return 'skipped_volume_limit' // fica pending, tenta de novo na próxima rodada do cron

  await deps.send(rule)

  const next = computeNextSchedule(rule, schedule.attempts_sent + 1, now)
  if (next.outcome === 'exhausted') {
    await supabase.from('pipeline_followup_schedule')
      .update({ status: 'exhausted', attempts_sent: schedule.attempts_sent + 1, last_sent_at: now.toISOString() })
      .eq('id', scheduleId)
    return 'exhausted'
  }
  await supabase.from('pipeline_followup_schedule')
    .update({
      status: 'pending', attempts_sent: schedule.attempts_sent + 1,
      last_sent_at: now.toISOString(), scheduled_for: next.nextScheduledFor.toISOString(),
    })
    .eq('id', scheduleId)
  return 'rescheduled'
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env supabase/functions/trigger-processor/pipeline-followup-handlers.test.ts`
Expected: PASS — `ok | 10 passed | 0 failed`.
Run: `deno check --config supabase/functions/deno.json supabase/functions/trigger-processor/pipeline-followup-handlers.ts`
Expected: sem erro.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/trigger-processor/pipeline-followup-handlers.ts supabase/functions/trigger-processor/pipeline-followup-handlers.test.ts supabase/functions/trigger-processor/pipeline-followup-test-fakes.ts
git commit -m "feat(followup): processa agendamento vencido com revalidacao completa" -- supabase/functions/trigger-processor/pipeline-followup-handlers.ts supabase/functions/trigger-processor/pipeline-followup-handlers.test.ts supabase/functions/trigger-processor/pipeline-followup-test-fakes.ts
git show --stat HEAD
```

---

### Task 7: Migration 554 — cron de varredura + registro

**Files:**
- Create: `supabase/migrations/554_pipeline_followup_cron.sql`
- Test: `$SCRATCH/verify_554.sql`

**Interfaces:**
- Produces: função `public.dispatch_due_pipeline_followups()`, job `cron.schedule('pipeline-followup-dispatch', ...)`.

- [ ] **Step 1: Escrever o script de verificação**

Salve em `$SCRATCH/verify_554.sql`:

```sql
\echo '--- 1. job registrado uma vez só (esperado: 1 linha)'
SELECT jobname, schedule FROM cron.job WHERE jobname = 'pipeline-followup-dispatch';

\echo '--- 2. função existe e tem o guard de service_role (esperado: 1 linha com o texto)'
SELECT pg_get_functiondef('public.dispatch_due_pipeline_followups()'::regprocedure) LIKE '%net.http_post%' AS usa_pg_net;
```

- [ ] **Step 2: Rodar a verificação SEM a migration (tem que falhar)**

```bash
(echo "BEGIN;"; cat /root/verify_554.sql; echo "ROLLBACK;") | docker exec -i dizpara_supabase-db-1 psql -U supabase_admin -d postgres
```

Expected: FAIL — consulta 1 com `(0 rows)`; consulta 2 com `ERROR: function "dispatch_due_pipeline_followups" does not exist` (ou similar).

- [ ] **Step 3: Escrever a migration**

Crie `supabase/migrations/554_pipeline_followup_cron.sql`:

```sql
-- Migration 554: cron de varredura do follow-up por estágio (Plano 3/3).
-- Mesmo molde de 089_auto_discard_inactive_email_leads.sql/
-- 096_auto_discard_inactive_whatsapp_leads.sql -- varre linhas vencidas,
-- mas aqui DISPARA um evento pro trigger-processor em vez de agir direto
-- em SQL, porque enviar e-mail/WhatsApp precisa de chamada de rede externa
-- (fora do alcance de uma função SQL pura).
--
-- Lição do CLAUDE.md sobre cron.unschedule(text) ser no-op silencioso
-- (filtra por username='postgres', migrations rodam como supabase_admin):
-- busca o jobid pelo nome e usa a forma unschedule(bigint), que NÃO filtra
-- por role.
DO $$
DECLARE
  v_job_id bigint;
BEGIN
  SELECT jobid INTO v_job_id FROM cron.job WHERE jobname = 'pipeline-followup-dispatch';
  IF v_job_id IS NOT NULL THEN
    PERFORM cron.unschedule(v_job_id);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.dispatch_due_pipeline_followups()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url   TEXT;
  v_token TEXT;
  v_row   RECORD;
BEGIN
  SELECT
    MAX(decrypted_secret) FILTER (WHERE name = 'storage_supabase_url'),
    MAX(decrypted_secret) FILTER (WHERE name = 'internal_function_token')
  INTO v_url, v_token
  FROM vault.decrypted_secrets
  WHERE name IN ('storage_supabase_url', 'internal_function_token');

  IF v_url IS NULL OR v_token IS NULL THEN
    RAISE WARNING '[dispatch_due_pipeline_followups] vault sem storage_supabase_url/internal_function_token -- pulando esta rodada';
    RETURN;
  END IF;

  -- Até 200 por rodada (mesmo teto de segurança dos crons de descarte) --
  -- a revalidação completa (estágio, resposta nova, teto de volume) é
  -- feita do lado Deno (processFollowupDue, Task 6), aqui só filtra o
  -- óbvio (pending + vencido) pra não disparar uma rajada de HTTP calls
  -- maior que o necessário por rodada.
  FOR v_row IN
    SELECT id FROM public.pipeline_followup_schedule
    WHERE status = 'pending' AND scheduled_for <= now()
    ORDER BY scheduled_for
    LIMIT 200
  LOOP
    PERFORM net.http_post(
      url     := v_url || '/functions/v1/trigger-processor',
      body    := jsonb_build_object('event', 'pipeline_followup_due', 'schedule_id', v_row.id::text),
      headers := jsonb_build_object('Content-Type', 'application/json', 'X-Internal-Token', v_token)
    );
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.dispatch_due_pipeline_followups() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_due_pipeline_followups() TO service_role;

-- A cada 5 minutos -- folgado o suficiente pra não sobrecarregar, apertado
-- o suficiente pra um delay_hours curto (testes ao vivo, Task 14) ainda
-- ser observável num tempo razoável.
SELECT cron.schedule('pipeline-followup-dispatch', '*/5 * * * *', 'SELECT public.dispatch_due_pipeline_followups();');
```

- [ ] **Step 4: Dry-run da migration + verificação (tem que passar)**

```bash
(echo "BEGIN;"; cat /root/554_pipeline_followup_cron.sql; cat /root/verify_554.sql; echo "ROLLBACK;") | docker exec -i dizpara_supabase-db-1 psql -U supabase_admin -d postgres
```

Expected: PASS — consulta 1 com `pipeline-followup-dispatch | */5 * * * *`; consulta 2 com `t`. **Depois do ROLLBACK, confirme fora da transação de teste que NENHUM job novo ficou duplicado** (a lição do CLAUDE.md sobre `cron.unschedule` — aqui já corrigida usando `unschedule(bigint)`, mas vale confirmar com `SELECT count(*) FROM cron.job WHERE jobname='pipeline-followup-dispatch'` depois da aplicação real na Task 15).

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/554_pipeline_followup_cron.sql
git commit -m "feat(db): cron de despacho do follow-up vencido (migration 554)" -- supabase/migrations/554_pipeline_followup_cron.sql
git show --stat HEAD
```

---

### Task 8: Fiação em `trigger-processor/index.ts`

**Files:**
- Modify: `supabase/functions/trigger-processor/index.ts` (imports ~linha 27; dispatch ~linha 270)

`index.ts` não é importável em teste (sobe o servidor HTTP no import) — toda a lógica nova já está testada nos módulos `pipeline-followup-*.ts`. Esta task só fia; a prova é `deno check` sem erro novo + teste manual da assinatura real de `actionSendWhatsApp` antes de usar.

- [ ] **Step 1: Confirmar a assinatura real de `actionSendWhatsApp` (este plano assumiu, não confirmou ao vivo)**

Run: `grep -n "^async function actionSendWhatsApp" supabase/functions/trigger-processor/index.ts`
Expected: uma linha tipo `async function actionSendWhatsApp(supabase: ..., trigger: Trigger, lead: Lead) {`. **Se os parâmetros divergirem do assumido** (`supabase, trigger, lead`), ajuste os objetos `Trigger`-shaped sintéticos no Step 3 abaixo pra bater com a assinatura real antes de prosseguir — não adivinhe, confirme a linha real primeiro.

- [ ] **Step 2: Capturar o baseline do `deno check` ANTES de editar**

Run: `deno check --config supabase/functions/deno.json supabase/functions/trigger-processor/index.ts 2>&1 | tail -n 3 > "$SCRATCH/deno-check-trigger-baseline-plano3.txt"; cat "$SCRATCH/deno-check-trigger-baseline-plano3.txt"`
Expected: anote o `Found N errors.` atual.

- [ ] **Step 3: Imports**

Troque:

```ts
import { isAllowedLeadStatus } from '../_shared/pipeline-stages.ts'
```

por:

```ts
import { isAllowedLeadStatus } from '../_shared/pipeline-stages.ts'
// Follow-up configurável por estágio (Plano 3/3, migrations 552-554).
import { onLeadStatusChanged, processFollowupDue } from './pipeline-followup-handlers.ts'
import type { PipelineFollowupRule } from './pipeline-followup-schema.ts'
```

- [ ] **Step 4: Hook incondicional em `lead_status_changed`**

Localize o bloco (linha ~270, confirme com `grep -n "if (eventType && lead_id && org_id)"`):

```ts
  if (eventType && lead_id && org_id) {
    const didProcess = await processEventTriggersSafe(supabase, {
```

Troque por:

```ts
  if (eventType && lead_id && org_id) {
    // Follow-up por estágio (Plano 3/3): roda SEMPRE que o evento chega,
    // independente de qualquer automação configurada em `triggers` --
    // diferente do resto deste dispatch, que só age se existir uma linha
    // casando em processEventTriggersSafe. Ver "Fatos verificados ao vivo"
    // no plano sobre por que este é o ponto de injeção certo.
    if (eventType === 'lead_status_changed' && old_status && new_status) {
      await onLeadStatusChanged(supabase, { orgId: org_id, leadId: lead_id, oldStatus: old_status, newStatus: new_status }, async (rule: PipelineFollowupRule) => {
        const { data: lead } = await supabase.from('leads').select('*').eq('id', lead_id).maybeSingle()
        if (!lead) return false
        const syntheticTrigger = {
          org_id,
          action_payload: rule.channel_type === 'email'
            ? { email_config_id: rule.email_config_id, subject: 'Follow-up', message: rule.message_body }
            : { instance_id: rule.instance_id, message: rule.message_body, whatsapp_template_id: rule.whatsapp_template_id },
          // deno-lint-ignore no-explicit-any
        } as any
        try {
          if (rule.channel_type === 'email') await actionSendEmail(supabase, syntheticTrigger, lead)
          else await actionSendWhatsApp(supabase, syntheticTrigger, lead)
          return true
        } catch (e) {
          console.error(`[pipeline-followup] envio immediate falhou (rule=${rule.id}, lead=${lead_id}):`, e)
          return false
        }
      }).catch(e => console.error('[pipeline-followup] onLeadStatusChanged falhou:', e))
    }

    const didProcess = await processEventTriggersSafe(supabase, {
```

- [ ] **Step 5: Handler do evento interno `pipeline_followup_due`**

Logo ANTES do bloco do Step 4 (ainda dentro do mesmo handler HTTP, antes do `if (eventType && lead_id && org_id)`), acrescente um branch novo pro evento disparado só pelo cron:

```ts
  if (payload.event === 'pipeline_followup_due' && payload.schedule_id) {
    const outcome = await processFollowupDue(supabase, payload.schedule_id as string, {
      send: async (rule: PipelineFollowupRule) => {
        const { data: schedule } = await supabase.from('pipeline_followup_schedule').select('lead_id').eq('id', payload.schedule_id).maybeSingle()
        if (!schedule) return false
        const { data: lead } = await supabase.from('leads').select('*').eq('id', schedule.lead_id).maybeSingle()
        if (!lead) return false
        const syntheticTrigger = {
          org_id: lead.org_id,
          action_payload: rule.channel_type === 'email'
            ? { email_config_id: rule.email_config_id, subject: 'Follow-up', message: rule.message_body }
            : { instance_id: rule.instance_id, message: rule.message_body, whatsapp_template_id: rule.whatsapp_template_id },
          // deno-lint-ignore no-explicit-any
        } as any
        try {
          if (rule.channel_type === 'email') await actionSendEmail(supabase, syntheticTrigger, lead)
          else await actionSendWhatsApp(supabase, syntheticTrigger, lead)
          return true
        } catch (e) {
          console.error(`[pipeline-followup] envio inactivity falhou (rule=${rule.id}):`, e)
          return false
        }
      },
      volumeLimitCheck: async (orgId: string) => {
        const { data: org } = await supabase.from('organizations').select('plan').eq('id', orgId).maybeSingle()
        const limit = await supabase.rpc('plan_resource_limit', { p_plan: org?.plan ?? '', p_resource: 'pipeline_followup_volume_monthly' })
        const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0)
        const { count } = await supabase.from('pipeline_followup_schedule')
          .select('id', { count: 'exact', head: true })
          .eq('org_id', orgId).eq('status', 'sent').gte('last_sent_at', monthStart.toISOString())
        return (count ?? 0) < (limit.data ?? 0)
      },
    })
    console.log(`[pipeline-followup] schedule_id=${payload.schedule_id} outcome=${outcome}`)
    return new Response(JSON.stringify({ ok: true, outcome }), { headers: { 'Content-Type': 'application/json' } })
  }

```

- [ ] **Step 6: Verificar tipos (sem erro novo)**

Run: `deno check --config supabase/functions/deno.json supabase/functions/trigger-processor/index.ts 2>&1 | tail -n 3`
Expected: `Found N errors.` com o MESMO N do baseline (Step 2) — ou menos.
Run: `deno check --config supabase/functions/deno.json supabase/functions/trigger-processor/index.ts 2>&1 | grep -E "pipeline-followup|onLeadStatusChanged|processFollowupDue" || echo "nenhum erro novo nas linhas tocadas"`
Expected: `nenhum erro novo nas linhas tocadas`.
Run: `deno test --config supabase/functions/deno.json --no-check --allow-env supabase/functions/trigger-processor`
Expected: PASS — todos os `pipeline-followup-*.test.ts` verdes, mais todos os testes já existentes do Plano 1/2.

- [ ] **Step 7: Commit**

```bash
git add supabase/functions/trigger-processor/index.ts
git commit -m "feat(followup): fiacao do follow-up em lead_status_changed e no cron" -- supabase/functions/trigger-processor/index.ts
git show --stat HEAD
```

---

### Task 9: Tipos do frontend (`database.ts`)

**Files:**
- Modify: `src/shared/types/database.ts`

- [ ] **Step 1: Interfaces das 2 tabelas novas**

Depois do bloco de `DbAiPipelineStageRule` (Plano 2), acrescente:

```ts
// Follow-up configurável por estágio do pipeline (migration 552, Plano 3/3).
export interface DbPipelineFollowupRule {
  id: string
  org_id: string
  status: string
  trigger_type: 'immediate' | 'inactivity'
  delay_hours: number | null
  repeat_interval_hours: number | null
  max_attempts: number
  channel_type: 'email' | 'whatsapp'
  email_config_id: string | null
  instance_id: string | null
  message_body: string
  whatsapp_template_id: string | null
  is_active: boolean
  created_at: string
  updated_at: string
}

export interface DbPipelineFollowupSchedule {
  id: string
  org_id: string
  lead_id: string
  rule_id: string
  scheduled_for: string
  attempts_sent: number
  status: 'pending' | 'sent' | 'cancelled' | 'exhausted'
  last_sent_at: string | null
  created_at: string
}
```

- [ ] **Step 2: Registrar as 2 tabelas em `Database.Tables`**

Depois do registro de `ai_pipeline_stage_rules` (Plano 2), acrescente:

```ts
      pipeline_followup_rules: TableDef<
        DbPipelineFollowupRule,
        Omit<DbPipelineFollowupRule, 'id' | 'created_at' | 'updated_at' | 'max_attempts' | 'is_active'>
          & Partial<Pick<DbPipelineFollowupRule, 'max_attempts' | 'is_active'>>,
        Partial<Omit<DbPipelineFollowupRule, 'id' | 'org_id' | 'created_at'>>
      >
      // Schedule só é lido pelo cliente (motor escreve via service_role) --
      // mas registra Insert/Update mesmo assim por completude de tipo,
      // nunca efetivamente chamado do frontend.
      pipeline_followup_schedule: TableDef<
        DbPipelineFollowupSchedule,
        Omit<DbPipelineFollowupSchedule, 'id' | 'created_at'>,
        Partial<Omit<DbPipelineFollowupSchedule, 'id' | 'org_id' | 'created_at'>>
      >
```

- [ ] **Step 3: Verificar tipos**

Run: `pnpm exec tsc -b`
Expected: termina sem erro.

- [ ] **Step 4: Commit**

```bash
git add src/shared/types/database.ts
git commit -m "feat(followup): tipos das tabelas de follow-up no frontend" -- src/shared/types/database.ts
git show --stat HEAD
```

---

### Task 10: Helpers puros da UI (`pipelineFollowupRules.ts`)

**Files:**
- Create: `src/features/pipeline/components/pipelineFollowupRules.ts`
- Test: `src/features/pipeline/components/__tests__/pipelineFollowupRules.test.ts`

**Interfaces:**
- Produces: `validateFollowupRuleInput(input)`, `summarizeFollowupRule(input)`, `DEFAULT_FOLLOWUP_RULE_INPUT`, `type FollowupRuleInput`.

- [ ] **Step 1: Write the failing test**

Crie `src/features/pipeline/components/__tests__/pipelineFollowupRules.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import {
  DEFAULT_FOLLOWUP_RULE_INPUT,
  summarizeFollowupRule,
  validateFollowupRuleInput,
  type FollowupRuleInput,
} from '../pipelineFollowupRules'

function input(overrides: Partial<FollowupRuleInput> = {}): FollowupRuleInput {
  return { ...DEFAULT_FOLLOWUP_RULE_INPUT, ...overrides }
}

describe('validateFollowupRuleInput', () => {
  it('regra immediate não exige delay_hours nem repeat_interval_hours', () => {
    expect(validateFollowupRuleInput(input({ trigger_type: 'immediate' }))).toBeNull()
  })

  it('regra inactivity sem delay_hours é inválida', () => {
    expect(validateFollowupRuleInput(input({ trigger_type: 'inactivity', delay_hours: null })))
      .toBe('Informe depois de quantas horas sem resposta o follow-up deve ser enviado.')
  })

  it('regra inactivity com delay_hours <= 0 é inválida', () => {
    expect(validateFollowupRuleInput(input({ trigger_type: 'inactivity', delay_hours: 0 })))
      .toBe('O prazo precisa ser maior que zero.')
  })

  it('channel_type email sem email_config_id é inválido', () => {
    expect(validateFollowupRuleInput(input({ channel_type: 'email', email_config_id: null })))
      .toBe('Escolha uma configuração de e-mail.')
  })

  it('channel_type whatsapp sem instance_id é inválido', () => {
    expect(validateFollowupRuleInput(input({ channel_type: 'whatsapp', instance_id: null })))
      .toBe('Escolha uma conexão de WhatsApp.')
  })

  it('mensagem vazia é inválida', () => {
    expect(validateFollowupRuleInput(input({ message_body: '   ' }))).toBe('Escreva o texto da mensagem.')
  })

  it('mensagem acima de 2000 caracteres é inválida', () => {
    expect(validateFollowupRuleInput(input({ message_body: 'x'.repeat(2001) })))
      .toBe('A mensagem pode ter no máximo 2000 caracteres.')
  })

  it('input válido completo devolve null', () => {
    expect(validateFollowupRuleInput(input({
      trigger_type: 'inactivity', delay_hours: 24, channel_type: 'email', email_config_id: 'cfg-1',
    }))).toBeNull()
  })
})

describe('summarizeFollowupRule', () => {
  it('immediate por e-mail', () => {
    expect(summarizeFollowupRule(input({ trigger_type: 'immediate', channel_type: 'email' })))
      .toBe('Ao entrar no estágio · E-mail')
  })

  it('inactivity por whatsapp com recorrência', () => {
    expect(summarizeFollowupRule(input({
      trigger_type: 'inactivity', delay_hours: 48, channel_type: 'whatsapp',
      repeat_interval_hours: 24, max_attempts: 3,
    }))).toBe('48h sem resposta · WhatsApp · repete a cada 24h, até 3x')
  })

  it('inactivity sem recorrência (tiro único)', () => {
    expect(summarizeFollowupRule(input({ trigger_type: 'inactivity', delay_hours: 12, channel_type: 'email', repeat_interval_hours: null })))
      .toBe('12h sem resposta · E-mail')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run src/features/pipeline/components/__tests__/pipelineFollowupRules.test.ts`
Expected: FAIL — `Failed to resolve import "../pipelineFollowupRules"`.

- [ ] **Step 3: Write minimal implementation**

Crie `src/features/pipeline/components/pipelineFollowupRules.ts`:

```ts
import type { DbPipelineFollowupRule } from '@/shared/types/database'

export const FOLLOWUP_MESSAGE_MAX = 2000

export interface FollowupRuleInput {
  trigger_type: 'immediate' | 'inactivity'
  delay_hours: number | null
  repeat_interval_hours: number | null
  max_attempts: number
  channel_type: 'email' | 'whatsapp'
  email_config_id: string | null
  instance_id: string | null
  message_body: string
}

export const DEFAULT_FOLLOWUP_RULE_INPUT: Readonly<FollowupRuleInput> = {
  trigger_type: 'immediate',
  delay_hours: null,
  repeat_interval_hours: null,
  max_attempts: 1,
  channel_type: 'email',
  email_config_id: null,
  instance_id: null,
  message_body: '',
}

export function validateFollowupRuleInput(input: FollowupRuleInput): string | null {
  if (input.trigger_type === 'inactivity') {
    if (input.delay_hours === null) return 'Informe depois de quantas horas sem resposta o follow-up deve ser enviado.'
    if (input.delay_hours <= 0) return 'O prazo precisa ser maior que zero.'
  }
  if (input.channel_type === 'email' && !input.email_config_id) return 'Escolha uma configuração de e-mail.'
  if (input.channel_type === 'whatsapp' && !input.instance_id) return 'Escolha uma conexão de WhatsApp.'
  if (input.message_body.trim() === '') return 'Escreva o texto da mensagem.'
  if (input.message_body.length > FOLLOWUP_MESSAGE_MAX) return `A mensagem pode ter no máximo ${FOLLOWUP_MESSAGE_MAX} caracteres.`
  return null
}

const CHANNEL_LABELS: Record<FollowupRuleInput['channel_type'], string> = { email: 'E-mail', whatsapp: 'WhatsApp' }

export function summarizeFollowupRule(input: FollowupRuleInput): string {
  const channel = CHANNEL_LABELS[input.channel_type]
  if (input.trigger_type === 'immediate') return `Ao entrar no estágio · ${channel}`
  const base = `${input.delay_hours}h sem resposta · ${channel}`
  if (!input.repeat_interval_hours) return base
  return `${base} · repete a cada ${input.repeat_interval_hours}h, até ${input.max_attempts}x`
}

export type FollowupRuleRow = Omit<DbPipelineFollowupRule, 'created_at' | 'updated_at'>

export function toFollowupRuleUpsertRow(orgId: string, status: string, input: FollowupRuleInput, ruleId?: string): Partial<FollowupRuleRow> {
  return {
    ...(ruleId ? { id: ruleId } : {}),
    org_id: orgId,
    status,
    trigger_type: input.trigger_type,
    delay_hours: input.trigger_type === 'inactivity' ? input.delay_hours : null,
    repeat_interval_hours: input.trigger_type === 'inactivity' ? input.repeat_interval_hours : null,
    max_attempts: input.max_attempts,
    channel_type: input.channel_type,
    email_config_id: input.channel_type === 'email' ? input.email_config_id : null,
    instance_id: input.channel_type === 'whatsapp' ? input.instance_id : null,
    message_body: input.message_body.trim(),
    is_active: true,
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run src/features/pipeline/components/__tests__/pipelineFollowupRules.test.ts`
Expected: PASS — `11 passed`.

- [ ] **Step 5: Commit**

```bash
git add src/features/pipeline/components/pipelineFollowupRules.ts "src/features/pipeline/components/__tests__/pipelineFollowupRules.test.ts"
git commit -m "feat(followup): helpers puros de validacao e resumo da regra" -- src/features/pipeline/components/pipelineFollowupRules.ts "src/features/pipeline/components/__tests__/pipelineFollowupRules.test.ts"
git show --stat HEAD
```

---

### Task 11: Hook `usePipelineFollowupRules.ts`

**Files:**
- Create: `src/features/pipeline/hooks/usePipelineFollowupRules.ts`

Wrapper fino sobre o cliente Supabase (sem lógica própria além de chamar `validateFollowupRuleInput`/`toFollowupRuleUpsertRow`, já testados na Task 10) — sem teste unitário; a prova é `tsc -b` + a verificação ao vivo da Task 16.

- [ ] **Step 1: Write the implementation**

Crie `src/features/pipeline/hooks/usePipelineFollowupRules.ts`:

```ts
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'
import {
  toFollowupRuleUpsertRow,
  validateFollowupRuleInput,
  type FollowupRuleInput,
  type FollowupRuleRow,
} from '../components/pipelineFollowupRules'

export function followupRulesQueryKey(orgId: string | undefined, status: string | undefined) {
  return ['pipeline-followup-rules', orgId, status] as const
}

export function usePipelineFollowupRules(orgId: string | undefined, status: string | undefined) {
  return useQuery<FollowupRuleRow[]>({
    queryKey: followupRulesQueryKey(orgId, status),
    queryFn: async () => {
      const { data, error } = await supabase
        .from('pipeline_followup_rules')
        .select('id, org_id, status, trigger_type, delay_hours, repeat_interval_hours, max_attempts, channel_type, email_config_id, instance_id, message_body, whatsapp_template_id, is_active')
        .eq('org_id', orgId as string)
        .eq('status', status as string)
      if (error) throw error
      return (data ?? []) as FollowupRuleRow[]
    },
    enabled: !!orgId && !!status,
  })
}

export function useSaveFollowupRule(orgId: string | undefined, status: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (params: { input: FollowupRuleInput; ruleId?: string }) => {
      if (!orgId || !status) throw new Error('Organização ou estágio não encontrado')
      const validationError = validateFollowupRuleInput(params.input)
      if (validationError) throw new Error(validationError)
      const { error } = await supabase
        .from('pipeline_followup_rules')
        .upsert(toFollowupRuleUpsertRow(orgId, status, params.input, params.ruleId))
      if (error) throw new Error(error.message)
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: followupRulesQueryKey(orgId, status) }),
  })
}

export function useDeleteFollowupRule(orgId: string | undefined, status: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (ruleId: string) => {
      const { error } = await supabase.from('pipeline_followup_rules').delete().eq('id', ruleId)
      if (error) throw new Error(error.message)
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: followupRulesQueryKey(orgId, status) }),
  })
}

export function useToggleFollowupRule(orgId: string | undefined, status: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (params: { ruleId: string; isActive: boolean }) => {
      const { error } = await supabase.from('pipeline_followup_rules').update({ is_active: params.isActive }).eq('id', params.ruleId)
      if (error) throw new Error(error.message)
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: followupRulesQueryKey(orgId, status) }),
  })
}
```

- [ ] **Step 2: Verificar tipos**

Run: `pnpm exec tsc -b`
Expected: termina sem erro.

- [ ] **Step 3: Commit**

```bash
git add src/features/pipeline/hooks/usePipelineFollowupRules.ts
git commit -m "feat(followup): hooks de CRUD das regras de follow-up" -- src/features/pipeline/hooks/usePipelineFollowupRules.ts
git show --stat HEAD
```

---

### Task 12: `PipelineFollowupRuleForm.tsx` (formulário, apresentacional)

**Files:**
- Create: `src/features/pipeline/components/PipelineFollowupRuleForm.tsx`
- Test: `src/features/pipeline/components/__tests__/PipelineFollowupRuleForm.test.tsx`

Mesmo padrão de montagem via `react-dom/client` + `act` do Plano 2 (`AiStageRuleForm.test.tsx`) — `@testing-library/react` não é dependência deste projeto.

- [ ] **Step 1: Write the failing test**

Crie `src/features/pipeline/components/__tests__/PipelineFollowupRuleForm.test.tsx`:

```tsx
import { describe, it, expect, vi } from 'vitest'
import { act, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { PipelineFollowupRuleForm } from '../PipelineFollowupRuleForm'
import { DEFAULT_FOLLOWUP_RULE_INPUT, type FollowupRuleInput } from '../pipelineFollowupRules'

const EMAIL_CONFIGS = [{ id: 'cfg-1', label: 'Principal' }]
const WA_INSTANCES = [{ id: 'inst-1', label: 'Conta oficial' }]

function renderForm(props: Partial<ComponentProps<typeof PipelineFollowupRuleForm>> = {}) {
  const onSave = vi.fn()
  const onCancel = vi.fn()
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(
      <PipelineFollowupRuleForm
        initial={{ ...DEFAULT_FOLLOWUP_RULE_INPUT }}
        isSaving={false}
        emailConfigs={EMAIL_CONFIGS}
        whatsappInstances={WA_INSTANCES}
        onSave={onSave}
        onCancel={onCancel}
        {...props}
      />,
    )
  })
  return { container, onSave, onCancel }
}

function click(el: Element) {
  act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
}

function buttonByText(container: Element, text: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes(text))
  if (!btn) throw new Error(`Botão "${text}" não encontrado`)
  return btn as HTMLButtonElement
}

describe('PipelineFollowupRuleForm', () => {
  it('padrão immediate não mostra campo de prazo', () => {
    const { container } = renderForm()
    expect(container.textContent).not.toContain('Prazo sem resposta')
  })

  it('trocar pra inactivity mostra o campo de prazo', () => {
    const { container } = renderForm({ initial: { ...DEFAULT_FOLLOWUP_RULE_INPUT, trigger_type: 'inactivity', delay_hours: 24 } })
    expect(container.textContent).toContain('Prazo sem resposta')
  })

  it('salvar sem mensagem fica desabilitado', () => {
    const { container } = renderForm()
    expect(buttonByText(container, 'Salvar').disabled).toBe(true)
  })

  it('preencher mensagem e salvar chama onSave com o input válido', () => {
    const { container, onSave } = renderForm({
      initial: { ...DEFAULT_FOLLOWUP_RULE_INPUT, email_config_id: 'cfg-1', message_body: 'Olá {nome}' },
    })
    click(buttonByText(container, 'Salvar'))
    expect(onSave).toHaveBeenCalledTimes(1)
    const saved = onSave.mock.calls[0][0] as FollowupRuleInput
    expect(saved.message_body).toBe('Olá {nome}')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run src/features/pipeline/components/__tests__/PipelineFollowupRuleForm.test.tsx`
Expected: FAIL — `Failed to resolve import "../PipelineFollowupRuleForm"`.

- [ ] **Step 3: Write minimal implementation**

Crie `src/features/pipeline/components/PipelineFollowupRuleForm.tsx`:

```tsx
import { useId, useState } from 'react'
import { Button } from '@/shared/ui/button'
import {
  FOLLOWUP_MESSAGE_MAX,
  validateFollowupRuleInput,
  type FollowupRuleInput,
} from './pipelineFollowupRules'

type Option = { id: string; label: string }

type Props = {
  initial: FollowupRuleInput
  isSaving: boolean
  emailConfigs: Option[]
  whatsappInstances: Option[]
  onSave: (input: FollowupRuleInput) => void
  onCancel: () => void
}

export function PipelineFollowupRuleForm({ initial, isSaving, emailConfigs, whatsappInstances, onSave, onCancel }: Props) {
  const [input, setInput] = useState<FollowupRuleInput>(initial)
  const messageId = useId()
  const validationError = validateFollowupRuleInput(input)

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <label className="text-xs font-medium text-muted-foreground">Quando enviar</label>
        <div className="flex gap-2">
          <Button type="button" variant={input.trigger_type === 'immediate' ? 'default' : 'outline'} size="sm"
            onClick={() => setInput(prev => ({ ...prev, trigger_type: 'immediate', delay_hours: null, repeat_interval_hours: null }))}>
            Ao entrar no estágio
          </Button>
          <Button type="button" variant={input.trigger_type === 'inactivity' ? 'default' : 'outline'} size="sm"
            onClick={() => setInput(prev => ({ ...prev, trigger_type: 'inactivity', delay_hours: prev.delay_hours ?? 24 }))}>
            Depois de X sem resposta
          </Button>
        </div>
      </div>

      {input.trigger_type === 'inactivity' && (
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">Prazo sem resposta (horas)</label>
          <input
            type="number" min={1}
            value={input.delay_hours ?? ''}
            onChange={e => setInput(prev => ({ ...prev, delay_hours: e.target.value === '' ? null : Number(e.target.value) }))}
            className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
          />
          <label className="text-xs font-medium text-muted-foreground">Repetir a cada (horas, opcional)</label>
          <input
            type="number" min={1}
            value={input.repeat_interval_hours ?? ''}
            onChange={e => setInput(prev => ({ ...prev, repeat_interval_hours: e.target.value === '' ? null : Number(e.target.value) }))}
            className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
          />
          <label className="text-xs font-medium text-muted-foreground">Máximo de tentativas</label>
          <input
            type="number" min={1}
            value={input.max_attempts}
            onChange={e => setInput(prev => ({ ...prev, max_attempts: Math.max(1, Number(e.target.value)) }))}
            className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
          />
        </div>
      )}

      <div className="space-y-1.5">
        <label className="text-xs font-medium text-muted-foreground">Canal</label>
        <div className="flex gap-2">
          <Button type="button" variant={input.channel_type === 'email' ? 'default' : 'outline'} size="sm"
            onClick={() => setInput(prev => ({ ...prev, channel_type: 'email', instance_id: null }))}>
            E-mail
          </Button>
          <Button type="button" variant={input.channel_type === 'whatsapp' ? 'default' : 'outline'} size="sm"
            onClick={() => setInput(prev => ({ ...prev, channel_type: 'whatsapp', email_config_id: null }))}>
            WhatsApp
          </Button>
        </div>
        {input.channel_type === 'email' ? (
          <select
            value={input.email_config_id ?? ''}
            onChange={e => setInput(prev => ({ ...prev, email_config_id: e.target.value || null }))}
            className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
          >
            <option value="">Selecione uma configuração</option>
            {emailConfigs.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        ) : (
          <select
            value={input.instance_id ?? ''}
            onChange={e => setInput(prev => ({ ...prev, instance_id: e.target.value || null }))}
            className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
          >
            <option value="">Selecione uma conexão</option>
            {whatsappInstances.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        )}
      </div>

      <div className="space-y-1.5">
        <label htmlFor={messageId} className="text-xs font-medium text-muted-foreground">Mensagem</label>
        <textarea
          id={messageId}
          value={input.message_body}
          onChange={e => setInput(prev => ({ ...prev, message_body: e.target.value }))}
          rows={5}
          maxLength={FOLLOWUP_MESSAGE_MAX}
          placeholder="Ex.: Oi {nome}, tudo bem? Ainda tem interesse em avançar?"
          className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
        />
        {validationError && <p className="text-xs text-destructive">{validationError}</p>}
      </div>

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={isSaving}>Cancelar</Button>
        <Button type="button" size="sm" onClick={() => onSave(input)} disabled={isSaving || validationError !== null}>
          Salvar
        </Button>
      </div>
    </div>
  )
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run src/features/pipeline/components/__tests__/PipelineFollowupRuleForm.test.tsx`
Expected: PASS — `5 passed`.
Run: `pnpm exec tsc -b`
Expected: sem erro.

- [ ] **Step 5: Commit**

```bash
git add src/features/pipeline/components/PipelineFollowupRuleForm.tsx "src/features/pipeline/components/__tests__/PipelineFollowupRuleForm.test.tsx"
git commit -m "feat(followup): formulario de regra de follow-up por estagio" -- src/features/pipeline/components/PipelineFollowupRuleForm.tsx "src/features/pipeline/components/__tests__/PipelineFollowupRuleForm.test.tsx"
git show --stat HEAD
```

---

### Task 13: Montar a seção em `PipelineStagesSheet.tsx`

**Files:**
- Modify: `src/features/pipeline/components/PipelineStagesSheet.tsx`

Container (dados + toasts) usando os hooks/form já testados. Prova: `tsc -b` + lint + Task 16 (verificação ao vivo).

- [ ] **Step 1: Explorar o ponto de montagem real**

Run: `grep -n "editingStage\|DialogContent\|export function PipelineStagesSheet" src/features/pipeline/components/PipelineStagesSheet.tsx | head -20`

Expected: confirma onde o editor de UM estágio específico renderiza (label/cor/posição, do Plano 1) — a seção de follow-up entra como um bloco adicional dentro desse MESMO editor, só visível quando `isStageEligibleForFollowup(stage.status)` (reusar `isAiOriginTag`-like import do schema do Plano 3, ou reimplementar a checagem local já que `isStageEligibleForFollowup` vive no backend Deno — **duplicar a constante** `['descartado', 'vendido']` no frontend é aceitável aqui, mesmo padrão já usado entre `AI_LOCKED_STAGES` (Plano 2, `aiStageRules.ts`) e este módulo, nenhum dos dois importa do backend).

- [ ] **Step 2: Implementar**

Dentro do bloco de edição de um estágio específico (identificado no Step 1), adicione:

```tsx
import { useState } from 'react'
import { toast } from 'sonner'
import { useQuery } from '@tanstack/react-query'
import { useOrg } from '@/app/providers/OrgContext'
import { supabase } from '@/shared/lib/supabase'
import { PipelineFollowupRuleForm } from './PipelineFollowupRuleForm'
import { DEFAULT_FOLLOWUP_RULE_INPUT } from './pipelineFollowupRules'
import {
  usePipelineFollowupRules,
  useSaveFollowupRule,
  useDeleteFollowupRule,
  useToggleFollowupRule,
} from '../hooks/usePipelineFollowupRules'

// Mesmo recorte de terminal do backend (ai_pipeline_stage_rules/AI_LOCKED_STAGES
// no Plano 2 já duplicam a mesma constante do lado frontend -- consistente).
const FOLLOWUP_LOCKED_STAGES = new Set(['descartado', 'vendido'])

// Este projeto não tem um hook compartilhado pra email_configs/
// whatsapp_instances -- Automations.tsx:302-303 busca direto via
// supabase.from(...) inline, sem abstração. Segue o mesmo padrão aqui,
// mas via useQuery (convenção já usada pelos hooks da Task 11, mais
// idiomático que Promise.allSettled cru pra uma feature nova).
function useEmailConfigOptions(orgId: string | undefined) {
  return useQuery({
    queryKey: ['email-configs-options', orgId],
    queryFn: async () => {
      const { data, error } = await supabase.from('email_configs').select('id, name, from_email').eq('org_id', orgId as string)
      if (error) throw error
      return (data ?? []).map(c => ({ id: c.id, label: c.name || c.from_email }))
    },
    enabled: !!orgId,
  })
}

function useWhatsappInstanceOptions(orgId: string | undefined) {
  return useQuery({
    queryKey: ['whatsapp-instances-options', orgId],
    queryFn: async () => {
      const { data, error } = await supabase.from('whatsapp_instances').select('id, instance_name, phone_number').eq('org_id', orgId as string)
      if (error) throw error
      return (data ?? []).map(i => ({ id: i.id, label: i.instance_name || i.phone_number || i.id }))
    },
    enabled: !!orgId,
  })
}

function PipelineFollowupSection({ status }: { status: string }) {
  const { org } = useOrg()
  const orgId = org?.id
  const { data: rules = [] } = usePipelineFollowupRules(orgId, status)
  const { data: emailConfigs = [] } = useEmailConfigOptions(orgId)
  const { data: whatsappInstances = [] } = useWhatsappInstanceOptions(orgId)
  const saveRule = useSaveFollowupRule(orgId, status)
  const deleteRule = useDeleteFollowupRule(orgId, status)
  const toggleRule = useToggleFollowupRule(orgId, status)
  const [editingRuleId, setEditingRuleId] = useState<string | null | 'new'>(null)

  if (FOLLOWUP_LOCKED_STAGES.has(status)) return null

  return (
    <div className="space-y-2 border-t pt-3 mt-3">
      <p className="text-xs font-medium text-muted-foreground">Follow-up automático</p>
      {rules.map(rule => (
        <div key={rule.id} className="flex items-center gap-2 text-xs rounded-lg border px-2 py-1.5">
          <span className="flex-1 truncate">{rule.channel_type === 'email' ? 'E-mail' : 'WhatsApp'} — {rule.trigger_type === 'immediate' ? 'imediato' : `${rule.delay_hours}h`}</span>
          <button type="button" onClick={() => toggleRule.mutate({ ruleId: rule.id, isActive: !rule.is_active })} className="underline">
            {rule.is_active ? 'Pausar' : 'Ativar'}
          </button>
          <button type="button" onClick={() => deleteRule.mutate(rule.id)} className="underline text-destructive">Excluir</button>
        </div>
      ))}
      {editingRuleId === 'new' ? (
        <PipelineFollowupRuleForm
          initial={{ ...DEFAULT_FOLLOWUP_RULE_INPUT }}
          isSaving={saveRule.isPending}
          emailConfigs={emailConfigs}
          whatsappInstances={whatsappInstances}
          onSave={(input) => saveRule.mutate({ input }, {
            onSuccess: () => { toast.success('Regra de follow-up salva.'); setEditingRuleId(null) },
            onError: (e: Error) => toast.error(e.message),
          })}
          onCancel={() => setEditingRuleId(null)}
        />
      ) : (
        <button type="button" className="text-xs underline" onClick={() => setEditingRuleId('new')}>+ Adicionar follow-up</button>
      )}
    </div>
  )
}
```

Monte `<PipelineFollowupSection status={stage.status} />` dentro do editor de estágio já existente (ponto exato confirmado no Step 1). Confirme os nomes reais das colunas (`instance_name`/`phone_number`/`name`/`from_email`) contra `DbEmailConfig`/`DbWhatsAppInstance` em `src/shared/types/database.ts` antes de colar — os dois tipos já existem no projeto desde antes do Plano 1.

- [ ] **Step 3: Verificar tipos e lint**

Run: `pnpm exec tsc -b`
Expected: sem erro.
Run: `pnpm exec eslint src/features/pipeline/components/PipelineStagesSheet.tsx`
Expected: sem erro novo.

- [ ] **Step 4: Commit**

```bash
git add src/features/pipeline/components/PipelineStagesSheet.tsx
git commit -m "feat(followup): secao de follow-up automatico no editor de estagio" -- src/features/pipeline/components/PipelineStagesSheet.tsx
git show --stat HEAD
```

---

### Task 14: Documentação (`ARQUITETURA.md`, `README.md`)

**Files:**
- Modify: `docs/ARQUITETURA.md` (depois do parágrafo da IA qualificadora por ferramentas, Plano 2)
- Modify: `README.md`

- [ ] **Step 1: ARQUITETURA.md**

Acrescente um parágrafo depois do parágrafo "IA qualificadora por ferramentas" (Plano 2):

```markdown
**Follow-up configurável por estágio (Plano 3/3, migrations 552-554)**: cada estágio do pipeline (exceto `descartado`/`vendido`) pode ter regras de follow-up automático — `immediate` (dispara ao entrar no estágio, reusa o evento `lead_status_changed` já existente desde a migration 060) ou `inactivity` (dispara depois de N horas sem o lead responder, com recorrência opcional até um teto de tentativas). Um canal por regra (e-mail ou uma conexão WhatsApp específica, oficial ou não-oficial) — reusa `actionSendEmail`/`actionSendWhatsApp` já existentes, nunca duplica guard de SMTP/janela Meta/template. O caminho `inactivity` usa uma tabela de agendamento (`pipeline_followup_schedule`) processada por um cron novo (`dispatch_due_pipeline_followups`, mesmo molde dos crons de auto-descarte 089/096) que dispara um evento interno (`pipeline_followup_due`) pro `trigger-processor`, que revalida tudo de novo no momento do envio (lead ainda no mesmo estágio? sem resposta nova?) antes de mandar. Limite de plano com 2 dimensões: quantidade de regras ativas (trigger de banco) e volume de envios por mês (enforçado no momento do envio).
```

- [ ] **Step 2: README.md**

Troque:

```markdown
- Qualificação de leads por IA a partir das respostas do WhatsApp — com modo opcional em que a IA organiza o funil sozinha (move estágio, aplica tag, anota, corrige dados) seguindo regras por estágio configuradas em Configurações
```

por:

```markdown
- Qualificação de leads por IA a partir das respostas do WhatsApp — com modo opcional em que a IA organiza o funil sozinha (move estágio, aplica tag, anota, corrige dados) seguindo regras por estágio configuradas em Configurações
- Follow-up automático por estágio do pipeline (e-mail ou WhatsApp oficial/não-oficial), imediato ou por inatividade com recorrência configurável
```

- [ ] **Step 3: Commit**

```bash
git add docs/ARQUITETURA.md README.md
git commit -m "docs(followup): documenta o follow-up configuravel por estagio" -- docs/ARQUITETURA.md README.md
git show --stat HEAD
```

---

### Task 15: Gate de verificação local + Review por severidade

**Files:** nenhum (só comandos + correções apontadas pela review).

- [ ] **Step 1: Suíte Deno inteira contra o baseline**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions 2>&1 | tail -n 40`
Expected: `passed` = N do baseline (capturar antes da Task 3, mesmo processo do Plano 2) + todos os novos testes de `pipeline-followup-*.ts`. Nenhuma falha em arquivo `pipeline-followup-*`.

- [ ] **Step 2: Frontend**

Run: `pnpm test` — Expected: todos passam (inclui os novos de `pipelineFollowupRules`/`PipelineFollowupRuleForm`).
Run: `pnpm build` — Expected: `tsc -b && vite build` limpos, `postbuild` termina.

- [ ] **Step 3: Disparar os revisores em paralelo (5 agentes, mesma disciplina do Plano 2)**

Escopo: `git diff <commit-antes-da-Task-1>..HEAD --stat`. Mesmos 5 agentes (`database-reviewer`, `security-reviewer`, `silent-failure-hunter`, `typescript-reviewer`, `react-reviewer`), cada um com os arquivos relevantes desta feature + os itens do Review Focus do topo deste plano nomeados explicitamente no prompt. Checar em especial: a corrida entre o cancelamento reativo (Task 5) e o cron já ter lido a linha (Task 6 já tem defesa, mas a review deve confirmar que é suficiente); se o `syntheticTrigger` passado pra `actionSendEmail`/`actionSendWhatsApp` (Task 8) tem todos os campos que essas funções realmente leem (não só os assumidos neste plano); se a query de volume mensal (Task 8) usa o fuso horário certo.

- [ ] **Step 4: Corrigir CRITICAL e HIGH (MEDIUM quando viável)**

Mesmo processo do Plano 2: RED→correção→GREEN→commit próprio com pathspec, mensagem `fix(followup): <achado> (review)`. Migration tocada → refazer o dry-run antes de seguir.

- [ ] **Step 5: Refazer os Steps 1-2 inteiros**

Expected: tudo verde de novo.

---

### Task 16: Deploy + Verificação ao vivo

**Files:** nenhum novo. Só com autorização explícita do dono pra deploy em produção.

- [ ] **Step 1: Push**

Run: `git status --short && git push origin main`

- [ ] **Step 2: Migrations 552-554 — dry-run final + aplicação real, nesta ORDEM**

Mesmo processo de dry-run-depois-apply-depois-verifica do Plano 2, pras 3 migrations em sequência (552 antes de 553 porque 553 testa o limite contra a tabela da 552; 554 antes do deploy da Edge Function, mas o cron só vai ter efeito real depois do Step 4 abaixo subir o handler novo — um disparo do cron nesse intervalo faz `pg_net.http_post` pra um evento que o `trigger-processor` ainda não reconhece, cai num branch inexistente e não quebra nada, só não processa; aceitável, mesmo padrão de outros deploys sequenciais deste projeto).

- [ ] **Step 3: Drift de `_shared` por hash + baseline de saúde**

Mesmo processo do Plano 2 (`index.ts` não importa nenhum `_shared/` novo nesta feature — só os 3 módulos `pipeline-followup-*.ts` novos, que são exclusivos de `trigger-processor`, sem necessidade de comparar hash de `_shared`).

- [ ] **Step 4: Upload das Edge Functions**

Backup + sobe `trigger-processor/index.ts` + os 3 arquivos `pipeline-followup-{schema,schedule,handlers}.ts` (NUNCA `pipeline-followup-test-fakes.ts` nem `*.test.ts`). Confirma md5sum igual local×servidor.

- [ ] **Step 5: Reiniciar + health-check**

Mesmo processo do Plano 2 (`docker compose ... restart functions` + repetir baseline + `docker logs` sem erro de boot).

- [ ] **Step 6: Frontend**

`deploymentUrl` do `dizpara-front` + confirmar por conteúdo real do chunk (a seção nova vive dentro do chunk de `Pipeline`/`PipelineStagesSheet`, não `Settings` — confirmar `grep` pela string `pipeline_followup_rules` no chunk certo).

- [ ] **Step 7: Verificação ao vivo na org "DizPara Admin"**

1. Criar uma regra `immediate` por e-mail num estágio de teste; mover um lead de teste pra lá; confirmar e-mail enviado de verdade (ou ao menos tentativa logada) e linha `status='sent'` em `pipeline_followup_schedule`.
2. Criar uma regra `inactivity` com `delay_hours` bem curto (pra o cron de 5 minutos conseguir observar em tempo de teste — ajustar temporariamente `scheduled_for` direto no banco pra simular "já vencido" é aceitável, documentar isso no resultado); confirmar que o cron processa, envia, e marca `exhausted`/`rescheduled` conforme configurado.
3. Mandar uma resposta do lead antes do prazo vencer; confirmar que o agendamento foi cancelado (não enviou).
4. Mover o lead de estágio antes do prazo vencer; confirmar o mesmo.
5. Checar `cron.job`/`pg_cron` não duplicou o job (mesma lição do CLAUDE.md sobre `cron.unschedule`).
6. Limpar os dados de teste (regras, agendamentos, restaurar o lead).
7. Registrar o resultado na memória do projeto.
