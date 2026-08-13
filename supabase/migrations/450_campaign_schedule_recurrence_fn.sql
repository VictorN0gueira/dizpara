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
