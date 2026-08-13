# Campanhas Recorrentes — Plano de Implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Permitir que uma campanha (prospecção, marketing, sequência, e-mail ou WhatsApp — incluindo grupos) seja marcada como **recorrente** (diária/semanal/mensal + intervalo + horário), gerando automaticamente uma campanha nova por ocorrência, respeitando todas as regras de disparo/anti-ban/cota já existentes, com estatísticas agregadas por recorrência.

**Architecture:** Uma tabela `campaign_schedules` guarda a regra de recorrência + o template da campanha + a definição de público (re-resolvível). Um cron a cada 5 minutos chama uma Edge Function nova (`create-campaign-occurrences`) que materializa a próxima ocorrência como uma linha comum de `campaigns` com `status='agendada'` — e o dispatcher que **já existe** (`auto-resume-campaigns`) cuida do resto. Toda ocorrência pulada (sobreposição, cota, público vazio) é registrada em `campaign_schedule_runs` para a UI explicar "por que não disparou".

**Tech Stack:** PostgreSQL/PL-pgSQL (migrations + triggers + RPCs), Deno Edge Functions, React 18 + TypeScript + TanStack Query + Tailwind (frontend existente).

---

## Contexto (não repetir nas tarefas — leia antes de começar)

Hoje, para repetir um disparo (ex.: chave PIX todo mês), o usuário recria ou duplica a campanha manualmente. `handleDuplicate` (`src/pages/Campaigns.tsx:342-367`) nem copia destinatário. A causa raiz: o público de uma campanha é um **snapshot congelado** — os 4 modos de seleção do `CampaignCreateModal` colapsam tudo num `Set<string>` de IDs gravado em `campaign_recipients`, sem persistir a consulta (nem `smart_list_id`, nem filtro).

**Decisões já tomadas pelo usuário (não reabrir):**
1. Uma campanha **nova** por ocorrência (preserva stats/eventos/nota de saúde).
2. Regra = diária | semanal | mensal + intervalo N + horário. Dia 31 em fevereiro cai no último dia do mês.
3. Sobreposição de sequência → pular a ocorrência e avisar.
4. Cota de WhatsApp esgotada → pular, avisar com link de upgrade, manter a recorrência armada.

**Bug latente descoberto na pesquisa (por isso a Tarefa 1 vem antes de tudo):** `campaign_recipients` tem em produção um índice único não-parcial `campaign_recipients_dedup (campaign_id, lead_id)` que a migration 124 pretendia ter substituído mas dropou o nome errado (constraint em vez de índice). Isso bloqueia silenciosamente destinatários em steps 2+ de sequência. Nunca estourou porque produção tem 0 campanhas de sequência hoje. Precisa ser corrigido antes de qualquer sequência recorrente funcionar.

**O que é reusado sem tocar:** `auto-resume-campaigns/index.ts` (dispatcher `'agendada'`), `send-whatsapp`/`send-email` (todo anti-ban, cota, work hours), cron `dizpara-resume-next-batch` (`* * * * *`).

---

## Tarefa 1: Corrigir índice de dedup órfão em `campaign_recipients`

**Files:**
- Create: `supabase/migrations/448_fix_campaign_recipients_dedup_index.sql`

- [ ] **Passo 1: Escrever a migration**

```sql
-- 448_fix_campaign_recipients_dedup_index.sql
--
-- A migration 124_sequence_critical_fixes.sql pretendia substituir o índice
-- único não-parcial "campaign_recipients_dedup" (criado em 001_initial.sql:159)
-- por dois índices parciais: uq_campaign_recipients_root (WHERE step_id IS NULL)
-- e uq_campaign_recipients_step (WHERE step_id IS NOT NULL). Mas a 124 dropou
-- "campaign_recipients_campaign_id_lead_id_key" (nome de CONSTRAINT) em vez de
-- "campaign_recipients_dedup" (nome do ÍNDICE real). Verificado ao vivo em
-- produção em 2026-08-12: o índice antigo sobreviveu.
--
-- Consequência: o mesmo lead não pode aparecer em (campaign_id, lead_id) mais
-- de uma vez em NENHUM step -- inclusive quando step_id difere. Uma campanha de
-- sequência que tenta inserir o lead X no step 2 depois de já tê-lo no step 1
-- falha silenciosamente porque advance-sequence usa
-- upsert({ignoreDuplicates:true}), e o ON CONFLICT DO NOTHING engole o erro.
-- Nunca estourou porque produção tem 0 campanhas de sequência hoje
-- (pré-lançamento). Bloquearia toda sequência recorrente.

DROP INDEX IF EXISTS public.campaign_recipients_dedup;
```

- [ ] **Passo 2: Dry-run em produção (padrão da casa)**

Via SSH: `docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c 'BEGIN;' -f /dev/stdin -c 'ROLLBACK;' < 448_fix_campaign_recipients_dedup_index.sql`
Esperado: sem erros.

- [ ] **Passo 3: Aplicar de verdade e verificar**

```sql
SELECT indexname FROM pg_indexes
WHERE tablename='campaign_recipients' AND indexdef LIKE '%UNIQUE%';
```
Esperado: `campaign_recipients_dedup` NÃO aparece mais; `uq_campaign_recipients_root`, `uq_campaign_recipients_step`, `uq_campaign_recipients_group_root`, `uq_campaign_recipients_group_step`, `campaign_recipients_pkey` continuam.

- [ ] **Passo 4: Commit**

```bash
git add supabase/migrations/448_fix_campaign_recipients_dedup_index.sql
git commit -m "fix(campaigns): remove indice de dedup orfao que bloqueava recipients de sequencia"
```

---

## Tarefa 2: Tabelas `campaign_schedules` + `campaign_schedule_runs` + link em `campaigns`

**Files:**
- Create: `supabase/migrations/449_campaign_schedules.sql`

- [ ] **Passo 1: Escrever a migration completa**

```sql
-- 449_campaign_schedules.sql
--
-- Fundação de dados da feature de Campanhas Recorrentes. Estratégia de
-- template: híbrida -- colunas explícitas pro que o backend filtra/valida/
-- indexa ou precisa de FK; jsonb pro payload opaco copiado no INSERT de
-- campaigns. campaigns já cresceu por ADD COLUMN 17 vezes; espelhar coluna a
-- coluna aqui garantiria drift a cada campo novo de campanha.

CREATE TABLE public.campaign_schedules (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  created_by            uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  name                  text NOT NULL,
  notes                 text,

  -- ── REGRA DE RECORRÊNCIA ────────────────────────────────────────────────
  freq                  text NOT NULL CHECK (freq IN ('daily','weekly','monthly')),
  interval_n            int  NOT NULL DEFAULT 1 CHECK (interval_n BETWEEN 1 AND 30),
  by_weekday            smallint CHECK (by_weekday BETWEEN 0 AND 6),   -- 0=Dom, igual EXTRACT(DOW)
  by_monthday           smallint CHECK (by_monthday BETWEEN 1 AND 31),
  at_time               time NOT NULL DEFAULT '09:00',
  timezone              text NOT NULL DEFAULT 'America/Sao_Paulo',
  starts_on             date NOT NULL DEFAULT ((now() AT TIME ZONE 'America/Sao_Paulo')::date),

  -- ── LIMITES ───────────────────────────────────────────────────────────────
  ends_at               timestamptz,
  max_occurrences       int CHECK (max_occurrences IS NULL OR max_occurrences > 0),

  -- ── ESTADO ────────────────────────────────────────────────────────────────
  enabled               boolean NOT NULL DEFAULT true,
  next_run_at           timestamptz,
  last_run_at           timestamptz,
  last_outcome          text,
  last_message          text,
  run_count             int NOT NULL DEFAULT 0,
  skip_count            int NOT NULL DEFAULT 0,
  consecutive_failures  int NOT NULL DEFAULT 0,
  consecutive_skips     int NOT NULL DEFAULT 0,
  disabled_reason       text CHECK (disabled_reason IS NULL OR disabled_reason IN
                          ('user','max_occurrences','ends_at','consecutive_failures',
                           'consecutive_skips','plan_downgrade')),
  claimed_at            timestamptz,
  notify_on_success     boolean NOT NULL DEFAULT false,

  -- ── PÚBLICO (união discriminada) ──────────────────────────────────────────
  audience_kind           text NOT NULL CHECK (audience_kind IN
                            ('smart_list','lead_group','manual','whatsapp_groups')),
  audience_smart_list_id  uuid REFERENCES public.smart_lists(id) ON DELETE SET NULL,
  audience_filters        jsonb,        -- cópia congelada do SmartListDefinition (fallback)
  audience_lead_group_id  uuid REFERENCES public.lead_groups(id) ON DELETE SET NULL,
  audience_lead_ids       uuid[],       -- modo manual
  audience_wa_groups      jsonb,        -- [{"jid":"...","name":"..."}]
  favorites_user_id       uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  audience_max_recipients int CHECK (audience_max_recipients IS NULL OR audience_max_recipients > 0),
  on_audience_overflow    text NOT NULL DEFAULT 'skip'
                            CHECK (on_audience_overflow IN ('skip','truncate')),

  -- ── TEMPLATE DA CAMPANHA ───────────────────────────────────────────────────
  channel                     text NOT NULL CHECK (channel IN ('email','whatsapp')),
  campaign_type               text NOT NULL CHECK (campaign_type IN ('prospecting','marketing','sequence')),
  whatsapp_instance_id        uuid REFERENCES public.whatsapp_instances(id) ON DELETE SET NULL,
  email_config_id             uuid REFERENCES public.email_configs(id) ON DELETE SET NULL,
  campaign_template           jsonb NOT NULL DEFAULT '{}'::jsonb,
  steps_template              jsonb NOT NULL DEFAULT '[]'::jsonb,
  instance_configs_template   jsonb NOT NULL DEFAULT '[]'::jsonb,
  occurrence_end_after_hours  int,
  est_duration_minutes        int,
  skip_if_instance_busy       boolean NOT NULL DEFAULT false,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT campaign_schedules_rule_shape CHECK (
       (freq = 'daily'   AND by_weekday IS NULL     AND by_monthday IS NULL)
    OR (freq = 'weekly'  AND by_weekday IS NOT NULL AND by_monthday IS NULL)
    OR (freq = 'monthly' AND by_weekday IS NULL     AND by_monthday IS NOT NULL)
  ),
  CONSTRAINT campaign_schedules_audience_shape CHECK (
       (audience_kind = 'smart_list'      AND audience_filters IS NOT NULL)
    OR (audience_kind = 'lead_group'      AND audience_lead_group_id IS NOT NULL)
    OR (audience_kind = 'manual'          AND audience_lead_ids IS NOT NULL
                                          AND array_length(audience_lead_ids,1) BETWEEN 1 AND 5000)
    OR (audience_kind = 'whatsapp_groups' AND jsonb_typeof(audience_wa_groups) = 'array'
                                          AND jsonb_array_length(audience_wa_groups) > 0)
  ),
  CONSTRAINT campaign_schedules_wa_groups_channel CHECK (
    audience_kind <> 'whatsapp_groups' OR channel = 'whatsapp'
  )
);

CREATE INDEX idx_campaign_schedules_due
  ON public.campaign_schedules (next_run_at)
  WHERE enabled AND next_run_at IS NOT NULL;

CREATE INDEX idx_campaign_schedules_org
  ON public.campaign_schedules (org_id, created_at DESC);

-- touch_updated_at() já existe (usado por outras tabelas, ex. migration 234)
CREATE TRIGGER touch_campaign_schedules_updated_at
  BEFORE UPDATE ON public.campaign_schedules
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

ALTER TABLE public.campaign_schedules ENABLE ROW LEVEL SECURITY;

-- Deliberadamente mais restrito que campaigns (que permite INSERT por
-- qualquer membro, migration 144): um schedule é autorização permanente
-- pra gastar cota de WhatsApp indefinidamente, então só owner/admin grava.
CREATE POLICY campaign_schedules_read_org ON public.campaign_schedules
  FOR SELECT TO authenticated USING (org_id = public.my_org_id());

CREATE POLICY campaign_schedules_write_admin ON public.campaign_schedules
  FOR ALL TO authenticated
  USING      (org_id = public.my_org_id() AND public.my_org_role() IN ('owner','admin'))
  WITH CHECK (org_id = public.my_org_id() AND public.my_org_role() IN ('owner','admin'));

-- ── HISTÓRICO DE EXECUÇÃO ────────────────────────────────────────────────────
-- campaign_events.campaign_id é NOT NULL, então uma ocorrência PULADA não tem
-- onde ser registrada. Sem esta tabela, "por que meu PIX não saiu dia 5?" fica
-- sem resposta e a UI não tem como renderizar as puladas.
CREATE TABLE public.campaign_schedule_runs (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id         uuid NOT NULL REFERENCES public.campaign_schedules(id) ON DELETE CASCADE,
  org_id              uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  due_at              timestamptz NOT NULL,
  ran_at              timestamptz NOT NULL DEFAULT now(),
  outcome             text NOT NULL CHECK (outcome IN (
                        'created','skipped_overlap','skipped_quota','skipped_empty_audience',
                        'skipped_no_connection','skipped_subscription','skipped_audience_owner_missing',
                        'skipped_audience_overflow','skipped_stale','error')),
  campaign_id         uuid REFERENCES public.campaigns(id) ON DELETE SET NULL,
  occurrence_number   int,
  recipients_resolved int,
  message             text,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_campaign_schedule_runs_schedule
  ON public.campaign_schedule_runs (schedule_id, ran_at DESC);

ALTER TABLE public.campaign_schedule_runs ENABLE ROW LEVEL SECURITY;

CREATE POLICY campaign_schedule_runs_select ON public.campaign_schedule_runs
  FOR SELECT TO authenticated USING (org_id = public.my_org_id());
-- Sem policy de INSERT/UPDATE/DELETE: só service_role (mesmo padrão de campaign_events)
REVOKE ALL ON public.campaign_schedule_runs FROM PUBLIC;
GRANT SELECT ON public.campaign_schedule_runs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.campaign_schedule_runs TO service_role;

-- ── LINK OCORRÊNCIA → SCHEDULE ───────────────────────────────────────────────
ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS schedule_id uuid
    REFERENCES public.campaign_schedules(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS occurrence_number integer,
  ADD COLUMN IF NOT EXISTS audience_snapshot jsonb;

-- CHAVE DE IDEMPOTÊNCIA: dois ticks do cron correndo juntos tentam ambos
-- (schedule_id, run_count+1); o perdedor toma 23505 e aborta.
CREATE UNIQUE INDEX IF NOT EXISTS uq_campaigns_schedule_occurrence
  ON public.campaigns (schedule_id, occurrence_number)
  WHERE schedule_id IS NOT NULL;

-- Serve o guard de sobreposição (Tarefa 4).
CREATE INDEX IF NOT EXISTS idx_campaigns_schedule_active
  ON public.campaigns (schedule_id, status)
  WHERE schedule_id IS NOT NULL;

COMMENT ON COLUMN public.campaigns.schedule_id IS
  'Recorrência que gerou esta ocorrência. ON DELETE SET NULL (não CASCADE) -- excluir a recorrência nunca apaga o histórico de disparos.';
```

- [ ] **Passo 2: Dry-run (BEGIN/ROLLBACK) em produção via SSH, depois aplicar de verdade**

- [ ] **Passo 3: Verificar**

```sql
SELECT count(*) FROM information_schema.tables WHERE table_name IN ('campaign_schedules','campaign_schedule_runs');
-- esperado: 2
SELECT column_name FROM information_schema.columns WHERE table_name='campaigns' AND column_name IN ('schedule_id','occurrence_number','audience_snapshot');
-- esperado: 3 linhas
```

- [ ] **Passo 4: Commit**

```bash
git add supabase/migrations/449_campaign_schedules.sql
git commit -m "feat(campaigns): tabelas campaign_schedules e campaign_schedule_runs + link em campaigns"
```

---

## Tarefa 3: Função de próxima ocorrência + trigger de auto-arm

**Files:**
- Create: `supabase/migrations/450_campaign_schedule_recurrence_fn.sql`

- [ ] **Passo 1: Escrever a migration**

