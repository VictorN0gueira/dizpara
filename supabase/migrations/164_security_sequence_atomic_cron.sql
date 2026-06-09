-- Migration 164: Security & Bug — fix sequence step 1 + atomic sent_today + cron secret rotation
--
-- ══════════════════════════════════════════════════════════════════════════════
-- 1. FIX get_ready_sequence_steps — migration 135 broke step 1 for all sequences
-- ══════════════════════════════════════════════════════════════════════════════
-- PROBLEM: Migration 135 rewrote this function and dropped the UNION ALL branch
-- for step_order = 1. The remaining JOIN path requires a predecessor row to exist,
-- but step 1 has no predecessor → the JOIN never matches → step 1 is PERMANENTLY
-- stuck in 'pending' and sequences never start.
-- FIX: Restore the UNION ALL with a dedicated branch for step_order = 1 that
-- only requires the campaign to be active and a valid subscription to exist.

CREATE OR REPLACE FUNCTION public.get_ready_sequence_steps()
RETURNS TABLE (id uuid, campaign_id uuid, org_id uuid, step_order integer, channel text, delay_condition text)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  -- Step 1: no predecessor required — fires when campaign is active + subscription ok
  SELECT cs.id, cs.campaign_id, cs.org_id, cs.step_order, cs.channel, cs.delay_condition
  FROM campaign_steps cs
  JOIN subscriptions sub ON (sub.org_id = cs.org_id AND sub.status IN ('active', 'past_due', 'trialing'))
  WHERE cs.status = 'pending'
    AND cs.step_order = 1
    AND EXISTS (
      SELECT 1 FROM campaigns c
      WHERE c.id = cs.campaign_id AND c.status IN ('enviando', 'concluida')
    )

  UNION ALL

  -- Steps 2+: require previous step completed and delay elapsed
  SELECT cs.id, cs.campaign_id, cs.org_id, cs.step_order, cs.channel, cs.delay_condition
  FROM campaign_steps cs
  JOIN campaign_steps prev_cs ON (
    prev_cs.campaign_id = cs.campaign_id
    AND prev_cs.step_order = cs.step_order - 1
  )
  JOIN subscriptions sub ON (sub.org_id = cs.org_id AND sub.status IN ('active', 'past_due', 'trialing'))
  WHERE cs.status = 'pending'
    AND cs.step_order > 1
    AND prev_cs.status = 'completed'
    AND prev_cs.completed_at + (cs.delay_hours || ' hours')::interval <= now()
    AND EXISTS (
      SELECT 1 FROM campaigns c
      WHERE c.id = cs.campaign_id AND c.status IN ('enviando', 'concluida')
    );
$$;

-- ══════════════════════════════════════════════════════════════════════════════
-- 2. atomic_increment_sent_today — prevents double-send race condition
-- ══════════════════════════════════════════════════════════════════════════════
-- PROBLEM: send-email and send-whatsapp both read sent_today from the campaign
-- row at the start of execution, process a batch, then write sentToday + sent.
-- If two instances run in parallel (e.g. cron fires while user clicks "Resume"),
-- both read the same initial value and both write sentToday + N — the counter
-- ends up recording only one batch when two were actually sent, allowing the
-- daily limit to be exceeded by up to 1 full batch (50 emails).
-- FIX: Atomic UPDATE with FOR UPDATE lock. Caller passes the delta (number sent)
-- and the current date (BRT). Returns the new sent_today value.

CREATE OR REPLACE FUNCTION public.atomic_increment_sent_today(
  p_campaign_id uuid,
  p_delta       integer,
  p_date        text      -- YYYY-MM-DD in BRT; passed by the caller
)
RETURNS integer           -- new sent_today value after increment
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_current      integer;
  v_current_date text;
  v_new          integer;
BEGIN
  -- Pessimistic lock: prevents two concurrent callers from both reading
  -- the same value and both adding their delta independently.
  SELECT sent_today, sent_today_date
    INTO v_current, v_current_date
    FROM campaigns
   WHERE id = p_campaign_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  -- Day boundary reset: if stored date differs from today, the counter
  -- belongs to a previous day and must start from 0 before incrementing.
  IF v_current_date IS DISTINCT FROM p_date THEN
    v_current := 0;
  END IF;

  v_new := v_current + p_delta;

  UPDATE campaigns
     SET sent_today      = v_new,
         sent_today_date = p_date
   WHERE id = p_campaign_id;

  RETURN v_new;
END;
$$;

-- Grant execute to service_role only — this RPC manipulates financials (daily caps).
-- Authenticated users must never call it directly.
REVOKE ALL ON FUNCTION public.atomic_increment_sent_today(uuid, integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atomic_increment_sent_today(uuid, integer, text) FROM authenticated;
REVOKE ALL ON FUNCTION public.atomic_increment_sent_today(uuid, integer, text) FROM anon;

-- ══════════════════════════════════════════════════════════════════════════════
-- 3. Cron: replace hardcoded service_role JWT with CRON_SECRET from db settings
-- ══════════════════════════════════════════════════════════════════════════════
-- PROBLEM: The previous cron for dizpara-generate-blog-post embedded the
-- service_role JWT directly in the migration file, exposing it in git history
-- and in pg_cron.job.command (visible to any DB user with SELECT on cron schema).
-- FIX: Use current_setting('app.cron_secret', true) — same pattern as migration
-- 160/161. Requires that app.cron_secret is set in the DB:
--   ALTER DATABASE postgres SET app.cron_secret = '<your-cron-secret>';
--   SELECT pg_reload_conf();
-- generate-blog-post already accepts CRON_SECRET in its Authorization check
-- (alongside service_role key) so no function changes are needed.

DO $$ BEGIN
  BEGIN PERFORM cron.unschedule('dizpara-generate-blog-post'); EXCEPTION WHEN OTHERS THEN NULL; END;
END $$;

SELECT cron.schedule(
  'dizpara-generate-blog-post',
  '0 11 * * 1',
  $cron_cmd$
  SELECT net.http_post(
    url     := current_setting('app.supabase_url', true) || '/functions/v1/generate-blog-post',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || current_setting('app.cron_secret', true)
    ),
    body    := '{"auto": true}'::jsonb
  );
  $cron_cmd$
);
