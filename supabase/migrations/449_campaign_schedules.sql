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