```sql
-- 450_campaign_schedule_recurrence_fn.sql
--
-- STABLE (não IMMUTABLE): "AT TIME ZONE <nome>" depende do tzdata do sistema,
-- que pode mudar (ex.: se o Brasil reinstaurar horário de verão). Marcar
-- IMMUTABLE permitiria uso em índice e o resultado apodreceria silenciosamente.

CREATE OR REPLACE FUNCTION public.campaign_schedule_next_run(
  p_freq        text,
  p_interval    int,
  p_by_weekday  smallint,
  p_by_monthday smallint,
  p_at_time     time,
  p_tz          text,
  p_starts_on   date,
  p_after       timestamptz
) RETURNS timestamptz
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_local  timestamp;
  v_today  date;
  v_first  date;
  v_date   date;
  v_month  date;
  v_dom    int;
  v_k      int;
  v_months int;
  v_guard  int := 0;
BEGIN
  IF p_interval IS NULL OR p_interval < 1 THEN RETURN NULL; END IF;

  v_local := p_after AT TIME ZONE p_tz;
  v_today := v_local::date;

  IF p_freq = 'daily' THEN
    v_k    := GREATEST(0, CEIL((v_today - p_starts_on)::numeric / p_interval))::int;
    v_date := p_starts_on + (v_k * p_interval);
    IF (v_date + p_at_time) <= v_local THEN
      v_date := v_date + p_interval;
    END IF;

  ELSIF p_freq = 'weekly' THEN
    v_first := p_starts_on
             + ((p_by_weekday - EXTRACT(DOW FROM p_starts_on)::int + 7) % 7);
    v_k     := GREATEST(0, CEIL((v_today - v_first)::numeric / (7 * p_interval)))::int;
    v_date  := v_first + (v_k * 7 * p_interval);
    IF (v_date + p_at_time) <= v_local THEN
      v_date := v_date + (7 * p_interval);
    END IF;

  ELSIF p_freq = 'monthly' THEN
    v_month  := date_trunc('month', p_starts_on)::date;
    v_months := ( (EXTRACT(YEAR  FROM v_today) - EXTRACT(YEAR  FROM v_month)) * 12
                + (EXTRACT(MONTH FROM v_today) - EXTRACT(MONTH FROM v_month)) )::int;
    v_k      := GREATEST(0, CEIL(v_months::numeric / p_interval))::int;
    LOOP
      v_guard := v_guard + 1;
      EXIT WHEN v_guard > 400;
      v_month := (date_trunc('month', p_starts_on)
                  + make_interval(months => v_k * p_interval))::date;
      -- CLAMP: dia 31 em fevereiro -> 28 ou 29; dia 31 em abril -> 30.
      -- Não gruda: mês seguinte re-deriva de p_by_monthday de novo.
      v_dom   := LEAST(p_by_monthday,
                       EXTRACT(DAY FROM (v_month + interval '1 month - 1 day'))::int);
      v_date  := v_month + (v_dom - 1);
      EXIT WHEN v_date >= p_starts_on AND (v_date + p_at_time) > v_local;
      v_k := v_k + 1;
    END LOOP;

  ELSE
    RETURN NULL;
  END IF;

  IF v_date < p_starts_on THEN v_date := p_starts_on; END IF;

  RETURN (v_date + p_at_time) AT TIME ZONE p_tz;
END $$;

GRANT EXECUTE ON FUNCTION public.campaign_schedule_next_run(
  text,int,smallint,smallint,time,text,date,timestamptz) TO authenticated, service_role;

-- O cliente NUNCA calcula next_run_at diretamente.
CREATE OR REPLACE FUNCTION public.set_campaign_schedule_next_run()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT'
     OR NEW.freq        IS DISTINCT FROM OLD.freq
     OR NEW.interval_n  IS DISTINCT FROM OLD.interval_n
     OR NEW.by_weekday  IS DISTINCT FROM OLD.by_weekday
     OR NEW.by_monthday IS DISTINCT FROM OLD.by_monthday
     OR NEW.at_time     IS DISTINCT FROM OLD.at_time
     OR NEW.timezone    IS DISTINCT FROM OLD.timezone
     OR NEW.starts_on   IS DISTINCT FROM OLD.starts_on
     OR (NEW.enabled AND (TG_OP = 'INSERT' OR NOT OLD.enabled)) THEN
    NEW.next_run_at := public.campaign_schedule_next_run(
      NEW.freq, NEW.interval_n, NEW.by_weekday, NEW.by_monthday,
      NEW.at_time, NEW.timezone, NEW.starts_on, now());
  END IF;

  IF NOT NEW.enabled THEN NEW.next_run_at := NULL; END IF;
  IF NEW.ends_at IS NOT NULL AND NEW.next_run_at IS NOT NULL AND NEW.next_run_at > NEW.ends_at THEN
    NEW.next_run_at := NULL;
  END IF;
  IF NEW.max_occurrences IS NOT NULL AND NEW.run_count >= NEW.max_occurrences THEN
    NEW.next_run_at := NULL;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_set_campaign_schedule_next_run ON public.campaign_schedules;
CREATE TRIGGER trg_set_campaign_schedule_next_run
  BEFORE INSERT OR UPDATE ON public.campaign_schedules
  FOR EACH ROW EXECUTE FUNCTION public.set_campaign_schedule_next_run();
```

- [ ] **Passo 2: Dry-run (BEGIN/ROLLBACK) e depois aplicar**

- [ ] **Passo 3: Verificar com casos reais** (rodar como SELECT direto, sem inserir linha)

```sql
-- dia 31 -> fev 28 -> mar 31 -> abr 30 -> mai 31 (clamp não gruda)
SELECT public.campaign_schedule_next_run('monthly',1,NULL,31,'09:00','America/Sao_Paulo','2026-01-05','2026-01-06 00:00:00-03');
-- esperado: 2026-01-31 09:00 BRT
SELECT public.campaign_schedule_next_run('monthly',1,NULL,31,'09:00','America/Sao_Paulo','2026-01-05','2026-02-01 00:00:00-03');
-- esperado: 2026-02-28 09:00 BRT
SELECT public.campaign_schedule_next_run('monthly',1,NULL,31,'09:00','America/Sao_Paulo','2026-01-05','2026-03-01 00:00:00-03');
-- esperado: 2026-03-31 09:00 BRT
SELECT public.campaign_schedule_next_run('monthly',1,NULL,31,'09:00','America/Sao_Paulo','2026-01-05','2026-04-01 00:00:00-03');
-- esperado: 2026-04-30 09:00 BRT (NÃO 2026-05-30 -- confirma que o clamp não gruda)
-- semanal a cada 2 semanas, segunda-feira
SELECT public.campaign_schedule_next_run('weekly',2,1,NULL,'10:00','America/Sao_Paulo','2026-01-05','2026-01-06 00:00:00-03');
-- esperado: 2026-01-19 10:00 BRT
```

- [ ] **Passo 4: Commit**

```bash
git add supabase/migrations/450_campaign_schedule_recurrence_fn.sql
git commit -m "feat(campaigns): funcao de proxima ocorrencia da recorrencia + trigger de auto-arm"
```

---

## Tarefa 4: Interpretador de público + RPC de materialização atômica

**Files:**
- Create: `supabase/migrations/451_campaign_schedule_audience_and_materialize.sql`

- [ ] **Passo 1: Escrever a migration**

Esta migration tem 3 partes: (a) interpretador de regras de Smart List em SQL puro (replica `applyFilters`/`resolveSmartList` de `src/pages/SmartLists.tsx:89-193`), (b) RPC de peek de cota WhatsApp sem consumir, (c) RPC única que materializa toda uma ocorrência (campanha + steps + instance configs + recipients + arma o disparo) dentro de **uma transação** -- isso garante que a Edge Function nunca deixe uma campanha "meio-montada" mesmo se crashar no meio.

```sql
-- 451_campaign_schedule_audience_and_materialize.sql

-- ═══════════════════════════════════════════════════════════════════════════
-- (a) Interpretador de regras de Smart List -- replica applyFilters()
--     (src/pages/SmartLists.tsx:89-149) e os filtros base de resolveSmartList()
--     (mesmo arquivo, linhas 151-193). Sem SQL dinâmico: cada field/op vira um
--     predicado fixo, evitando injeção e mantendo o plano cacheável.
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.lead_matches_smart_list_rules(
  p_lead public.leads,
  p_rules jsonb,
  p_favorite_lead_ids uuid[]
) RETURNS boolean
LANGUAGE plpgsql AS $$
DECLARE
  rule    jsonb;
  v_field text;
  v_op    text;
  v_value text;
BEGIN
  -- Regras vazias => zero leads (fail-closed, igual ao TS: resolveSmartList
  -- retorna [] quando filters.rules.length === 0).
  IF p_rules IS NULL OR jsonb_array_length(p_rules) = 0 THEN
    RETURN false;
  END IF;

  FOR rule IN SELECT * FROM jsonb_array_elements(p_rules)
  LOOP
    v_field := rule->>'field';
    v_op    := rule->>'op';
    v_value := rule->>'value';

    IF v_field = 'lead_score' THEN
      IF v_op = 'gte' AND NOT (p_lead.lead_score >= v_value::numeric) THEN RETURN false; END IF;
      IF v_op = 'lte' AND NOT (p_lead.lead_score <= v_value::numeric) THEN RETURN false; END IF;

    ELSIF v_field = 'status' THEN
      IF v_op = 'eq'  AND NOT (p_lead.status = v_value)             THEN RETURN false; END IF;
      IF v_op = 'neq' AND NOT (p_lead.status IS DISTINCT FROM v_value) THEN RETURN false; END IF;

    ELSIF v_field = 'source' THEN
      IF v_op = 'eq'  AND NOT (p_lead.source = v_value)             THEN RETURN false; END IF;
      IF v_op = 'neq' AND NOT (p_lead.source IS DISTINCT FROM v_value) THEN RETURN false; END IF;

    ELSIF v_field = 'tags' THEN
      IF v_op = 'contains'     AND NOT (p_lead.tags @> ARRAY[v_value]) THEN RETURN false; END IF;
      IF v_op = 'not_contains' AND (p_lead.tags @> ARRAY[v_value])     THEN RETURN false; END IF;

    ELSIF v_field = 'city' THEN
      IF v_op = 'contains' AND NOT (p_lead.city ILIKE '%'||v_value||'%') THEN RETURN false; END IF;
      IF v_op = 'eq'       AND NOT (p_lead.city ILIKE v_value)           THEN RETURN false; END IF;

    ELSIF v_field = 'state' THEN
      IF v_op = 'contains' AND NOT (p_lead.state ILIKE '%'||v_value||'%') THEN RETURN false; END IF;
      IF v_op = 'eq'       AND NOT (p_lead.state ILIKE v_value)           THEN RETURN false; END IF;

    ELSIF v_field = 'has_email' THEN
      IF v_value = 'true'  AND p_lead.email IS NULL     THEN RETURN false; END IF;
      IF v_value = 'false' AND p_lead.email IS NOT NULL THEN RETURN false; END IF;

    ELSIF v_field = 'has_phone' THEN
      IF v_value = 'true'  AND p_lead.phone IS NULL     THEN RETURN false; END IF;
      IF v_value = 'false' AND p_lead.phone IS NOT NULL THEN RETURN false; END IF;

    ELSIF v_field = 'is_favorite' THEN
      -- is_favorite é POR USUÁRIO (lead_favorites, migration 152) e o cron não
      -- tem usuário logado: resolvido usando favorites_user_id (gravado do
      -- created_by na criação do schedule). Ver parte (c) abaixo.
      IF v_value = 'true'  AND NOT (p_lead.id = ANY(COALESCE(p_favorite_lead_ids, ARRAY[]::uuid[]))) THEN RETURN false; END IF;
      IF v_value = 'false' AND (p_lead.id = ANY(COALESCE(p_favorite_lead_ids, ARRAY[]::uuid[])))     THEN RETURN false; END IF;

    ELSIF v_field = 'unsubscribed_email' THEN
      IF NOT (COALESCE(p_lead.unsubscribed_email,false) = (v_value = 'true')) THEN RETURN false; END IF;

    ELSIF v_field = 'unsubscribed_whatsapp' THEN
      IF NOT (COALESCE(p_lead.unsubscribed_whatsapp,false) = (v_value = 'true')) THEN RETURN false; END IF;
    END IF;
  END LOOP;

  RETURN true;
END $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- (b) Peek de cota de WhatsApp SEM consumir. try_count_whatsapp_campaign_dispatch
--     (migration 279/375) CONSOME; não pode ser chamada aqui. A cota é colunas
--     simples em organizations, então um peek read-only é trivial -- mas precisa
--     espelhar o reset de ciclo de 30 dias em modo leitura, senão reporta
--     "esgotado" no último dia de um ciclo que a função real faria rolar.
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.peek_whatsapp_campaign_quota(p_org_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE o record; v_used int; v_would_reset boolean := false;
BEGIN
  SELECT whatsapp_campaign_limit, whatsapp_campaigns_used, extra_whatsapp_campaigns,
         whatsapp_campaign_cycle_start
    INTO o FROM public.organizations WHERE id = p_org_id;
  IF o IS NULL THEN RETURN jsonb_build_object('ok',false,'reason','org_not_found'); END IF;

  v_used := o.whatsapp_campaigns_used;
  IF o.whatsapp_campaign_cycle_start IS NULL
     OR o.whatsapp_campaign_cycle_start + interval '30 days' <= now() THEN
    v_used := 0; v_would_reset := true;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'limit', o.whatsapp_campaign_limit,
    'used',  v_used,
    'extra', o.extra_whatsapp_campaigns,
    'remaining', GREATEST(0, o.whatsapp_campaign_limit - v_used) + o.extra_whatsapp_campaigns,
    'would_reset', v_would_reset);
END $$;

REVOKE ALL ON FUNCTION public.peek_whatsapp_campaign_quota(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.peek_whatsapp_campaign_quota(uuid) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- (c) RPC única de materialização: cria a ocorrência inteira numa transação.
--     Ordem interna: campaigns(rascunho) -> campaign_steps -> campaign_instance_configs
--     -> campaign_recipients (INSERT...SELECT) -> só então status='agendada'.
--     Sobreposição e público vazio são checados AQUI DENTRO, atomicamente,
--     pra não ter TOCTOU entre o check e a criação. Assinatura e cota (peek)
--     são checadas FORA, pela edge function, porque precisam chamar RPCs
--     próprias antes de decidir se materializa.
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.create_campaign_schedule_occurrence(
  p_schedule_id uuid,
  p_due_at      timestamptz
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  s                 public.campaign_schedules%ROWTYPE;
  v_overlap_id      uuid;
  v_overlap_status  text;
  v_campaign_id     uuid;
  v_occurrence_no   int;
  v_name            text;
  v_favorite_ids    uuid[];
  v_recipients_ct   int := 0;
  v_end_at          timestamptz;
  v_period_hours    numeric;
  step              jsonb;
  v_step_id         uuid;
  ic                jsonb;
  v_group           jsonb;
BEGIN
  SELECT * INTO s FROM public.campaign_schedules WHERE id = p_schedule_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome','error','message','schedule not found');
  END IF;

  -- Guard de sobreposição: uma ocorrência anterior ainda ativa bloqueia a nova.
  -- 'pausada' está incluída de propósito -- uma campanha pausada por limite
  -- diário vai retomar sozinha, e empilhar outra dobraria o envio.
  SELECT id, status INTO v_overlap_id, v_overlap_status
    FROM public.campaigns
   WHERE schedule_id = p_schedule_id AND status IN ('agendada','enviando','pausada')
   ORDER BY occurrence_number DESC LIMIT 1;

  IF v_overlap_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'outcome','skipped_overlap',
      'message', format('Ocorrência anterior (%s) ainda está em "%s".', v_overlap_id, v_overlap_status));
  END IF;

  v_occurrence_no := s.run_count + 1;
  v_name := s.name || ' — ' || to_char(p_due_at AT TIME ZONE s.timezone, 'DD/MM/YYYY');

  -- Cria a campanha em rascunho primeiro (permite apagar sem deixar rastro
  -- se o público sair vazio).
  INSERT INTO public.campaigns (
    org_id, name, channel, campaign_type, status,
    email_config_id, whatsapp_instance_id, created_by,
    schedule_id, occurrence_number,
    subject, body_text, body_variants, media_url, media_type, interactive,
    send_speed, daily_limit, random_interval, work_hours_start, work_hours_end,
    send_optout_footer, mention_all_groups, ab_test_sample_pct, ab_test_eval_hours
  )
  SELECT
    s.org_id, v_name, s.channel, s.campaign_type, 'rascunho',
    s.email_config_id, s.whatsapp_instance_id, s.created_by,
    s.id, v_occurrence_no,
    s.campaign_template->>'subject',
    s.campaign_template->>'body_text',
    s.campaign_template->'body_variants',
    s.campaign_template->>'media_url',
    s.campaign_template->>'media_type',
    s.campaign_template->'interactive',
    COALESCE(s.campaign_template->>'send_speed','medio'),
    NULLIF(s.campaign_template->>'daily_limit','')::int,
    COALESCE((s.campaign_template->>'random_interval')::boolean, true),
    s.campaign_template->>'work_hours_start',
    s.campaign_template->>'work_hours_end',
    COALESCE((s.campaign_template->>'send_optout_footer')::boolean, true),
    COALESCE((s.campaign_template->>'mention_all_groups')::boolean, false),
    NULLIF(s.campaign_template->>'ab_test_sample_pct','')::int,
    NULLIF(s.campaign_template->>'ab_test_eval_hours','')::int
  RETURNING id INTO v_campaign_id;

  -- campaign_steps (sequência)
  IF jsonb_array_length(s.steps_template) > 0 THEN
    FOR step IN SELECT * FROM jsonb_array_elements(s.steps_template)
    LOOP
      INSERT INTO public.campaign_steps (
        campaign_id, org_id, step_order, channel, subject, body_text,
        email_config_id, whatsapp_instance_id, delay_hours, delay_condition,
        status, media_url, media_type, interactive
      ) VALUES (
        v_campaign_id, s.org_id,
        (step->>'step_order')::int, step->>'channel', step->>'subject', step->>'body_text',
        NULLIF(step->>'email_config_id','')::uuid, NULLIF(step->>'whatsapp_instance_id','')::uuid,
        (step->>'delay_hours')::int, step->>'delay_condition',
        'pending', step->>'media_url', step->>'media_type', step->'interactive'
      ) RETURNING id INTO v_step_id;
    END LOOP;
  END IF;

  -- campaign_instance_configs (split multi-chip)
  IF jsonb_array_length(s.instance_configs_template) > 0 THEN
    FOR ic IN SELECT * FROM jsonb_array_elements(s.instance_configs_template)
    LOOP
      INSERT INTO public.campaign_instance_configs (
        campaign_id, step_id, instance_id, split_pct, sort_order, status, on_limit_action
      ) VALUES (
        v_campaign_id, NULL, (ic->>'instance_id')::uuid,
        (ic->>'split_pct')::int, (ic->>'sort_order')::int, 'active',
        COALESCE(ic->>'on_limit_action','wait')
      );
    END LOOP;
  END IF;

  -- ── PÚBLICO ────────────────────────────────────────────────────────────
  IF s.audience_kind = 'whatsapp_groups' THEN
    FOR v_group IN SELECT * FROM jsonb_array_elements(s.audience_wa_groups)
    LOOP
      INSERT INTO public.campaign_recipients (campaign_id, recipient_type, group_jid, group_name, lead_id, status)
      VALUES (v_campaign_id, 'wa_group', v_group->>'jid', v_group->>'name', NULL, 'pendente')
      ON CONFLICT DO NOTHING;
    END LOOP;
    GET DIAGNOSTICS v_recipients_ct = ROW_COUNT;

  ELSIF s.audience_kind = 'manual' THEN
    INSERT INTO public.campaign_recipients (campaign_id, lead_id, status)
    SELECT v_campaign_id, lead_id, 'pendente'
    FROM unnest(s.audience_lead_ids) AS lead_id
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_recipients_ct = ROW_COUNT;

  ELSIF s.audience_kind = 'lead_group' THEN
    INSERT INTO public.campaign_recipients (campaign_id, lead_id, status)
    SELECT v_campaign_id, lgm.lead_id, 'pendente'
    FROM public.lead_group_members lgm
    JOIN public.leads l ON l.id = lgm.lead_id
    WHERE lgm.group_id = s.audience_lead_group_id
      AND l.status <> 'descartado'
      AND (l.radar_status IS NULL OR l.radar_status = 'aceito')
      AND (s.channel = 'email' AND l.email IS NOT NULL OR s.channel = 'whatsapp' AND l.phone IS NOT NULL)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_recipients_ct = ROW_COUNT;

  ELSIF s.audience_kind = 'smart_list' THEN
    IF s.favorites_user_id IS NOT NULL THEN
      SELECT array_agg(lead_id) INTO v_favorite_ids
      FROM public.lead_favorites WHERE user_id = s.favorites_user_id;
    END IF;

    INSERT INTO public.campaign_recipients (campaign_id, lead_id, status)
    SELECT v_campaign_id, l.id, 'pendente'
    FROM public.leads l
    WHERE l.org_id = s.org_id
      AND l.status <> 'descartado'
      AND (l.radar_status IS NULL OR l.radar_status = 'aceito')
      AND (s.channel = 'email' AND l.email IS NOT NULL OR s.channel = 'whatsapp' AND l.phone IS NOT NULL)
      AND public.lead_matches_smart_list_rules(l, s.audience_filters, v_favorite_ids)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_recipients_ct = ROW_COUNT;
  END IF;

  -- Overflow de público (truncar não é feito aqui por simplicidade do v1 --
  -- on_audience_overflow='truncate' fica documentado pra v1.1; hoje sempre
  -- se comporta como 'skip' de fato, porque não truncamos rows já inseridas).
  IF s.audience_max_recipients IS NOT NULL AND v_recipients_ct > s.audience_max_recipients
     AND s.on_audience_overflow = 'skip' THEN
    DELETE FROM public.campaigns WHERE id = v_campaign_id;
    RETURN jsonb_build_object('outcome','skipped_audience_overflow', 'recipients_resolved', v_recipients_ct);
  END IF;

  IF v_recipients_ct = 0 THEN
    DELETE FROM public.campaigns WHERE id = v_campaign_id;
    RETURN jsonb_build_object('outcome','skipped_empty_audience', 'recipients_resolved', 0);
  END IF;

  UPDATE public.campaigns SET total_recipients = v_recipients_ct WHERE id = v_campaign_id;

  -- end_at por ocorrência: reusa o encerramento automático que já existe em
  -- send-whatsapp/index.ts:723-740 (send-email tem equivalente). Garante que
  -- a ocorrência nunca fique pendurada além do próprio período de recorrência.
  v_period_hours := CASE s.freq
    WHEN 'daily'   THEN s.interval_n * 24
    WHEN 'weekly'  THEN s.interval_n * 7 * 24
    WHEN 'monthly' THEN s.interval_n * 30 * 24
  END;
  v_end_at := p_due_at + (COALESCE(s.occurrence_end_after_hours, ROUND(v_period_hours * 0.8)) || ' hours')::interval;

  -- Arma por último: o dispatcher de 1 em 1 minuto nunca pega uma campanha
  -- meio-montada.
  UPDATE public.campaigns
     SET status = 'agendada', scheduled_at = p_due_at, end_at = v_end_at
   WHERE id = v_campaign_id;

  RETURN jsonb_build_object(
    'outcome', 'created',
    'campaign_id', v_campaign_id,
    'occurrence_number', v_occurrence_no,
    'recipients_resolved', v_recipients_ct);
END $$;

REVOKE ALL ON FUNCTION public.create_campaign_schedule_occurrence(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_campaign_schedule_occurrence(uuid, timestamptz) TO service_role;
```

