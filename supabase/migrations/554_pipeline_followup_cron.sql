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
    -- Fix 3 (CRITICAL, review final whole-branch): sem timeout_milliseconds
    -- explícito, o default do pg_net é ~5000ms -- baixo demais pra um envio
    -- de SMTP/WhatsApp que rotineiramente passa de 5s (todos os outros ~12
    -- crons deste projeto que chamam net.http_post setam entre 10000 e
    -- 30000ms, ver ex. migrations 212/284/327). 30000ms alinhado com o maior
    -- precedente existente.
    PERFORM net.http_post(
      url     := v_url || '/functions/v1/trigger-processor',
      body    := jsonb_build_object('event', 'pipeline_followup_due', 'schedule_id', v_row.id::text),
      headers := jsonb_build_object('Content-Type', 'application/json', 'X-Internal-Token', v_token),
      timeout_milliseconds := 30000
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
