-- Migration: tabela campaign_steps para campanhas multicanal em sequência
-- campaign_type é text simples com CHECK (não enum) — nenhum ALTER TYPE necessário

-- Passos de uma sequência de campanha
CREATE TABLE IF NOT EXISTS campaign_steps (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id     uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  org_id          uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  step_order      integer NOT NULL CHECK (step_order >= 1),
  channel         text NOT NULL CHECK (channel IN ('email', 'whatsapp')),
  subject         text,
  body_html       text,
  body_text       text,
  media_url       text,
  media_type      text,
  email_config_id         uuid REFERENCES email_configs(id),
  whatsapp_instance_id    uuid REFERENCES whatsapp_instances(id),
  delay_hours             integer NOT NULL DEFAULT 0,
  delay_condition         text NOT NULL DEFAULT 'always'
                          CHECK (delay_condition IN ('always', 'if_not_opened', 'if_not_clicked', 'if_not_replied')),
  status          text NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'running', 'completed', 'skipped')),
  started_at      timestamptz,
  completed_at    timestamptz,
  total_sent      integer NOT NULL DEFAULT 0,
  total_failed    integer NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (campaign_id, step_order)
);

ALTER TABLE campaign_steps ENABLE ROW LEVEL SECURITY;

CREATE POLICY "org members can manage their campaign steps"
ON campaign_steps FOR ALL
USING (
  org_id IN (
    SELECT org_id FROM profiles WHERE id = auth.uid()
  )
);

CREATE INDEX campaign_steps_campaign_idx ON campaign_steps (campaign_id, step_order);
CREATE INDEX campaign_steps_status_idx   ON campaign_steps (status, delay_condition)
  WHERE status = 'pending';

ALTER TABLE campaign_recipients
  ADD COLUMN IF NOT EXISTS step_id uuid REFERENCES campaign_steps(id);

CREATE INDEX campaign_recipients_step_idx ON campaign_recipients (step_id)
  WHERE step_id IS NOT NULL;

CREATE OR REPLACE FUNCTION update_campaign_steps_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END;
$$;

CREATE TRIGGER campaign_steps_updated_at
  BEFORE UPDATE ON campaign_steps
  FOR EACH ROW EXECUTE FUNCTION update_campaign_steps_updated_at();

-- Cron: verificar passos prontos para avançar a cada 30 minutos
SELECT cron.schedule(
  'advance-sequence-steps',
  '*/30 * * * *',
  $$
    SELECT net.http_post(
      url := current_setting('app.supabase_url') || '/functions/v1/advance-sequence',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || current_setting('app.service_role_key')
      ),
      body := '{}'::jsonb
    );
  $$
)
ON CONFLICT (jobname) DO UPDATE SET schedule = EXCLUDED.schedule;