- [ ] **Passo 2: Dry-run e aplicar**

- [ ] **Passo 3: Verificar com um schedule sintético** (criar 1 schedule de teste com `audience_kind='manual'` e 1 lead_id real, chamar a RPC diretamente, conferir que nasce `agendada` com 1 recipient, depois `DELETE` do schedule e da campanha de teste)

- [ ] **Passo 4: Commit**

```bash
git add supabase/migrations/451_campaign_schedule_audience_and_materialize.sql
git commit -m "feat(campaigns): interpretador de smart list + RPC atomica de materializacao de ocorrencia"
```

---

## Tarefa 5: Limite de plano `campaign_schedules`

**Files:**
- Create: `supabase/migrations/452_campaign_schedules_plan_limit.sql`
- Read first: `supabase/migrations/419_fix_plan_resource_limit_radar_monitors.sql` (copiar o CASE inteiro)
- Modify: `supabase/functions/_shared/plan-limits.ts`
- Modify: `src/contexts/OrgContext.tsx`

- [ ] **Passo 1: Ler a migration 419 por completo** e copiar o corpo inteiro do CASE -- **NUNCA** escrever só o ramo novo. `CREATE OR REPLACE FUNCTION` substitui o corpo inteiro; as migrations 230 e 417 já causaram incidente em produção exatamente por reescrever só parte do CASE.

- [ ] **Passo 2: Escrever `452_campaign_schedules_plan_limit.sql`**

```sql
-- 452_campaign_schedules_plan_limit.sql
--
-- ⚠️ Este CREATE OR REPLACE precisa conter o CASE INTEIRO copiado de
-- 419_fix_plan_resource_limit_radar_monitors.sql, com só o ramo
-- 'campaign_schedules' acrescentado. NÃO escrever apenas o ramo novo --
-- CREATE OR REPLACE substitui o corpo inteiro da função. As migrations 230 e
-- 417 já causaram incidente em produção exatamente por esse erro.

CREATE OR REPLACE FUNCTION public.plan_resource_limit(p_plan text, p_resource text)
RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_resource
    WHEN 'email_configs' THEN
      CASE p_plan WHEN 'inicial' THEN 2 WHEN 'pro' THEN 5 WHEN 'business' THEN 10 ELSE 1 END
    WHEN 'whatsapp_instances' THEN
      CASE p_plan WHEN 'inicial' THEN 1 WHEN 'pro' THEN 3 WHEN 'business' THEN 5 ELSE 0 END
    WHEN 'flow_automations' THEN
      CASE p_plan WHEN 'inicial' THEN 5 WHEN 'pro' THEN 10 WHEN 'business' THEN 25 ELSE 1 END
    WHEN 'triggers' THEN
      CASE p_plan WHEN 'inicial' THEN 5 WHEN 'pro' THEN 10 WHEN 'business' THEN 25 ELSE 1 END
    WHEN 'radar_monitors' THEN
      CASE p_plan WHEN 'inicial' THEN 3 WHEN 'pro' THEN 10 WHEN 'business' THEN 9999 ELSE 1 END
    WHEN 'campaign_schedules' THEN
      CASE p_plan WHEN 'inicial' THEN 3 WHEN 'pro' THEN 10 WHEN 'business' THEN 25 ELSE 1 END
    ELSE NULL
  END;
$$;

-- Trigger de enforcement, padrão de enforce_flow_automations_limit(): conta só
-- schedules ATIVOS (enabled=true); encerrados/pausados não ocupam vaga.
CREATE OR REPLACE FUNCTION public.enforce_campaign_schedules_limit()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_plan  text;
  v_limit int;
  v_count int;
BEGIN
  IF NEW.enabled IS NOT TRUE THEN RETURN NEW; END IF;

  SELECT plan INTO v_plan FROM public.subscriptions WHERE org_id = NEW.org_id LIMIT 1;
  v_limit := public.plan_resource_limit(COALESCE(v_plan,'basico'), 'campaign_schedules');

  SELECT count(*) INTO v_count
    FROM public.campaign_schedules
   WHERE org_id = NEW.org_id AND enabled = true AND id <> COALESCE(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid);

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'Limite de % recorrências atingido para o plano.', v_limit
      USING ERRCODE = 'check_violation', HINT = 'plan_limit_exceeded:campaign_schedules';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_enforce_campaign_schedules_limit ON public.campaign_schedules;
CREATE TRIGGER trg_enforce_campaign_schedules_limit
  BEFORE INSERT OR UPDATE ON public.campaign_schedules
  FOR EACH ROW EXECUTE FUNCTION public.enforce_campaign_schedules_limit();
```

- [ ] **Passo 3: Dry-run e aplicar; verificar** que `plan_resource_limit('pro','radar_monitors')` ainda devolve 10 (prova que o CASE antigo não foi perdido) e `plan_resource_limit('pro','campaign_schedules')` devolve 10.

- [ ] **Passo 4: Espelhar em `supabase/functions/_shared/plan-limits.ts`**

Ler o arquivo primeiro pra achar o formato exato dos objetos `PLAN_LIMITS`/`WHATSAPP_CAMPAIGN_LIMITS` já existentes, e adicionar seguindo o mesmo padrão:

```typescript
export const CAMPAIGN_SCHEDULES_LIMITS: Record<PlanTier, number> = {
  basico: 1,
  inicial: 3,
  pro: 10,
  business: 25,
}
```

- [ ] **Passo 5: Espelhar em `src/contexts/OrgContext.tsx`**

Ler o arquivo primeiro (as constantes de limite ficam perto da linha 9-39, a interface perto da linha 99, o provider value perto da linha 582). Adicionar:

```typescript
// Recorrências de campanha ATIVAS (enabled=true; encerradas não contam).
// Manter em sync com a migration 452 e _shared/plan-limits.ts
const CAMPAIGN_SCHEDULES_LIMITS: Record<Plan, number> = { basico: 1, inicial: 3, pro: 10, business: 25 }
```

E expor `campaignSchedulesLimit: number` na interface do contexto e no valor do provider, seguindo exatamente o mesmo padrão de `triggersLimit`/`flowAutomationsLimit` já existentes (mesmo cálculo a partir do plano ativo).

- [ ] **Passo 6: Commit**

```bash
git add supabase/migrations/452_campaign_schedules_plan_limit.sql supabase/functions/_shared/plan-limits.ts src/contexts/OrgContext.tsx
git commit -m "feat(campaigns): limite de plano para recorrencias (campaign_schedules)"
```

---

## Tarefa 6: Edge Function `create-campaign-occurrences`

**Files:**
- Create: `supabase/functions/create-campaign-occurrences/index.ts`
- Read for reference: `supabase/functions/auto-resume-campaigns/index.ts` (padrão de auth, estrutura)

- [ ] **Passo 1: Escrever a Edge Function**

```typescript
// supabase/functions/create-campaign-occurrences/index.ts
//
// Cron-driven (a cada 5 min). Para cada campaign_schedule vencido, materializa
// a próxima ocorrência (ou registra por que foi pulada) e avança next_run_at.
// Toda a materialização de fato acontece dentro da RPC
// create_campaign_schedule_occurrence (migration 451), que é atômica -- esta
// função só decide SE deve chamar a RPC (assinatura, cota) e sempre avança o
// agendamento no final, inclusive no caminho de erro.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const INTERNAL_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''

const CONSECUTIVE_FAILURES_DISABLE = 3
const CONSECUTIVE_SKIPS_DISABLE = 5
const CLAIM_STALE_MINUTES = 10

interface DueSchedule {
  id: string
  org_id: string
  channel: string
  campaign_type: string
  steps_template: unknown[]
  next_run_at: string
  run_count: number
  skip_count: number
  consecutive_failures: number
  consecutive_skips: number
}

function hasWhatsappLeg(s: DueSchedule): boolean {
  if (s.channel === 'whatsapp') return true
  if (s.campaign_type === 'sequence' && Array.isArray(s.steps_template)) {
    return s.steps_template.some((step) => (step as { channel?: string })?.channel === 'whatsapp')
  }
  return false
}

Deno.serve(async (req) => {
  const internalToken = req.headers.get('X-Internal-Token') ?? ''
  if (!INTERNAL_TOKEN || internalToken !== INTERNAL_TOKEN) {
    return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)
  const now = new Date().toISOString()

  const { data: due, error: dueErr } = await supabase
    .from('campaign_schedules')
    .select('id, org_id, channel, campaign_type, steps_template, next_run_at, run_count, skip_count, consecutive_failures, consecutive_skips')
    .eq('enabled', true)
    .not('next_run_at', 'is', null)
    .lte('next_run_at', now)
    .limit(50)

  if (dueErr) {
    return new Response(JSON.stringify({ error: dueErr.message }), { status: 500 })
  }

  const results: Array<{ schedule_id: string; outcome: string }> = []

  for (const s of (due ?? []) as DueSchedule[]) {
    // Claim atômico: dois ticks do cron correndo juntos não processam o
    // mesmo schedule duas vezes.
    const staleCutoff = new Date(Date.now() - CLAIM_STALE_MINUTES * 60_000).toISOString()
    const { data: claimed } = await supabase
      .from('campaign_schedules')
      .update({ claimed_at: new Date().toISOString() })
      .eq('id', s.id)
      .or(`claimed_at.is.null,claimed_at.lt.${staleCutoff}`)
      .select('id')
      .maybeSingle()

    if (!claimed) {
      continue // outro tick já está processando este schedule
    }

    const dueAt = s.next_run_at
    let outcome = 'error'
    let message = ''
    let campaignId: string | null = null
    let occurrenceNumber: number | null = null
    let recipientsResolved: number | null = null

    try {
      // 1. Assinatura
      const { data: subActive, error: subErr } = await supabase.rpc('check_subscription_active', { p_org_id: s.org_id })
      if (subErr) throw subErr
      if (!subActive) {
        outcome = 'skipped_subscription'
        message = 'Assinatura da organização não está ativa.'
      } else if (hasWhatsappLeg(s)) {
        // 2. Cota de WhatsApp (peek, sem consumir) -- só quando o canal envolve WhatsApp
        const { data: quota, error: quotaErr } = await supabase.rpc('peek_whatsapp_campaign_quota', { p_org_id: s.org_id })
        if (quotaErr) throw quotaErr
        if (!quota?.ok || quota.remaining < 1) {
          outcome = 'skipped_quota'
          message = `Cota de WhatsApp esgotada (${quota?.used ?? '?'}/${quota?.limit ?? '?'}). A recorrência continua ativa.`
        }
      }

      // 3. Materialização atômica (só chama se não pulou já acima)
      if (outcome === 'error') {
        const { data: result, error: rpcErr } = await supabase.rpc('create_campaign_schedule_occurrence', {
          p_schedule_id: s.id,
          p_due_at: dueAt,
        })
        if (rpcErr) throw rpcErr
        outcome = result.outcome
        campaignId = result.campaign_id ?? null
        occurrenceNumber = result.occurrence_number ?? null
        recipientsResolved = result.recipients_resolved ?? null
        message = result.message ?? ''
      }
    } catch (err) {
      outcome = 'error'
      message = err instanceof Error ? err.message : String(err)
    }

    // 4. Registrar o run (sempre, inclusive sucesso)
    await supabase.from('campaign_schedule_runs').insert({
      schedule_id: s.id,
      org_id: s.org_id,
      due_at: dueAt,
      outcome,
      campaign_id: campaignId,
      occurrence_number: occurrenceNumber,
      recipients_resolved: recipientsResolved,
      message,
    })

    // 5. Avançar next_run_at SEMPRE, mesmo em erro/skip (decisão #4: cota
    // esgotada mantém a recorrência armada). Busca a regra completa (não veio
    // no select inicial por leveza) e computa o próximo instante autoritativo.
    const { data: fullSchedule } = await supabase
      .from('campaign_schedules')
      .select('freq, interval_n, by_weekday, by_monthday, at_time, timezone, starts_on')
      .eq('id', s.id)
      .single()

    const { data: computedNext } = await supabase.rpc('campaign_schedule_next_run', {
      p_freq: fullSchedule?.freq,
      p_interval: fullSchedule?.interval_n,
      p_by_weekday: fullSchedule?.by_weekday,
      p_by_monthday: fullSchedule?.by_monthday,
      p_at_time: fullSchedule?.at_time,
      p_tz: fullSchedule?.timezone,
      p_starts_on: fullSchedule?.starts_on,
      p_after: dueAt,
    })

    const isFailure = outcome === 'error'
    const isPersistentSkip = outcome === 'skipped_empty_audience' || outcome === 'skipped_no_connection' || outcome === 'skipped_audience_owner_missing'
    const isSuccess = outcome === 'created'
    const isSkip = outcome.startsWith('skipped')

    const nextConsecutiveFailures = isFailure ? s.consecutive_failures + 1 : isSuccess ? 0 : s.consecutive_failures
    const nextConsecutiveSkips = isPersistentSkip ? s.consecutive_skips + 1 : isSuccess ? 0 : s.consecutive_skips
    const shouldDisable = nextConsecutiveFailures >= CONSECUTIVE_FAILURES_DISABLE || nextConsecutiveSkips >= CONSECUTIVE_SKIPS_DISABLE

    await supabase
      .from('campaign_schedules')
      .update({
        last_run_at: new Date().toISOString(),
        last_outcome: outcome,
        last_message: message,
        run_count: isSuccess ? s.run_count + 1 : s.run_count,
        skip_count: isSkip ? s.skip_count + 1 : s.skip_count,
        consecutive_failures: nextConsecutiveFailures,
        consecutive_skips: nextConsecutiveSkips,
        next_run_at: computedNext,
        claimed_at: null,
        ...(shouldDisable
          ? { enabled: false, disabled_reason: nextConsecutiveFailures >= CONSECUTIVE_FAILURES_DISABLE ? 'consecutive_failures' : 'consecutive_skips' }
          : {}),
      })
      .eq('id', s.id)

    // 6. Notificação (overlap / cota / público vazio) -- dedup 1 por org por 24h
    if (outcome !== 'created' && outcome !== 'skipped_overlap') {
      const since = new Date(Date.now() - 24 * 60 * 60_000).toISOString()
      const { data: recentNotif } = await supabase
        .from('notifications')
        .select('id')
        .eq('org_id', s.org_id)
        .ilike('title', `%${s.id}%`)
        .gte('created_at', since)
        .maybeSingle()

      if (!recentNotif) {
        const isQuota = outcome === 'skipped_quota'
        await supabase.from('notifications').insert({
          org_id: s.org_id,
          type: isQuota ? 'warning' : outcome.startsWith('skipped') ? 'warning' : 'error',
          title: `Recorrência não disparou (${s.id})`,
          body: message,
          link: isQuota ? '/billing' : `/campaigns/recorrencias/${s.id}`,
        })
      }
    }

    results.push({ schedule_id: s.id, outcome })
  }

  return new Response(JSON.stringify({ processed: results.length, results }), {
    headers: { 'Content-Type': 'application/json' },
  })
})
```

