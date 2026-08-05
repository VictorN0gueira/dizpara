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