- [ ] **Passo 2: Deploy** (SFTP + restart do container `functions`, padrão já usado nesta sessão para outras Edge Functions)

- [ ] **Passo 3: Commit**

```bash
git add supabase/functions/create-campaign-occurrences/index.ts
git commit -m "feat(campaigns): edge function create-campaign-occurrences (motor de recorrencia)"
```

---

## Tarefa 7: Cron + extensão do watchdog

**Files:**
- Create: `supabase/migrations/453_campaign_schedules_cron.sql`
- Read first: `supabase/migrations/438_wa_reconcile_cron_watchdog.sql` (confirmar schema real de `platform_error_log`)

- [ ] **Passo 1: Ler a migration 438 por completo** pra confirmar os nomes exatos das colunas de `platform_error_log` usadas por `check_wa_reconcile_cron_health()` hoje, e não perder nenhuma checagem que ela já faça.

- [ ] **Passo 2: Escrever a migration**

```sql
-- 453_campaign_schedules_cron.sql

CREATE OR REPLACE FUNCTION public.trigger_create_campaign_occurrences()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions, vault
AS $$
DECLARE v_url text; v_token text;
BEGIN
  SELECT decrypted_secret INTO v_url
  FROM vault.decrypted_secrets WHERE name = 'storage_supabase_url' LIMIT 1;

  SELECT decrypted_secret INTO v_token
  FROM vault.decrypted_secrets WHERE name = 'internal_function_token' LIMIT 1;

  IF v_url IS NULL OR v_token IS NULL THEN
    RAISE LOG 'trigger_create_campaign_occurrences: segredo do Vault ausente (storage_supabase_url ou internal_function_token)';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url     := v_url || '/functions/v1/create-campaign-occurrences',
    headers := jsonb_build_object(
      'Content-Type',     'application/json',
      'X-Internal-Token', v_token
    ),
    body    := '{}'::jsonb,
    timeout_milliseconds := 15000
  );
END $$;

GRANT EXECUTE ON FUNCTION public.trigger_create_campaign_occurrences() TO service_role;

DO $cron_setup$ BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dizpara-create-campaign-occurrences') THEN
    PERFORM cron.unschedule('dizpara-create-campaign-occurrences');
  END IF;
  PERFORM cron.schedule('dizpara-create-campaign-occurrences', '*/5 * * * *',
    'SELECT public.trigger_create_campaign_occurrences();');
END $cron_setup$;

-- Estende o watchdog de saúde de cron (migration 438) pra também vigiar este
-- cron novo -- no incidente de 2026-07-22 todos os crons ficaram mudos 24h
-- porque o Vault tinha URL/token errados, e as funções de trigger falham em
-- silêncio (RETURN, não RAISE EXCEPTION). O implementador deve preservar o
-- corpo INTEIRO já existente de check_wa_reconcile_cron_health() (lido no
-- Passo 1) e só ACRESCENTAR o bloco abaixo antes do fim da função -- nunca
-- reescrever a função inteira sem o conteúdo já existente, pelo mesmo motivo
-- documentado na Tarefa 5 sobre plan_resource_limit.
--
-- Pseudocódigo do bloco a acrescentar (adaptar nomes de coluna reais de
-- platform_error_log conforme confirmado no Passo 1):
--
-- SELECT max(start_time) INTO v_last_run_schedules
-- FROM cron.job_run_details
-- WHERE jobid = (SELECT jobid FROM cron.job WHERE jobname = 'dizpara-create-campaign-occurrences')
--   AND status = 'succeeded';
--
-- IF v_last_run_schedules IS NULL OR v_last_run_schedules < now() - interval '30 minutes' THEN
--   INSERT INTO public.platform_error_log (<colunas reais>)
--   VALUES (<valores>, 'dizpara-create-campaign-occurrences sem execução bem-sucedida há mais de 30min. Recorrências de campanha podem estar paradas. Verifique os segredos do Vault.', <severidade>);
-- END IF;
```

- [ ] **Passo 3: Dry-run e aplicar; verificar** `SELECT jobname, schedule FROM cron.job WHERE jobname LIKE '%campaign-occurrences%'`.

- [ ] **Passo 4: Commit**

```bash
git add supabase/migrations/453_campaign_schedules_cron.sql
git commit -m "feat(campaigns): cron do motor de recorrencia + extensao do watchdog de saude"
```

---

## Tarefa 8: `src/lib/recurrence.ts` (lógica pura + testes)

**Files:**
- Create: `src/lib/recurrence.ts`
- Create: `src/lib/__tests__/recurrence.test.ts`

- [ ] **Passo 1: Escrever `src/lib/recurrence.ts`**

```typescript
// src/lib/recurrence.ts
//
// Lógica pura de recorrência para o wizard (prévia dos próximos disparos,
// descrição em PT-BR). O cálculo AUTORITATIVO acontece no backend
// (campaign_schedule_next_run, migration 450) -- este arquivo existe só pra
// dar feedback imediato na UI sem round-trip. Mantenha a aritmética em
// getFullYear/getMonth/getDate/getHours (getters locais), NUNCA via
// toISOString() -- este repo já teve um bug real de +3h BRT por isso
// (ver CampaignCreateModal.tsx, toLocalDatetimeValue).

export type RecurrenceFreq = 'daily' | 'weekly' | 'monthly'

export interface RecurrenceRule {
  freq: RecurrenceFreq
  intervalN: number
  byWeekday?: number   // 0=Dom ... 6=Sáb, igual Date#getDay()
  byMonthday?: number  // 1-31
  atTime: string       // 'HH:mm'
}

const WEEKDAY_NAMES = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado']
// "todo X" vs "toda X" -- concordância de gênero em PT-BR
const WEEKDAY_MASCULINE = new Set([0, 6]) // domingo, sábado

function lastDayOfMonth(year: number, monthIndex0: number): number {
  return new Date(year, monthIndex0 + 1, 0).getDate()
}

function atTimeParts(atTime: string): { h: number; m: number } {
  const [h, m] = atTime.split(':').map(Number)
  return { h, m }
}

function setTime(d: Date, atTime: string): Date {
  const { h, m } = atTimeParts(atTime)
  const next = new Date(d)
  next.setHours(h, m, 0, 0)
  return next
}

/** Calcula as N próximas ocorrências a partir de `from`, localmente (aproximação de UI). */
export function nextOccurrences(rule: RecurrenceRule, from: Date, count: number): Date[] {
  const out: Date[] = []
  let cursor = new Date(from)

  while (out.length < count) {
    let candidate: Date

    if (rule.freq === 'daily') {
      candidate = setTime(cursor, rule.atTime)
      if (candidate <= cursor) {
        candidate = new Date(candidate)
        candidate.setDate(candidate.getDate() + rule.intervalN)
      }
    } else if (rule.freq === 'weekly') {
      const targetDow = rule.byWeekday ?? cursor.getDay()
      const diff = (targetDow - cursor.getDay() + 7) % 7
      candidate = setTime(new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + diff), rule.atTime)
      if (candidate <= cursor) {
        candidate = new Date(candidate)
        candidate.setDate(candidate.getDate() + 7 * rule.intervalN)
      }
    } else {
      const dom = rule.byMonthday ?? cursor.getDate()
      const year = cursor.getFullYear()
      const month = cursor.getMonth()
      const clampedDom = Math.min(dom, lastDayOfMonth(year, month))
      candidate = setTime(new Date(year, month, clampedDom), rule.atTime)
      if (candidate <= cursor) {
        const nextMonth = month + rule.intervalN
        const nextYear = year + Math.floor(nextMonth / 12)
        const nextMonthIdx = ((nextMonth % 12) + 12) % 12
        const nextClampedDom = Math.min(dom, lastDayOfMonth(nextYear, nextMonthIdx))
        candidate = setTime(new Date(nextYear, nextMonthIdx, nextClampedDom), rule.atTime)
      }
    }

    out.push(candidate)
    cursor = candidate
  }

  return out
}

/** Descrição em PT-BR com concordância de gênero para o dia da semana. */
export function describeRecurrence(rule: RecurrenceRule): string {
  const { atTime } = rule

  if (rule.freq === 'daily') {
    return rule.intervalN === 1
      ? `Todo dia às ${atTime}`
      : `A cada ${rule.intervalN} dias às ${atTime}`
  }

  if (rule.freq === 'weekly') {
    const dow = rule.byWeekday ?? 1
    const name = WEEKDAY_NAMES[dow]
    const article = WEEKDAY_MASCULINE.has(dow) ? 'Todo' : 'Toda'
    if (rule.intervalN === 1) {
      return `${article} ${name} às ${atTime}`
    }
    return `A cada ${rule.intervalN} semanas, ${WEEKDAY_MASCULINE.has(dow) ? 'no' : 'na'} ${name}, às ${atTime}`
  }

  // monthly
  const dom = rule.byMonthday ?? 1
  const base = rule.intervalN === 1
    ? `Todo mês no dia ${dom} às ${atTime}`
    : `A cada ${rule.intervalN} meses no dia ${dom} às ${atTime}`
  return dom > 28 ? `${base} · meses mais curtos usam o último dia` : base
}

/** Estimativa de ocorrências por ciclo de 30 dias -- usada na previsão de cota de WhatsApp. */
export function estimateOccurrencesPerCycle(rule: RecurrenceRule): number {
  const CYCLE_DAYS = 30
  if (rule.freq === 'daily') return Math.round(CYCLE_DAYS / rule.intervalN)
  if (rule.freq === 'weekly') return Math.round(CYCLE_DAYS / (7 * rule.intervalN))
  return Math.round(CYCLE_DAYS / (30 * rule.intervalN)) || 1
}

/** Deriva a regra padrão a partir da data-âncora escolhida no calendário (zero-config). */
export function defaultsFromAnchor(freq: RecurrenceFreq, anchor: Date): RecurrenceRule {
  const atTime = `${String(anchor.getHours()).padStart(2, '0')}:${String(anchor.getMinutes()).padStart(2, '0')}`
  return {
    freq,
    intervalN: 1,
    atTime,
    byWeekday: freq === 'weekly' ? anchor.getDay() : undefined,
    byMonthday: freq === 'monthly' ? anchor.getDate() : undefined,
  }
}
```

- [ ] **Passo 2: Escrever o teste** (a implementação acima já existe; rode e confirme que passa -- se algum caso falhar, ajuste a implementação, não o teste)

```typescript
// src/lib/__tests__/recurrence.test.ts
import { describe, test, expect } from 'vitest'
import { nextOccurrences, describeRecurrence, estimateOccurrencesPerCycle, defaultsFromAnchor } from '../recurrence'

describe('nextOccurrences - clamp de dia do mês não gruda', () => {
  test('dia 31 cai em fev 28 (ano não-bissexto), depois volta a bater 31 em marco', () => {
    const rule = { freq: 'monthly' as const, intervalN: 1, byMonthday: 31, atTime: '09:00' }
    const [jan, feb, mar, apr, may] = nextOccurrences(rule, new Date(2026, 0, 6), 5)
    expect(jan.getMonth()).toBe(0); expect(jan.getDate()).toBe(31)
    expect(feb.getMonth()).toBe(1); expect(feb.getDate()).toBe(28)
    expect(mar.getMonth()).toBe(2); expect(mar.getDate()).toBe(31)
    expect(apr.getMonth()).toBe(3); expect(apr.getDate()).toBe(30)
    expect(may.getMonth()).toBe(4); expect(may.getDate()).toBe(31)
  })
})

describe('nextOccurrences - semanal com intervalo', () => {
  test('a cada 2 semanas na segunda-feira', () => {
    const rule = { freq: 'weekly' as const, intervalN: 2, byWeekday: 1, atTime: '10:00' }
    const [first, second] = nextOccurrences(rule, new Date(2026, 0, 6), 2) // 2026-01-06 é terça
    expect(first.getDay()).toBe(1)
    expect(second.getDay()).toBe(1)
    const diffDays = (second.getTime() - first.getTime()) / 86_400_000
    expect(diffDays).toBe(14)
  })
})

describe('nextOccurrences - diaria com intervalo, fase estavel', () => {
  test('a cada 3 dias', () => {
    const rule = { freq: 'daily' as const, intervalN: 3, atTime: '08:00' }
    const occs = nextOccurrences(rule, new Date(2026, 0, 5, 7, 0), 3)
    const diffs = [1, 2].map((i) => (occs[i].getTime() - occs[i - 1].getTime()) / 86_400_000)
    expect(diffs).toEqual([3, 3])
  })
})

describe('describeRecurrence - concordancia de genero', () => {
  test('toda segunda-feira (feminino)', () => {
    expect(describeRecurrence({ freq: 'weekly', intervalN: 1, byWeekday: 1, atTime: '10:00' }))
      .toBe('Toda segunda-feira às 10:00')
  })
  test('todo sabado (masculino)', () => {
    expect(describeRecurrence({ freq: 'weekly', intervalN: 1, byWeekday: 6, atTime: '10:00' }))
      .toBe('Todo sábado às 10:00')
  })
  test('mensal com dia > 28 avisa sobre meses curtos', () => {
    expect(describeRecurrence({ freq: 'monthly', intervalN: 1, byMonthday: 31, atTime: '09:00' }))
      .toContain('meses mais curtos usam o último dia')
  })
})

describe('estimateOccurrencesPerCycle', () => {
  test('diaria = ~30 por ciclo de 30 dias', () => {
    expect(estimateOccurrencesPerCycle({ freq: 'daily', intervalN: 1, atTime: '09:00' })).toBe(30)
  })
  test('mensal = 1 por ciclo', () => {
    expect(estimateOccurrencesPerCycle({ freq: 'monthly', intervalN: 1, byMonthday: 5, atTime: '09:00' })).toBe(1)
  })
})

describe('defaultsFromAnchor', () => {
  test('deriva dia da semana e horario da ancora, para semanal', () => {
    const anchor = new Date(2026, 8, 7, 9, 30) // 2026-09-07 é segunda, 09:30
    const rule = defaultsFromAnchor('weekly', anchor)
    expect(rule.byWeekday).toBe(1)
    expect(rule.atTime).toBe('09:30')
  })
})
```

- [ ] **Passo 3: Rodar os testes**

Run: `pnpm test src/lib/__tests__/recurrence.test.ts`
Expected: todos os testes PASS. Se algum falhar, corrija `recurrence.ts` (a lógica documentada acima é a fonte da verdade; se houver divergência de comportamento, o teste está certo e a implementação precisa ajustar).

- [ ] **Passo 4: Commit**

```bash
git add src/lib/recurrence.ts src/lib/__tests__/recurrence.test.ts
git commit -m "feat(campaigns): logica pura de recorrencia (previa, descricao PT-BR, estimativa de cota)"
```

---

## Tarefa 9: Tipos TypeScript (`database.ts`)

**Files:**
- Modify: `src/types/database.ts`

- [ ] **Passo 1: Ler o arquivo** perto de `DbCampaign` (linha ~267-315) e do `TableDef`/`Database.public.Tables` pra achar o padrão exato de declaração de tabela.

- [ ] **Passo 2: Adicionar ao `DbCampaign`** (interface existente):

```typescript
// Adicionar estes 3 campos à interface DbCampaign existente:
schedule_id: string | null
occurrence_number: number | null
audience_snapshot: Record<string, unknown> | null
```

- [ ] **Passo 3: Criar a interface `DbCampaignSchedule`** (nova, seguindo exatamente as convenções de nomenclatura/nullability já usadas em `DbCampaign` no mesmo arquivo):

```typescript
export type CampaignScheduleFreq = 'daily' | 'weekly' | 'monthly'
export type CampaignScheduleAudienceKind = 'smart_list' | 'lead_group' | 'manual' | 'whatsapp_groups'
export type CampaignScheduleDisabledReason =
  | 'user' | 'max_occurrences' | 'ends_at' | 'consecutive_failures' | 'consecutive_skips' | 'plan_downgrade'

export interface DbCampaignSchedule {
  id: string
  org_id: string
  created_by: string | null
  name: string
  notes: string | null
  freq: CampaignScheduleFreq
  interval_n: number
  by_weekday: number | null
  by_monthday: number | null
  at_time: string
  timezone: string
  starts_on: string
  ends_at: string | null
  max_occurrences: number | null
  enabled: boolean
  next_run_at: string | null
  last_run_at: string | null
  last_outcome: string | null
  last_message: string | null
  run_count: number
  skip_count: number
  consecutive_failures: number
  consecutive_skips: number
  disabled_reason: CampaignScheduleDisabledReason | null
  notify_on_success: boolean
  audience_kind: CampaignScheduleAudienceKind
  audience_smart_list_id: string | null
  audience_filters: Record<string, unknown> | null
  audience_lead_group_id: string | null
  audience_lead_ids: string[] | null
  audience_wa_groups: Array<{ jid: string; name: string }> | null
  favorites_user_id: string | null
  audience_max_recipients: number | null
  on_audience_overflow: 'skip' | 'truncate'
  channel: 'email' | 'whatsapp'
  campaign_type: 'prospecting' | 'marketing' | 'sequence'
  whatsapp_instance_id: string | null
  email_config_id: string | null
  campaign_template: Record<string, unknown>
  steps_template: unknown[]
  instance_configs_template: unknown[]
  occurrence_end_after_hours: number | null
  est_duration_minutes: number | null
  skip_if_instance_busy: boolean
  created_at: string
  updated_at: string
}

export interface DbCampaignScheduleRun {
  id: string
  schedule_id: string
  org_id: string
  due_at: string
  ran_at: string
  outcome: string
  campaign_id: string | null
  occurrence_number: number | null
  recipients_resolved: number | null
  message: string | null
  created_at: string
}
```

- [ ] **Passo 4: Registrar as duas tabelas** no bloco `Database.public.Tables` (mesmo padrão já usado quando `theme_preference` ou outras colunas/tabelas foram adicionadas -- Row/Insert/Update seguindo a interface acima).

- [ ] **Passo 5: Rodar o typecheck**

Run: `pnpm build` (ou `tsc -b` -- lembrete: `npx tsc --noEmit -p .` é no-op silencioso neste repo, tsconfig raiz é solution file)
Expected: sem novos erros de tipo introduzidos por este arquivo.

- [ ] **Passo 6: Commit**

```bash
git add src/types/database.ts
git commit -m "feat(campaigns): tipos DbCampaignSchedule/DbCampaignScheduleRun + campos de link em DbCampaign"
```

---

## Tarefa 10: Correções + limite em `OrgContext.tsx`

**Files:**
- Modify: `src/contexts/OrgContext.tsx`

- [ ] **Passo 1: Ler o arquivo completo**, localizando: `WHATSAPP_CAMPAIGN_LIMITS`, `whatsappCampaignsRemaining`, `effectiveWhatsappCampaignLimit`, `isOverWhatsappCampaignLimit` (~linha 392), `isNearWhatsappCampaignLimit` (~linhas 393-395), `extraWhatsappCampaigns`.

- [ ] **Passo 2: Corrigir `isOverWhatsappCampaignLimit`**

Bug real: a expressão exige `effectiveWhatsappCampaignLimit > 0`, então uma org com limite 0 (plano `basico`) nunca é reportada como "acima do limite". Trocar a condição para não depender de limite > 0:

```typescript
// ANTES (buggy): whatsappCampaignsRemaining <= 0 && effectiveWhatsappCampaignLimit > 0
// DEPOIS:
const isOverWhatsappCampaignLimit = whatsappCampaignsRemaining <= 0
```

- [ ] **Passo 3: Corrigir `isNearWhatsappCampaignLimit`**

Bug real: gated inteiramente em `extraWhatsappCampaigns === 0`, então quem comprou cota extra nunca vê o aviso de 80%. Calcular a porcentagem sempre, independente de ter cota extra:

```typescript
// ANTES (buggy): gated em extraWhatsappCampaigns === 0
// DEPOIS: calcula sempre a partir do uso efetivo
const whatsappCampaignPercentUsed = effectiveWhatsappCampaignLimit > 0
  ? ((effectiveWhatsappCampaignLimit - whatsappCampaignsRemaining) / effectiveWhatsappCampaignLimit) * 100
  : 100
const isNearWhatsappCampaignLimit = whatsappCampaignPercentUsed >= 80 && !isOverWhatsappCampaignLimit
```

Ajustar o corpo real desses dois cálculos existentes preservando o nome das variáveis já consumidas por `Header.tsx:381` e `Billing.tsx:702` -- **não renomear**, só corrigir a lógica interna.

- [ ] **Passo 4: Adicionar o limite de recorrências**

```typescript
// Recorrências de campanha ATIVAS (enabled=true; encerradas não contam).
// Manter em sync com a migration 452 e _shared/plan-limits.ts
const CAMPAIGN_SCHEDULES_LIMITS: Record<Plan, number> = { basico: 1, inicial: 3, pro: 10, business: 25 }
```

Seguindo exatamente o padrão de `TRIGGERS_LIMITS`/`triggersLimit` já existente no mesmo arquivo: adicionar `campaignSchedulesLimit: number` à interface do contexto (perto da linha 99) e ao valor retornado pelo provider (perto da linha 582), calculado como `CAMPAIGN_SCHEDULES_LIMITS[plan]`.

- [ ] **Passo 5: Rodar o typecheck e os testes existentes do contexto (se houver)**

Run: `pnpm build`
Expected: sem erros novos.

- [ ] **Passo 6: Commit**

```bash
git add src/contexts/OrgContext.tsx
git commit -m "fix(billing): corrige isOverWhatsappCampaignLimit e isNearWhatsappCampaignLimit + limite de recorrencias"
```

---

## Tarefa 11: `AudienceContractBanner.tsx`

**Files:**
- Create: `src/components/features/campaigns/AudienceContractBanner.tsx`

- [ ] **Passo 1: Ler `src/components/features/campaigns/CampaignCreateModal.tsx`** nos trechos onde `recipientMode`, `selectedLeads`, `selectedGroups`, `selectedWaGroups`, `smartListId` são declarados (linhas ~273-290 e a lógica de resolução de smart list ~3073-3105), para reusar exatamente os mesmos nomes de estado ao integrar.

- [ ] **Passo 2: Escrever o componente**

```typescript
// src/components/features/campaigns/AudienceContractBanner.tsx
//
// Deixa explícito se o público de uma campanha é DINÂMICO (reavaliado a cada
// disparo -- smart_list, groups) ou FIXO (congelado -- leads manuais,
// whatsapp_groups). Usado no Step 2 do wizard, no resumo do Step 3, e na
// página de detalhe da recorrência.

import { Sparkle, Lock } from '@phosphor-icons/react'

export type AudienceMode = 'smart_list' | 'groups' | 'leads' | 'whatsapp_groups'

interface AudienceContractBannerProps {
  mode: AudienceMode
  count: number
  groupCount?: number
  compact?: boolean
}

const COPY: Record<AudienceMode, (count: number, groupCount?: number) => { tone: 'dynamic' | 'fixed' | 'neutral'; label: string; text: string }> = {
  smart_list: (count) => ({
    tone: 'dynamic',
    label: 'Público dinâmico',
    text: `Esta Smart List é reavaliada a cada disparo. Leads que entrarem nos filtros depois serão incluídos automaticamente. Hoje: ${count} leads.`,
  }),
  groups: (count, groupCount) => ({
    tone: 'dynamic',
    label: 'Público dinâmico',
    text: `Os grupos são reavaliados a cada disparo. Leads adicionados ao grupo depois entram automaticamente. Hoje: ${count} leads em ${groupCount ?? 0} grupo(s).`,
  }),
  leads: (count) => ({
    tone: 'fixed',
    label: 'Público fixo',
    text: `Os mesmos ${count} leads vão receber em todos os disparos. Leads novos não entram sozinhos.`,
  }),
  whatsapp_groups: (count) => ({
    tone: 'neutral',
    label: 'Grupos fixos',
    text: `A mensagem vai pros mesmos ${count} grupo(s) a cada disparo (pro grupo, não pros participantes individualmente).`,
  }),
}

const TONE_CLASSES: Record<'dynamic' | 'fixed' | 'neutral', string> = {
  dynamic: 'border-cyan-500/30 bg-cyan-500/5 text-cyan-700 dark:text-cyan-300',
  fixed: 'border-amber-500/30 bg-amber-500/5 text-amber-700 dark:text-amber-300',
  neutral: 'border-border bg-muted/40 text-muted-foreground',
}

export function AudienceContractBanner({ mode, count, groupCount, compact = false }: AudienceContractBannerProps) {
  const { tone, label, text } = COPY[mode](count, groupCount)
  const Icon = tone === 'dynamic' ? Sparkle : Lock

  if (compact) {
    return (
      <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${TONE_CLASSES[tone]}`}>
        <Icon size={13} weight="fill" />
        {label} · {count}
      </span>
    )
  }

  return (
    <div className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-sm ${TONE_CLASSES[tone]}`}>
      <Icon size={18} weight="fill" className="mt-0.5 shrink-0" />
      <p>
        <strong>{label}</strong> — {text}
      </p>
    </div>
  )
}
```

- [ ] **Passo 3: Rodar o typecheck**

Run: `pnpm build`
Expected: sem erros no arquivo novo.

- [ ] **Passo 4: Commit**

```bash
git add src/components/features/campaigns/AudienceContractBanner.tsx
git commit -m "feat(campaigns): componente AudienceContractBanner (contrato de publico dinamico vs fixo)"
```

---

## Tarefa 12: `RecurrenceQuotaForecast.tsx`

**Files:**
- Create: `src/components/features/campaigns/RecurrenceQuotaForecast.tsx`

- [ ] **Passo 1: Ler `src/contexts/OrgContext.tsx`** (já corrigido na Tarefa 10) pra confirmar os nomes exatos expostos: `whatsappCampaignsRemaining`, `effectiveWhatsappCampaignLimit`.

- [ ] **Passo 2: Escrever o componente**

```typescript
// src/components/features/campaigns/RecurrenceQuotaForecast.tsx
//
// Mostra o CUSTO de cota de WhatsApp de uma recorrência ANTES de salvar,
// com a conta explícita (não só o veredito). Calcula os thresholds direto
// de whatsappCampaignsRemaining/effectiveWhatsappCampaignLimit -- NÃO usa
// isNearWhatsappCampaignLimit/isOverWhatsappCampaignLimit do OrgContext pra
// este cálculo específico de "a recorrência que estou criando vai caber",
// que é sobre custo futuro, não sobre o estado atual da org.

import { estimateOccurrencesPerCycle, type RecurrenceRule } from '@/lib/recurrence'

interface RecurrenceQuotaForecastProps {
  rule: RecurrenceRule
  channel: 'email' | 'whatsapp'
  whatsappCampaignsRemaining: number
  effectiveWhatsappCampaignLimit: number
}

export function RecurrenceQuotaForecast({
  rule,
  channel,
  whatsappCampaignsRemaining,
  effectiveWhatsappCampaignLimit,
}: RecurrenceQuotaForecastProps) {
  if (channel === 'email') {
    return (
      <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-3.5 py-2.5 text-sm text-emerald-700 dark:text-emerald-300">
        Campanhas de e-mail não consomem cota.
      </div>
    )
  }

  const perCycle = estimateOccurrencesPerCycle(rule)
  const impossible = effectiveWhatsappCampaignLimit === 0 || perCycle > whatsappCampaignsRemaining
  const tight = !impossible && perCycle > whatsappCampaignsRemaining * 0.5

  const tone = impossible ? 'destructive' : tight ? 'amber' : 'blue'
  const toneClasses = {
    destructive: 'border-destructive/30 bg-destructive/5 text-destructive',
    amber: 'border-amber-500/30 bg-amber-500/5 text-amber-700 dark:text-amber-300',
    blue: 'border-blue-500/30 bg-blue-500/5 text-blue-700 dark:text-blue-300',
  }[tone]

  return (
    <div className={`rounded-xl border px-3.5 py-2.5 text-sm ${toneClasses}`}>
      {effectiveWhatsappCampaignLimit === 0 ? (
        <p>
          Seu plano não inclui campanhas de WhatsApp. Recorrências de WhatsApp exigem upgrade de plano.{' '}
          <a href="/billing" className="underline font-medium">Ver planos</a>
        </p>
      ) : (
        <>
          <p>
            ~{perCycle} ocorrências por ciclo × 1 campanha = {perCycle} de {effectiveWhatsappCampaignLimit}
          </p>
          <p className="mt-0.5 opacity-80">
            Restam {whatsappCampaignsRemaining} campanhas de WhatsApp neste ciclo.
          </p>
          {impossible && (
            <p className="mt-1.5 font-medium">
              Essa recorrência ultrapassa sua cota disponível. Reduza a frequência ou faça upgrade.{' '}
              <a href="/billing" className="underline">Ver planos</a>
            </p>
          )}
          {tight && (
            <p className="mt-1.5">
              Isso consome mais da metade da sua cota. Considere uma frequência menor ou faça upgrade.{' '}
              <a href="/billing" className="underline">Ver planos</a>
            </p>
          )}
        </>
      )}
    </div>
  )
}
```

- [ ] **Passo 3: Rodar o typecheck e commit**

```bash
git add src/components/features/campaigns/RecurrenceQuotaForecast.tsx
git commit -m "feat(campaigns): componente RecurrenceQuotaForecast (previsao de custo de cota WhatsApp)"
```

---

## Tarefa 13: `RecurrenceEditor.tsx`

**Files:**
- Create: `src/components/features/campaigns/RecurrenceEditor.tsx`

- [ ] **Passo 1: Ler `src/components/features/campaigns/CampaignCreateModal.tsx`**, especificamente o bloco do `CustomCalendar withTime` (~linhas 3442-3448), e o componente `Input` (`@/components/ui/input`), pra reusar exatamente os mesmos componentes de UI já usados no arquivo.

- [ ] **Passo 2: Escrever o componente**

```typescript
// src/components/features/campaigns/RecurrenceEditor.tsx
//
// Sub-formulário de recorrência do Step 3 (Agendamento). Progressivo: o caso
// comum (recorrência derivada 100% da data-âncora escolhida no calendário)
// não pede nenhum campo extra. "Personalizar repetição" revela intervalo,
// dia explícito e condição de encerramento.

import { useState, useMemo } from 'react'
import { Input } from '@/components/ui/input'
import {
  type RecurrenceRule,
  type RecurrenceFreq,
  defaultsFromAnchor,
  describeRecurrence,
  nextOccurrences,
} from '@/lib/recurrence'

interface RecurrenceEditorProps {
  anchor: Date
  value: RecurrenceRule
  onChange: (rule: RecurrenceRule) => void
  endsAt: string | null
  onEndsAtChange: (v: string | null) => void
  maxOccurrences: number | null
  onMaxOccurrencesChange: (v: number | null) => void
}

const FREQ_OPTIONS: Array<{ value: RecurrenceFreq; label: string }> = [
  { value: 'daily', label: 'Diária' },
  { value: 'weekly', label: 'Semanal' },
  { value: 'monthly', label: 'Mensal' },
]

const WEEKDAY_OPTIONS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map((label, value) => ({ value, label }))

export function RecurrenceEditor({
  anchor, value, onChange, endsAt, onEndsAtChange, maxOccurrences, onMaxOccurrencesChange,
}: RecurrenceEditorProps) {
  const [customizing, setCustomizing] = useState(false)
  const [endMode, setEndMode] = useState<'never' | 'until' | 'count'>(
    endsAt ? 'until' : maxOccurrences ? 'count' : 'never'
  )

  const preview = useMemo(() => nextOccurrences(value, new Date(), 3), [value])

  function setFreq(freq: RecurrenceFreq) {
    onChange(defaultsFromAnchor(freq, anchor))
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2">
        {FREQ_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            onClick={() => setFreq(opt.value)}
            className={`rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
              value.freq === opt.value
                ? 'border-violet-500 bg-violet-500/10 text-violet-700 dark:text-violet-300'
                : 'border-border hover:bg-muted/50'
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>

      <div className="rounded-xl border border-violet-500/30 bg-violet-500/5 px-3.5 py-3 text-sm">
        <p className="font-medium text-violet-700 dark:text-violet-300">🔁 {describeRecurrence(value)}</p>
        <p className="mt-1 text-muted-foreground">
          Próximos disparos: {preview.map((d) => d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })).join(' · ')}
        </p>
      </div>

      <button
        type="button"
        onClick={() => setCustomizing((c) => !c)}
        className="text-sm text-muted-foreground hover:text-foreground underline underline-offset-2"
      >
        {customizing ? '▾' : '▸'} Personalizar repetição
      </button>

      {customizing && (
        <div className="space-y-3 rounded-xl border border-border bg-muted/20 p-3">
          <div className="flex items-center gap-2 text-sm">
            <span>A cada</span>
            <Input
              type="number"
              min={1}
              max={30}
              value={value.intervalN}
              onChange={(e) => onChange({ ...value, intervalN: Math.max(1, Number(e.target.value) || 1) })}
              className="w-16"
            />
            <span>{value.freq === 'daily' ? 'dia(s)' : value.freq === 'weekly' ? 'semana(s)' : 'mês(es)'}</span>

            {value.freq === 'monthly' && (
              <>
                <span>· no dia</span>
                <Input
                  type="number"
                  min={1}
                  max={31}
                  value={value.byMonthday ?? 1}
                  onChange={(e) => onChange({ ...value, byMonthday: Math.min(31, Math.max(1, Number(e.target.value) || 1)) })}
                  className="w-16"
                />
              </>
            )}
          </div>

          {value.freq === 'monthly' && (value.byMonthday ?? 1) > 28 && (
            <p className="text-xs text-muted-foreground">
              ⓘ Meses com menos dias usam o último dia (31 → 28/29/30).
            </p>
          )}

          {value.freq === 'weekly' && (
            <div className="flex gap-1.5">
              {WEEKDAY_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onChange({ ...value, byWeekday: opt.value })}
                  className={`rounded-md border px-2.5 py-1 text-xs ${
                    value.byWeekday === opt.value
                      ? 'border-violet-500 bg-violet-500/10 text-violet-700 dark:text-violet-300'
                      : 'border-border'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
          {value.freq === 'weekly' && (
            <p className="text-xs text-muted-foreground">
              ⓘ Para enviar em mais de um dia da semana, crie uma recorrência para cada dia.
            </p>
          )}

          <div className="space-y-1.5 border-t border-border pt-2.5">
            <p className="text-xs font-medium text-muted-foreground">Encerramento</p>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" checked={endMode === 'never'} onChange={() => { setEndMode('never'); onEndsAtChange(null); onMaxOccurrencesChange(null) }} />
              Sem data de fim
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" checked={endMode === 'until'} onChange={() => { setEndMode('until'); onMaxOccurrencesChange(null) }} />
              Até
              {endMode === 'until' && (
                <Input type="date" value={endsAt ?? ''} onChange={(e) => onEndsAtChange(e.target.value)} className="w-40" />
              )}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" checked={endMode === 'count'} onChange={() => { setEndMode('count'); onEndsAtChange(null) }} />
              Após
              {endMode === 'count' && (
                <Input
                  type="number"
                  min={1}
                  value={maxOccurrences ?? 1}
                  onChange={(e) => onMaxOccurrencesChange(Math.max(1, Number(e.target.value) || 1))}
                  className="w-20"
                />
              )}
              disparos
            </label>
          </div>
        </div>
      )}
    </div>
  )
}
```

- [ ] **Passo 3: Rodar o typecheck e commit**

```bash
git add src/components/features/campaigns/RecurrenceEditor.tsx
git commit -m "feat(campaigns): componente RecurrenceEditor (sub-formulario de recorrencia do wizard)"
```

---

## Tarefa 14: Integrar recorrência no `CampaignCreateModal.tsx`

**Files:**
- Modify: `src/components/features/campaigns/CampaignCreateModal.tsx`

Esta é a tarefa de integração mais delicada do plano -- o arquivo tem 4032 linhas e `scheduleMode` é lido em ~12 lugares. **Leia o arquivo inteiro (ou pelo menos as seções indicadas) antes de editar.**

- [ ] **Passo 1: Ler o arquivo completo**, confirmando os números de linha atuais de: declaração de `scheduleMode`/`scheduledAt` (~linha 3389 em diante), `recipientMode`/`selectedLeads`/`selectedWaGroups`/`manualLeadIds`/`smartListId` (~linhas 273-290), o card de rádio "Enviar agora"/"Agendar" (~3389-3437), o cálculo de `status`/`scheduled_at` no submit (~1252, ~1274, ~1431), o resumo do Step 3 (~3931-3944), o guard de submit (~4011) e o label do botão (~4020).

- [ ] **Passo 2: Introduzir o estado `sendMode` tri-estado, sem remover `scheduleMode`**

Localizar a declaração de `scheduleMode`/`scheduledAt` e adicionar, logo abaixo:

```typescript
type SendMode = 'now' | 'once' | 'recurring'
const [sendMode, setSendMode] = useState<SendMode>(
  prefill?.schedule ? 'recurring' : prefill?.scheduled_at ? 'once' : 'now'
)
// scheduleMode é DERIVADO, não substituído -- os ~12 usos existentes (aviso de
// conflito, cálculo de status, resumo, guard de submit, label do botão)
// continuam corretos sem tocar em nenhum deles.
const scheduleMode = sendMode !== 'now'
const isRecurring = sendMode === 'recurring'

const [recurrenceRule, setRecurrenceRule] = useState<RecurrenceRule>(() =>
  defaultsFromAnchor('monthly', new Date(Date.now() + 24 * 60 * 60_000))
)
const [recurrenceEndsAt, setRecurrenceEndsAt] = useState<string | null>(null)
const [recurrenceMaxOccurrences, setRecurrenceMaxOccurrences] = useState<number | null>(null)
```

Adicionar os imports necessários no topo do arquivo:
```typescript
import { RecurrenceEditor } from './RecurrenceEditor'
import { RecurrenceQuotaForecast } from './RecurrenceQuotaForecast'
import { AudienceContractBanner } from './AudienceContractBanner'
import { defaultsFromAnchor, type RecurrenceRule } from '@/lib/recurrence'
import { useOrg } from '@/contexts/OrgContext'
```

Se `useOrg()` já estiver importado/chamado no componente (provável, dado que o modal já lê org/plano em outros lugares), reusar a chamada existente em vez de duplicar.

- [ ] **Passo 3: Trocar o grid de 2 cards por 3, no local exato do card "Enviar agora"/"Agendar"**

Encontrar o bloco (por volta da linha 3389) que hoje renderiza dois cards com um grid `grid-cols-2` e um estado booleano de `scheduleMode`. Trocar o grid para `grid-cols-2 sm:grid-cols-3`, trocar a fonte de verdade dos dois `onClick` existentes de um booleano para `setSendMode('now')`/`setSendMode('once')` (mantendo classes/ícones/texto originais intactos), e acrescentar o terceiro card:

```typescript
<div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
  {/* card "Enviar agora" existente: onClick agora chama setSendMode('now'),
      condição de destaque agora é sendMode === 'now'. Sem outra mudança. */}
  {/* card "Agendar" existente: onClick agora chama setSendMode('once'),
      condição de destaque agora é sendMode === 'once'. Sem outra mudança. */}

  <button
    type="button"
    onClick={() => setSendMode('recurring')}
    disabled={scheduleLimitReached}
    className={`rounded-xl border-2 p-4 text-left transition-colors ${
      sendMode === 'recurring'
        ? 'border-violet-500 bg-violet-500/5'
        : 'border-border hover:bg-muted/50'
    }`}
  >
    <p className="text-2xl">🔁</p>
    <p className="mt-1 font-medium">Repetir</p>
    <p className="text-xs text-muted-foreground">Disparo automático recorrente</p>
  </button>
</div>
```

`scheduleLimitReached` é definido no Passo 6 abaixo.

- [ ] **Passo 4: Renderizar o `RecurrenceEditor` + `RecurrenceQuotaForecast` quando `isRecurring`**

Logo após o bloco do `CustomCalendar withTime` (que já serve como data-âncora, ~linha 3442-3448), adicionar:

```typescript
{isRecurring && scheduledAt && (
  <>
    <RecurrenceEditor
      anchor={new Date(scheduledAt)}
      value={recurrenceRule}
      onChange={setRecurrenceRule}
      endsAt={recurrenceEndsAt}
      onEndsAtChange={setRecurrenceEndsAt}
      maxOccurrences={recurrenceMaxOccurrences}
      onMaxOccurrencesChange={setRecurrenceMaxOccurrences}
    />
    <RecurrenceQuotaForecast
      rule={recurrenceRule}
      channel={channel}
      whatsappCampaignsRemaining={org.whatsappCampaignsRemaining}
      effectiveWhatsappCampaignLimit={org.effectiveWhatsappCampaignLimit}
    />
  </>
)}
```

(ajustar `org.whatsappCampaignsRemaining`/`org.effectiveWhatsappCampaignLimit` para os nomes exatos devolvidos por `useOrg()` no componente, conforme lido no Passo 1 da Tarefa 10).

- [ ] **Passo 5: Renderizar o `AudienceContractBanner` no Step 2, sob o seletor de `recipientMode`**

Localizar o bloco do Step 2 (Destinatários) onde `recipientMode` é escolhido, e adicionar logo abaixo o banner com a contagem já disponível em `selectedLeads.size` / `selectedWaGroups.size`:

```typescript
<AudienceContractBanner
  mode={recipientMode}
  count={recipientMode === 'whatsapp_groups' ? selectedWaGroups.size : selectedLeads.size}
  groupCount={recipientMode === 'groups' ? selectedGroups.size : undefined}
/>
```

- [ ] **Passo 6: Guard de plano -- buscar contagem de schedules ativos e desabilitar o card "Repetir"**

Adicionar, perto de outras queries do componente:

```typescript
const { data: activeSchedulesCount } = useQuery({
  queryKey: ['campaign-schedules-count', org.id],
  queryFn: async () => {
    const { count } = await supabase
      .from('campaign_schedules')
      .select('id', { count: 'exact', head: true })
      .eq('org_id', org.id)
      .eq('enabled', true)
    return count ?? 0
  },
  enabled: step === 3,
  staleTime: 60_000,
})

const isEditingSchedule = Boolean(prefill?.schedule?.id)
const scheduleLimitReached =
  !isEditingSchedule &&
  activeSchedulesCount !== undefined &&
  activeSchedulesCount >= org.campaignSchedulesLimit
```

E, abaixo do grid de 3 cards, quando `scheduleLimitReached`:

```typescript
{scheduleLimitReached && (
  <p className="text-xs text-amber-600 bg-amber-50 dark:bg-amber-900/20 rounded-xl px-3 py-2.5">
    Limite de {org.campaignSchedulesLimit} recorrências atingido para o seu plano.{' '}
    {isOrgAdmin ? 'Faça upgrade em Planos pra criar mais.' : 'Peça ao administrador pra fazer upgrade.'}
  </p>
)}
```

(usar a variável de admin já existente no componente, se houver -- não introduzir uma nova checagem de role).

- [ ] **Passo 7: Guard de público misto (manual + grupo simultâneo)**

No `goNext()` da transição Step 2 → Step 3, adicionar, antes do avanço:

```typescript
if (isRecurring && recipientMode !== 'leads' && manualLeadIds.size > 0) {
  setError('Numa recorrência, misturar seleção manual com grupos/Smart List fica ambíguo. Escolha um dos dois no passo de Destinatários.')
  return
}
```

- [ ] **Passo 8: No `onSubmit`, criar o `campaign_schedule` em vez da campanha diretamente, quando `isRecurring`**

Localizar o bloco de submit (~linhas 1250-1300 e 1420-1600) e, no topo do handler, ramificar:

```typescript
if (isRecurring) {
  const audiencePayload =
    recipientMode === 'whatsapp_groups'
      ? { audience_kind: 'whatsapp_groups' as const, audience_wa_groups: Array.from(selectedWaGroups.values()) }
      : recipientMode === 'smart_list' && smartListId
        ? { audience_kind: 'smart_list' as const, audience_smart_list_id: smartListId, audience_filters: /* filtros da smart list selecionada -- ver nota abaixo */ }
        : { audience_kind: 'manual' as const, audience_lead_ids: Array.from(selectedLeads) }

  const { error: scheduleErr } = await supabase.from('campaign_schedules').insert({
    org_id: org.id,
    created_by: profile.id,
    name,
    freq: recurrenceRule.freq,
    interval_n: recurrenceRule.intervalN,
    by_weekday: recurrenceRule.byWeekday ?? null,
    by_monthday: recurrenceRule.byMonthday ?? null,
    at_time: recurrenceRule.atTime,
    starts_on: new Date(scheduledAt).toISOString().slice(0, 10),
    ends_at: recurrenceEndsAt,
    max_occurrences: recurrenceMaxOccurrences,
    channel,
    campaign_type: campaignType,
    whatsapp_instance_id: whatsappInstanceId || null,
    email_config_id: emailConfigId || null,
    campaign_template: {
      subject, body_text: variantBodies[0], body_variants: variantBodies.length > 1 ? variantBodies : null,
      media_url: mediaUrl, media_type: mediaType, interactive: interactiveMsg,
      send_speed: sendSpeed, daily_limit: dailyLimitEnabled ? dailyLimit : null,
      random_interval: randomInterval, work_hours_start: workHoursEnabled ? workHoursStart : null,
      work_hours_end: workHoursEnabled ? workHoursEnd : null, send_optout_footer: sendOptOutFooter,
      mention_all_groups: mentionAllGroups, ab_test_sample_pct: abTestSamplePct, ab_test_eval_hours: abTestEvalHours,
    },
    steps_template: isSequence ? sequenceSteps.map((s, i) => ({ ...s, step_order: i + 1 })) : [],
    instance_configs_template: instanceSplitEntries,
    ...audiencePayload,
  })

  if (scheduleErr) throw scheduleErr
  toast.success('Recorrência criada', { description: `Primeiro disparo em ${new Date(scheduledAt).toLocaleString('pt-BR')}.` })
  onSuccess()
  return
}

// ...fluxo existente de criação de campanha única (now/once), sem alteração
```

**Nota pro implementador:** a variável `audience_filters` no ramo `smart_list` precisa vir do objeto de filtros da Smart List selecionada (já resolvido em algum estado do componente quando `smartListId` é setado, ~linha 3073-3105 -- leia esse trecho com atenção para capturar o `SmartListDefinition` correto, não apenas o array de IDs resolvidos). Substitua o comentário `/* ... */` pelo valor real encontrado.

- [ ] **Passo 9: Rodar o build**

Run: `pnpm build`
Expected: sem novos erros de tipo. Resolver qualquer erro de nome de campo divergente entre este arquivo e `DbCampaignSchedule` (Tarefa 9) ajustando o payload do INSERT, não o tipo.

- [ ] **Passo 10: Commit**

```bash
git add src/components/features/campaigns/CampaignCreateModal.tsx
git commit -m "feat(campaigns): terceiro modo Repetir no wizard, cria campaign_schedule ao inves de campanha unica"
```

---

## Tarefa 15: `src/components/campaigns/CampaignSchedulesList.tsx`

**Files:**
- Create: `src/components/campaigns/CampaignSchedulesList.tsx`

- [ ] **Passo 1: Ler `src/pages/Campaigns.tsx`**, especificamente `statusConfig` (~linhas 45-52), o `pauseMutation` (~linhas 286-308, padrão otimista) e o empty state (~linhas 646-659), pra reusar exatamente os mesmos padrões visuais.

- [ ] **Passo 2: Escrever o componente**

```typescript
// src/components/campaigns/CampaignSchedulesList.tsx
//
// Conteúdo da aba "Recorrências" em Campaigns.tsx. Lista de campaign_schedules
// da org com toggle ativa/pausada, agregados, e link pra estatísticas.

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Repeat, Trash, ChartLineUp } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { supabase } from '@/lib/supabase'
import { useOrg } from '@/contexts/OrgContext'
import { useAlertDialog } from '@/components/ui/alert-dialog'
import { describeRecurrence, type RecurrenceRule } from '@/lib/recurrence'
import type { DbCampaignSchedule } from '@/types/database'

function scheduleStatusLabel(s: DbCampaignSchedule): { label: string; classes: string } {
  if (!s.enabled) return { label: 'Encerrada', classes: 'bg-muted text-muted-foreground' }
  return { label: 'Ativa', classes: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' }
}

interface CampaignSchedulesListProps {
  orgId: string
}

export function CampaignSchedulesList({ orgId }: CampaignSchedulesListProps) {
  const queryClient = useQueryClient()
  const { dialog } = useAlertDialog()
  const org = useOrg()

  const { data: schedules, isLoading } = useQuery({
    queryKey: ['campaign-schedules', orgId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaign_schedules')
        .select('*')
        .eq('org_id', orgId)
        .order('created_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as DbCampaignSchedule[]
    },
  })

  async function toggleEnabled(schedule: DbCampaignSchedule) {
    const nextEnabled = !schedule.enabled
    queryClient.setQueryData<DbCampaignSchedule[]>(['campaign-schedules', orgId], (prev) =>
      prev?.map((s) => (s.id === schedule.id ? { ...s, enabled: nextEnabled } : s))
    )
    const { error } = await supabase
      .from('campaign_schedules')
      .update({ enabled: nextEnabled, disabled_reason: nextEnabled ? null : 'user' })
      .eq('id', schedule.id)

    if (error) {
      toast.error('Não foi possível atualizar a recorrência.')
      queryClient.invalidateQueries({ queryKey: ['campaign-schedules', orgId] })
      return
    }
    toast(nextEnabled ? 'Recorrência reativada.' : 'Recorrência pausada -- nenhum disparo até você reativar.')
  }

  async function handleDelete(schedule: DbCampaignSchedule) {
    const confirmed = await dialog({
      title: 'Excluir recorrência?',
      description: 'Excluir a recorrência não apaga as campanhas já disparadas -- só interrompe os próximos disparos.',
      confirmLabel: 'Excluir',
      variant: 'destructive',
    })
    if (!confirmed) return

    const { error } = await supabase.from('campaign_schedules').delete().eq('id', schedule.id)
    if (error) {
      toast.error('Não foi possível excluir a recorrência.')
      return
    }
    queryClient.invalidateQueries({ queryKey: ['campaign-schedules', orgId] })
    toast.success('Recorrência excluída.')
  }

  if (isLoading) {
    return <div className="py-12 text-center text-sm text-muted-foreground">Carregando recorrências…</div>
  }

  if (!schedules || schedules.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center">
        <Repeat size={40} className="text-muted-foreground" />
        <p className="font-medium">Nenhuma recorrência ativa</p>
        <p className="text-sm text-muted-foreground">Transforme uma campanha em recorrente na etapa Agendamento.</p>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        {schedules.filter((s) => s.enabled).length}/{org.campaignSchedulesLimit} do plano
      </p>
      {schedules.map((s) => {
        const status = scheduleStatusLabel(s)
        const rule: RecurrenceRule = {
          freq: s.freq, intervalN: s.interval_n, byWeekday: s.by_weekday ?? undefined,
          byMonthday: s.by_monthday ?? undefined, atTime: s.at_time,
        }
        return (
          <div key={s.id} className="rounded-2xl border border-border bg-card p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Repeat size={16} className="text-violet-500" />
                  <span className="font-medium">{s.name}</span>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${status.classes}`}>{status.label}</span>
                </div>
                <p className="mt-1 text-sm text-muted-foreground">{describeRecurrence(rule)}</p>
                {s.next_run_at && (
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Próximo: {new Date(s.next_run_at).toLocaleString('pt-BR')}
                  </p>
                )}
                {s.last_outcome && s.last_outcome !== 'created' && (
                  <p className="mt-1.5 text-xs text-amber-600 bg-amber-50 dark:bg-amber-900/20 rounded-md px-2 py-1 inline-block">
                    ⚠ Última ocorrência pulada -- {s.last_message}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => toggleEnabled(s)}
                  className={`rounded-full px-3 py-1 text-xs font-medium ${
                    s.enabled ? 'bg-emerald-500/10 text-emerald-600' : 'bg-muted text-muted-foreground'
                  }`}
                >
                  {s.enabled ? 'Ativa' : 'Pausada'}
                </button>
                <Link
                  to={`/campaigns/recorrencias/${s.id}`}
                  className="rounded-full p-1.5 hover:bg-muted"
                  title="Ver estatísticas"
                >
                  <ChartLineUp size={16} />
                </Link>
                <button type="button" onClick={() => handleDelete(s)} className="rounded-full p-1.5 hover:bg-destructive/10 text-destructive" title="Excluir">
                  <Trash size={16} />
                </button>
              </div>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {s.run_count} ocorrência(s) criada(s) · {s.skip_count} pulada(s)
            </p>
          </div>
        )
      })}
    </div>
  )
}
```

- [ ] **Passo 3: Rodar o typecheck e commit**

```bash
git add src/components/campaigns/CampaignSchedulesList.tsx
git commit -m "feat(campaigns): componente CampaignSchedulesList (aba Recorrencias)"
```

---

## Tarefa 16: Integrar em `Campaigns.tsx`

**Files:**
- Modify: `src/pages/Campaigns.tsx`

- [ ] **Passo 1: Ler o arquivo completo**, localizando: `viewMode` (~linhas 503-524), `pageRef` (~linhas 70-71) e o patcher de realtime (~linhas 320-328), `CampaignRow` e o badge "🔗 Fluxo ativo" (~linha 874), `campaigns-analytics` (~linhas 113-127), o header com os cards de resumo (~linhas 472-474), `useSearchParams` (já importado, linhas 3/66/74-80).

- [ ] **Passo 2: Estender `viewMode` para 3 estados e sincronizar com a URL**

```typescript
// ANTES: const [viewMode, setViewMode] = useState<'lista' | 'comparativo'>(...)
// DEPOIS:
const [viewMode, setViewMode] = useState<'lista' | 'recorrencias' | 'comparativo'>(
  (searchParams.get('view') as 'lista' | 'recorrencias' | 'comparativo') || 'lista'
)

function changeViewMode(mode: 'lista' | 'recorrencias' | 'comparativo') {
  setViewMode(mode)
  setSearchParams((prev) => {
    const next = new URLSearchParams(prev)
    if (mode === 'lista') next.delete('view')
    else next.set('view', mode)
    return next
  }, { replace: true })
}
```

Adicionar a pílula "Recorrências" ao grupo existente, entre "Lista" e "Comparativo", usando o ícone `Repeat` (não `ArrowsClockwise`, que já identifica campanhas de sequência nas linhas ~856/881):

```typescript
<button onClick={() => changeViewMode('recorrencias')} className={/* mesma classe condicional das outras pílulas */}>
  <Repeat size={14} /> Recorrências
  {activeSchedulesCount > 0 && <span className="ml-1 rounded-full bg-violet-500/20 px-1.5 text-xs">{activeSchedulesCount}</span>}
</button>
```

E renderizar `<CampaignSchedulesList orgId={org.id} />` (importado de `@/components/campaigns/CampaignSchedulesList`) quando `viewMode === 'recorrencias'`, ao lado da renderização condicional já existente para `'lista'`/`'comparativo'`.

- [ ] **Passo 3: `hideOccurrences` com ref espelhado (ponto de integração de risco)**

```typescript
const [hideOccurrences, setHideOccurrences] = useState(() => localStorage.getItem('dizpara:campaigns:hideOccurrences') !== 'false')
const hideOccRef = useRef(hideOccurrences)
useEffect(() => { hideOccRef.current = hideOccurrences }, [hideOccurrences])

function toggleHideOccurrences(next: boolean) {
  setHideOccurrences(next)
  localStorage.setItem('dizpara:campaigns:hideOccurrences', String(next))
  setPage(0)
}
```

Na query da lista (~linha 90), incluir `hideOccurrences` na queryKey e aplicar o filtro:

```typescript
useQuery({
  queryKey: ['campaigns', org.id, page, hideOccurrences],
  queryFn: async () => {
    let q = supabase.from('campaigns').select('*', { count: 'exact' }).eq('org_id', org.id)
    if (hideOccurrences) q = q.is('schedule_id', null)
    return q.order('created_at', { ascending: false }).range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1)
  },
  // ...resto igual
})
```

**No patcher de realtime (~linha 320-328), trocar toda referência a `pageRef.current` na composição da queryKey por incluir também `hideOccRef.current`**, exatamente no mesmo padrão já usado para `pageRef` -- sem isso, o patcher escreve numa key obsoleta e as atualizações ao vivo de status quebram silenciosamente quando o filtro está ligado.

- [ ] **Passo 4: Badge de recorrência na `CampaignRow`**

Adicionar uma query leve (mesmo padrão de `campaign-active-flows`, ~linhas 129-151):

```typescript
const { data: scheduleNames } = useQuery({
  queryKey: ['campaign-schedules-brief', org.id],
  queryFn: async () => {
    const { data } = await supabase.from('campaign_schedules').select('id, name').eq('org_id', org.id)
    return new Map((data ?? []).map((s) => [s.id, s.name]))
  },
  staleTime: 60_000,
})
```

E, no JSX de `CampaignRow`, ao lado do badge "🔗 Fluxo ativo" (linha ~874):

```typescript
{campaign.schedule_id && (
  <Link
    to={`/campaigns/recorrencias/${campaign.schedule_id}`}
    className="inline-flex items-center gap-1 rounded-full bg-violet-500/10 px-2 py-0.5 text-xs text-violet-600 dark:text-violet-400"
  >
    🔁 {scheduleNames?.get(campaign.schedule_id) ?? 'Recorrência'} #{campaign.occurrence_number}
  </Link>
)}
```

Replicar o mesmo badge no card mobile (~linhas 680-697).

- [ ] **Passo 5: Comparativo -- grupo por schedule**

No select de `campaigns-analytics` (~linha 113-127), adicionar `schedule_id, occurrence_number` à string de `.select(...)`. Adicionar um toggle `☑ Agrupar ocorrências` no header do modo comparativo, default `true` quando `schedules.length > 0`, que agrupa client-side:

```typescript
const groupedAnalytics = useMemo(() => {
  if (!groupOccurrences) return analyticsRows
  const bySchedule = new Map<string, typeof analyticsRows>()
  const standalone: typeof analyticsRows = []
  for (const row of analyticsRows) {
    if (!row.schedule_id) { standalone.push(row); continue }
    const arr = bySchedule.get(row.schedule_id) ?? []
    arr.push(row)
    bySchedule.set(row.schedule_id, arr)
  }
  const aggregated = Array.from(bySchedule.entries()).map(([scheduleId, rows]) => ({
    id: scheduleId,
    name: scheduleNames?.get(scheduleId) ?? 'Recorrência',
    sent_count: rows.reduce((sum, r) => sum + r.sent_count, 0),
    failed_count: rows.reduce((sum, r) => sum + r.failed_count, 0),
    open_count: rows.reduce((sum, r) => sum + (r.open_count ?? 0), 0),
    click_count: rows.reduce((sum, r) => sum + (r.click_count ?? 0), 0),
    occurrenceCount: rows.length,
  }))
  return [...standalone, ...aggregated].sort((a, b) => b.sent_count - a.sent_count)
}, [analyticsRows, groupOccurrences, scheduleNames])
```

- [ ] **Passo 6: Subtítulo do header**

No header de resumo (~linhas 472-474), acrescentar, quando disponível:

```typescript
{fromSchedulesCount != null && (
  <span className="text-muted-foreground"> · {fromSchedulesCount} de recorrências</span>
)}
```
(`fromSchedulesCount` vindo de `campaign_stats` só depois que esse campo existir na RPC -- usar `?? null` e não quebrar antes disso; **este campo específico da RPC `campaign_stats` fica fora do escopo desta tarefa** -- não modificar a RPC agora, só deixar o slot pronto para quando ela ganhar o campo.)

- [ ] **Passo 7: Desambiguação ao editar uma ocorrência**

No `handleEdit` (~linha 370), antes de abrir o modal, se `campaign.schedule_id` estiver presente:

```typescript
if (campaign.schedule_id) {
  const choice = await dialog({
    title: 'Esta campanha faz parte de uma recorrência',
    description: 'Editar apenas esta ocorrência ou o modelo da recorrência (afeta os próximos disparos)?',
    confirmLabel: 'Editar o modelo',
    cancelLabel: 'Só esta ocorrência',
  })
  if (choice) {
    navigate(`/campaigns/recorrencias/${campaign.schedule_id}`)
    return
  }
  // segue o fluxo de edição normal da ocorrência abaixo
}
```

(a edição do modelo de recorrência em si -- reabrir o wizard preenchido a partir de um `campaign_schedule` -- fica registrada como melhoria de v1.1 fora do escopo mínimo funcional desta tarefa; por ora, o link leva à página de detalhe da recorrência, de onde pausar/excluir/disparar-agora já resolve o caso mais comum).

- [ ] **Passo 8: Rodar o build e commit**

```bash
git add src/pages/Campaigns.tsx
git commit -m "feat(campaigns): aba Recorrencias, badge de ocorrencia, filtro, agrupamento no comparativo"
```

---

## Tarefa 17: `src/lib/scheduleInsights.ts`

**Files:**
- Create: `src/lib/scheduleInsights.ts`
- Read for reference: `src/lib/campaignInsights.ts` (modelo 1:1)

- [ ] **Passo 1: Ler `src/lib/campaignInsights.ts` por completo** pra replicar exatamente a assinatura, o guard de amostra mínima e o estilo de string de saída.

- [ ] **Passo 2: Escrever o arquivo**

```typescript
// src/lib/scheduleInsights.ts
//
// Insights de uma recorrência, modelado 1:1 em buildCampaignInsights
// (campaignInsights.ts): puro, sem IA, sem query extra, máx 3 frases.

export interface ScheduleOccurrenceRow {
  occurrence_number: number
  sent_count: number
  failed_count: number
  total_recipients: number
  created_at: string
}

const MIN_SAMPLE = 3

function deliveryRate(row: ScheduleOccurrenceRow): number {
  const total = row.sent_count + row.failed_count
  return total > 0 ? (row.sent_count / total) * 100 : 0
}

export function buildScheduleInsights(occurrences: ScheduleOccurrenceRow[]): string[] {
  const insights: string[] = []
  if (occurrences.length < MIN_SAMPLE) return insights

  const sorted = [...occurrences].sort((a, b) => a.occurrence_number - b.occurrence_number)
  const last3 = sorted.slice(-3)
  const prev3 = sorted.slice(-6, -3)

  if (prev3.length === 3) {
    const avgLast = last3.reduce((s, r) => s + deliveryRate(r), 0) / 3
    const avgPrev = prev3.reduce((s, r) => s + deliveryRate(r), 0) / 3
    if (avgPrev - avgLast >= 8) {
      insights.push(`Entrega caindo: ${avgLast.toFixed(0)}% nas últimas 3 ocorrências vs ${avgPrev.toFixed(0)}% antes. Verifique a conexão ou higienize a lista.`)
    }
  }

  const firstRecipients = sorted[0].total_recipients
  const lastRecipients = sorted[sorted.length - 1].total_recipients
  if (firstRecipients > 0) {
    const change = ((lastRecipients - firstRecipients) / firstRecipients) * 100
    if (change <= -20) {
      insights.push(`O público caiu de ${firstRecipients} para ${lastRecipients} destinatários.`)
    } else if (change >= 20) {
      insights.push(`Público cresceu ${change.toFixed(0)}% desde a 1ª ocorrência.`)
    }
  }

  return insights.slice(0, 3)
}
```

- [ ] **Passo 3: Rodar o typecheck e commit**

```bash
git add src/lib/scheduleInsights.ts
git commit -m "feat(campaigns): insights de recorrencia (scheduleInsights.ts)"
```

---

## Tarefa 18: `ScheduleTrendChart` em `LazyCampaignCharts.tsx`

**Files:**
- Modify: `src/components/charts/LazyCampaignCharts.tsx`

- [ ] **Passo 1: Ler o arquivo completo**, confirmando o padrão exato de `lazy(() => import(...).then(m => ({default: m.X})))` (usado em `CampaignDetail.tsx:57-60`), as cores hex já usadas (`#22c55e`, `#ef4444`, `#06b6d4`) e o objeto `Tooltip contentStyle` reusado em todos os gráficos do arquivo (pra dark mode funcionar de graça).

- [ ] **Passo 2: Adicionar o componente**, seguindo exatamente o padrão dos gráficos vizinhos no mesmo arquivo (mesma estrutura de `ResponsiveContainer`, mesmo `Tooltip contentStyle`):

```typescript
// Adicionar ao mesmo arquivo, junto dos outros exports lazy-loaded. Se o
// arquivo ainda não importa ComposedChart/Line/Legend/YAxis de recharts,
// acrescentar ao import existente em vez de criar um import duplicado.
import { ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts'

export interface ScheduleTrendPoint {
  date: string // 'DD/MM'
  enviados: number
  falhas: number
  taxaEntrega: number
}

export function ScheduleTrendChart({ data }: { data: ScheduleTrendPoint[] }) {
  if (data.length < 2) {
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">
        O gráfico de tendência aparece a partir da 2ª ocorrência.
      </p>
    )
  }
  return (
    <ResponsiveContainer width="100%" height={280}>
      <ComposedChart data={data}>
        <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
        <XAxis dataKey="date" fontSize={12} />
        <YAxis yAxisId="left" fontSize={12} />
        <YAxis yAxisId="right" orientation="right" fontSize={12} unit="%" />
        <Tooltip contentStyle={/* reusar exatamente o mesmo objeto já usado nos outros gráficos deste arquivo */} />
        <Legend />
        <Bar yAxisId="left" dataKey="enviados" fill="#22c55e" stackId="a" />
        <Bar yAxisId="left" dataKey="falhas" fill="#ef4444" stackId="a" />
        <Line yAxisId="right" type="monotone" dataKey="taxaEntrega" stroke="#06b6d4" strokeWidth={2} dot />
      </ComposedChart>
    </ResponsiveContainer>
  )
}
```

Registrar o export lazy no ponto central do arquivo, seguindo o padrão dos demais.

- [ ] **Passo 3: Rodar o build e commit**

```bash
git add src/components/charts/LazyCampaignCharts.tsx
git commit -m "feat(campaigns): grafico de tendencia da recorrencia (ScheduleTrendChart)"
```

---

## Tarefa 19: `src/pages/CampaignScheduleDetail.tsx`

**Files:**
- Create: `src/pages/CampaignScheduleDetail.tsx`
- Modify: `src/components/campaigns/CampaignSummaryCard.tsx` (exportar `GRADE_COLORS`)
- Modify: `src/lib/campaignHealthGrade.ts` (receber `GRADE_COLORS` extraído)

- [ ] **Passo 1: Ler `src/components/campaigns/CampaignSummaryCard.tsx`** localizando `GRADE_COLORS` (~linhas 35-40) e ler `src/lib/campaignHealthGrade.ts` completo, incluindo a assinatura exata de `computeHealthGrade` (quais campos ela espera). Ler também `src/pages/CampaignDetail.tsx` pros grids de stat cards (~linha 1166-1169).

- [ ] **Passo 2: Extrair `GRADE_COLORS`** de dentro de `CampaignSummaryCard.tsx` para `src/lib/campaignHealthGrade.ts`, exportando de lá, e importar de volta em `CampaignSummaryCard.tsx` (evita duplicar quando `CampaignScheduleDetail.tsx` também precisar).

- [ ] **Passo 3: Escrever a página**

```typescript
// src/pages/CampaignScheduleDetail.tsx
import { useMemo, lazy, Suspense } from 'react'
import { useParams, Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Play } from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import { useAlertDialog } from '@/components/ui/alert-dialog'
import { toast } from 'sonner'
import { describeRecurrence, type RecurrenceRule } from '@/lib/recurrence'
import { buildScheduleInsights } from '@/lib/scheduleInsights'
import { computeHealthGrade, GRADE_COLORS } from '@/lib/campaignHealthGrade'
import { AudienceContractBanner } from '@/components/features/campaigns/AudienceContractBanner'
import type { DbCampaignSchedule, DbCampaignScheduleRun } from '@/types/database'

const ScheduleTrendChart = lazy(() =>
  import('@/components/charts/LazyCampaignCharts').then((m) => ({ default: m.ScheduleTrendChart }))
)

export default function CampaignScheduleDetail() {
  const { id } = useParams<{ id: string }>()
  const { dialog } = useAlertDialog()

  const { data: schedule } = useQuery({
    queryKey: ['campaign-schedule', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('campaign_schedules').select('*').eq('id', id).single()
      if (error) throw error
      return data as DbCampaignSchedule
    },
    enabled: Boolean(id),
  })

  const { data: occurrences } = useQuery({
    queryKey: ['campaign-schedule-occurrences', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaigns')
        .select('id, occurrence_number, status, sent_count, failed_count, total_recipients, created_at, open_count, click_count')
        .eq('schedule_id', id)
        .order('occurrence_number', { ascending: false })
        .limit(200)
      if (error) throw error
      return data ?? []
    },
    enabled: Boolean(id),
  })

  const { data: runs } = useQuery({
    queryKey: ['campaign-schedule-runs', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaign_schedule_runs')
        .select('*')
        .eq('schedule_id', id)
        .order('ran_at', { ascending: false })
        .limit(200)
      if (error) throw error
      return (data ?? []) as DbCampaignScheduleRun[]
    },
    enabled: Boolean(id),
  })

  const totals = useMemo(() => {
    if (!occurrences) return null
    const sent = occurrences.reduce((s, o) => s + o.sent_count, 0)
    const failed = occurrences.reduce((s, o) => s + o.failed_count, 0)
    const total = sent + failed
    return { sent, failed, deliveryRate: total > 0 ? (sent / total) * 100 : 0, count: occurrences.length }
  }, [occurrences])

  const trendData = useMemo(() => {
    if (!occurrences) return []
    return [...occurrences]
      .sort((a, b) => a.occurrence_number - b.occurrence_number)
      .map((o) => ({
        date: new Date(o.created_at).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }),
        enviados: o.sent_count,
        falhas: o.failed_count,
        taxaEntrega: o.sent_count + o.failed_count > 0 ? (o.sent_count / (o.sent_count + o.failed_count)) * 100 : 0,
      }))
  }, [occurrences])

  const insights = useMemo(() => {
    if (!occurrences) return []
    return buildScheduleInsights(
      occurrences.map((o) => ({
        occurrence_number: o.occurrence_number ?? 0,
        sent_count: o.sent_count,
        failed_count: o.failed_count,
        total_recipients: o.total_recipients,
        created_at: o.created_at,
      }))
    )
  }, [occurrences])

  async function handleFireNow() {
    if (!schedule) return
    const confirmed = await dialog({
      title: 'Disparar agora?',
      description: `Isso cria uma campanha extra fora do calendário normal. O próximo disparo automático continua em ${
        schedule.next_run_at ? new Date(schedule.next_run_at).toLocaleDateString('pt-BR') : '—'
      }.`,
      confirmLabel: 'Disparar agora',
    })
    if (!confirmed) return

    const { data, error } = await supabase.rpc('create_campaign_schedule_occurrence', {
      p_schedule_id: schedule.id,
      p_due_at: new Date().toISOString(),
    })
    if (error || data?.outcome !== 'created') {
      toast.error(data?.message ?? error?.message ?? 'Não foi possível disparar agora.')
      return
    }
    toast.success('Ocorrência criada -- deve começar a disparar em até 1 minuto.')
  }

  if (!schedule) {
    return <div className="py-16 text-center text-sm text-muted-foreground">Carregando…</div>
  }

  const rule: RecurrenceRule = {
    freq: schedule.freq, intervalN: schedule.interval_n, byWeekday: schedule.by_weekday ?? undefined,
    byMonthday: schedule.by_monthday ?? undefined, atTime: schedule.at_time,
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
      <div className="print:hidden">
        <Link to="/campaigns?view=recorrencias" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft size={16} /> Campanhas · Recorrências
        </Link>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{schedule.name}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{describeRecurrence(rule)}</p>
        </div>
        <button
          type="button"
          onClick={handleFireNow}
          className="print:hidden inline-flex items-center gap-1.5 rounded-lg border border-violet-500 bg-violet-500/10 px-3 py-1.5 text-sm font-medium text-violet-700 dark:text-violet-300"
        >
          <Play size={14} weight="fill" /> Disparar agora
        </button>
      </div>

      {totals && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="rounded-xl border border-border bg-card p-3">
            <p className="text-xs text-muted-foreground">Ocorrências</p>
            <p className="text-lg font-semibold">{totals.count}</p>
          </div>
          <div className="rounded-xl border border-border bg-card p-3">
            <p className="text-xs text-muted-foreground">Enviados</p>
            <p className="text-lg font-semibold">{totals.sent}</p>
          </div>
          <div className="rounded-xl border border-border bg-card p-3">
            <p className="text-xs text-muted-foreground">Falhas</p>
            <p className="text-lg font-semibold">{totals.failed}</p>
          </div>
          <div className="rounded-xl border border-border bg-card p-3">
            <p className="text-xs text-muted-foreground">Taxa de entrega média</p>
            <p className="text-lg font-semibold">{totals.deliveryRate.toFixed(0)}%</p>
          </div>
        </div>
      )}

      <div className="rounded-xl border border-border bg-card p-4">
        <Suspense fallback={<div className="h-[280px]" />}>
          <ScheduleTrendChart data={trendData} />
        </Suspense>
      </div>

      {insights.length > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3.5 space-y-1">
          {insights.map((text, i) => (
            <p key={i} className="text-sm text-amber-700 dark:text-amber-300">💡 {text}</p>
          ))}
        </div>
      )}

      <div className="rounded-xl border border-border bg-card p-4">
        <h2 className="mb-3 font-medium">Ocorrências</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th className="pb-2">#</th><th>Data</th><th>Status</th><th>Dest.</th><th>Enviados</th><th>Falhas</th><th>Entrega</th><th>Nota</th><th></th>
              </tr>
            </thead>
            <tbody>
              {occurrences?.map((o) => {
                const rate = o.sent_count + o.failed_count > 0 ? (o.sent_count / (o.sent_count + o.failed_count)) * 100 : 0
                // computeHealthGrade espera os mesmos campos usados em CampaignDetail.tsx --
                // ler a assinatura real (Passo 1) e montar o objeto de entrada de acordo;
                // não usar cast solto (`as never`/`as any`) no código final.
                const grade = o.status === 'concluida' ? computeHealthGrade({ deliveryRate: rate }) : null
                return (
                  <tr key={o.id} className="border-t border-border">
                    <td className="py-2">{o.occurrence_number}</td>
                    <td>{new Date(o.created_at).toLocaleDateString('pt-BR')}</td>
                    <td>{o.status}</td>
                    <td>{o.total_recipients}</td>
                    <td>{o.sent_count}</td>
                    <td>{o.failed_count}</td>
                    <td className={rate >= 90 ? 'text-emerald-600' : rate >= 70 ? 'text-amber-600' : 'text-destructive'}>{rate.toFixed(0)}%</td>
                    <td>{grade && <span className={GRADE_COLORS[grade]}>{grade}</span>}</td>
                    <td><Link to={`/campaigns/${o.id}`} className="text-primary hover:underline">Ver →</Link></td>
                  </tr>
                )
              })}
              {runs?.filter((r) => r.outcome !== 'created').map((r) => (
                <tr key={r.id} className="border-t border-border text-muted-foreground">
                  <td className="py-2">{r.occurrence_number ?? '—'}</td>
                  <td>{new Date(r.due_at).toLocaleDateString('pt-BR')}</td>
                  <td colSpan={6}>Pulada -- {r.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <AudienceContractBanner
        mode={schedule.audience_kind === 'lead_group' ? 'groups' : schedule.audience_kind === 'manual' ? 'leads' : schedule.audience_kind}
        count={schedule.audience_lead_ids?.length ?? 0}
      />
    </div>
  )
}
```

**Nota pro implementador:** o objeto passado a `computeHealthGrade({ deliveryRate: rate })` acima é um esqueleto mínimo -- leia a assinatura real da função no Passo 1 e complete com todos os campos que ela de fato exige (provavelmente mais do que só `deliveryRate`, dado que o grid de `CampaignDetail.tsx` mostra vários indicadores). Resolva os tipos de verdade; não deixe cast solto no código final.

- [ ] **Passo 4: Rodar o build e commit**

```bash
git add src/pages/CampaignScheduleDetail.tsx src/components/campaigns/CampaignSummaryCard.tsx src/lib/campaignHealthGrade.ts
git commit -m "feat(campaigns): pagina de estatisticas da recorrencia (CampaignScheduleDetail)"
```

---

## Tarefa 20: Rota + prefetch

**Files:**
- Modify: `src/App.tsx`
- Modify: `src/lib/prefetchRoutes.ts`

- [ ] **Passo 1: Ler `src/App.tsx`** ao redor da rota `/campaigns/:id` (~linha 288) para copiar exatamente o mesmo padrão de lazy import + `<Suspense fallback={<PageLoadingFallback />}>` + `<PermissionRoute permissionKey="can_manage_campaigns">`.

- [ ] **Passo 2: Adicionar a rota**, ANTES da rota `/campaigns/:id` genérica (React Router v7 já prioriza segmentos estáticos sobre dinâmicos independente da ordem, mas manter a ordem por clareza):

```typescript
const CampaignScheduleDetail = lazy(() => import('@/pages/CampaignScheduleDetail'))

// junto das demais rotas de /campaigns:
<Route
  path="/campaigns/recorrencias/:id"
  element={
    <Suspense fallback={<PageLoadingFallback />}>
      <PermissionRoute permissionKey="can_manage_campaigns">
        <CampaignScheduleDetail />
      </PermissionRoute>
    </Suspense>
  }
/>
```

- [ ] **Passo 3: Adicionar ao `src/lib/prefetchRoutes.ts`** a entrada `'/campaigns/recorrencias'` seguindo o mesmo padrão das demais rotas já mapeadas.

- [ ] **Passo 4: Rodar o build e commit**

```bash
git add src/App.tsx src/lib/prefetchRoutes.ts
git commit -m "feat(campaigns): rota /campaigns/recorrencias/:id"
```

---

## Tarefa 21: Breadcrumb de ocorrência em `CampaignDetail.tsx`

**Files:**
- Modify: `src/pages/CampaignDetail.tsx`

- [ ] **Passo 1: Ler o topo do componente** (header, próximo de onde o nome/status da campanha é exibido) e confirmar que `campaign.schedule_id`/`campaign.occurrence_number` chegam no objeto já carregado (devem vir de graça, já que o `select('*')` da página traz todas as colunas).

- [ ] **Passo 2: Adicionar o breadcrumb**, condicionalmente, logo abaixo do título da campanha:

```typescript
{campaign.schedule_id && (
  <Link
    to={`/campaigns/recorrencias/${campaign.schedule_id}`}
    className="inline-flex items-center gap-1 text-xs text-violet-600 dark:text-violet-400 hover:underline"
  >
    🔁 Ocorrência #{campaign.occurrence_number} de uma recorrência ↗
  </Link>
)}
```

- [ ] **Passo 3: Rodar o build e commit**

```bash
git add src/pages/CampaignDetail.tsx
git commit -m "feat(campaigns): breadcrumb de ocorrencia de recorrencia em CampaignDetail"
```

---

## Tarefa 22: Deploy (controller -- envolve SSH/produção, não delegar a subagente)

- [ ] Deploy das migrations 448-452 (dry-run BEGIN/ROLLBACK → aplicação real → verificação, uma por uma, na ordem).
- [ ] Deploy da Edge Function `create-campaign-occurrences` (SFTP + restart do container `functions`).
- [ ] Deploy da migration 453 (cron) -- depois da Edge Function já estar no ar, pra não ter cron chamando função inexistente.
- [ ] Build local (`pnpm build`) pra ter o hash do bundle, deploy do frontend via trigger Easypanel, poll até `https://dizpara.com/` servir o novo hash.
- [ ] Confirmar `git push` (o Easypanel builda do GitHub, não do working tree local).

---

## Tarefa 23: Verificação ao vivo (controller)

- [ ] Confirmar em produção que `campaign_recipients_dedup` sumiu e os dois índices parciais permanecem.
- [ ] Criar uma recorrência **diária** de e-mail via UI (Playwright), com Smart List, `at_time` ~2 minutos no futuro. Confirmar que a ocorrência #1 nasce `agendada` e dispara em ≤1min pelo cron existente (`dizpara-resume-next-batch`), e que `next_run_at` avança pro dia seguinte.
- [ ] Adicionar um lead novo que entra nos filtros da Smart List → usar "Disparar agora" na página de detalhe → confirmar que o público resolvido **cresceu** (prova de que a re-resolução funciona, não é mais snapshot).
- [ ] Com a ocorrência #2 ainda `enviando`, forçar "Disparar agora" de novo → confirmar `skipped_overlap` em `campaign_schedule_runs` + notificação.
- [ ] Zerar temporariamente a cota de WhatsApp de uma org de teste → confirmar `skipped_quota`, notificação com link de billing, e que `next_run_at` continua armado (não desativa a recorrência).
- [ ] Smart List vazia → confirmar `skipped_empty_audience` e que nenhuma linha `rascunho` órfã sobra em `campaigns`.
- [ ] Chamar a Edge Function duas vezes em paralelo (dois POSTs simultâneos) → confirmar que a UNIQUE `(schedule_id, occurrence_number)` impede ocorrência duplicada.
- [ ] Testar toggle Ativa/Pausada na lista de recorrências, tema claro **e** escuro.
- [ ] Regressão: criar uma campanha normal (não recorrente) e confirmar que continua criando/agendando/disparando exatamente como antes; confirmar que o filtro "Ocultar ocorrências" ligado e desligado não quebra as atualizações ao vivo de status na lista.
- [ ] Limpar todos os dados sintéticos de teste (schedules, campanhas, org de teste com cota zerada) ao final.

---

## Self-Review (já aplicado antes de salvar este plano)

1. **Cobertura da spec:** as 4 decisões do usuário (linha "Decisões já tomadas") estão implementadas -- decisão 1 na Tarefa 2 (schedule_id + UNIQUE), decisão 2 na Tarefa 3 (freq/interval/at_time + clamp), decisão 3 na Tarefa 4 (guard de sobreposição incluindo `pausada`), decisão 4 na Tarefa 6 (peek de cota sem consumir, mantém `next_run_at` armado).
2. **Placeholder scan:** removidos "TBD"/vago; onde uma tarefa depende de ler o arquivo real primeiro (ex.: nomes de linha exatos, assinatura de `computeHealthGrade`, schema de `platform_error_log`), isso é instrução explícita de leitura, não uma lacuna de especificação -- e o código final não deve conter casts soltos como placeholder.
3. **Consistência de tipos:** `DbCampaignSchedule` (Tarefa 9) é a mesma interface referenciada em `CampaignSchedulesList.tsx` (Tarefa 15) e `CampaignScheduleDetail.tsx` (Tarefa 19); `RecurrenceRule` (Tarefa 8) é o mesmo shape usado em `RecurrenceEditor` (13), `RecurrenceQuotaForecast` (12) e `CampaignScheduleDetail` (19); `skip_count` é de fato incrementado na Edge Function (Tarefa 6) usando o valor lido no select inicial, sem depender de aritmética no `.update()` do client.
4. **Escopo:** edição do *modelo* de uma recorrência existente (reabrir o wizard a partir de um schedule) foi deliberadamente adiada pra v1.1 (Tarefa 16, Passo 7) -- pausar/excluir/disparar-agora cobre o caso funcional mínimo do pedido do usuário.
