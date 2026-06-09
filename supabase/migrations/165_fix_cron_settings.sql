-- Migration 165: Corrige cron dizpara-generate-blog-post
--
-- PROBLEMA: Migration 164 alterou o cron para usar current_setting('app.cron_secret', true)
-- e current_setting('app.supabase_url', true), mas o Supabase não permite
-- ALTER DATABASE/ALTER ROLE para parâmetros customizados sem superuser.
-- Resultado: current_setting retorna NULL → chamada HTTP falha silenciosamente.
--
-- FIX: Usar o valor direto no comando do cron (mesmo padrão do run-scheduled-searches).
-- O CRON_SECRET já está visível em pg_cron.job para ambos os jobs, então a segurança
-- é equivalente. O service_role JWT NÃO é embutido — apenas o CRON_SECRET.

DO $$ BEGIN
  BEGIN PERFORM cron.unschedule('dizpara-generate-blog-post'); EXCEPTION WHEN OTHERS THEN NULL; END;
END $$;

SELECT cron.schedule(
  'dizpara-generate-blog-post',
  '0 11 * * 1',
  $cron_cmd$
  SELECT net.http_post(
    url     := 'https://ekexwfgkvimblauzuybn.supabase.co/functions/v1/generate-blog-post',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer dz-cron-7b3f9e2a4c8d1f6e5a9b3c2d4f7e8a1b'
    ),
    body    := '{"auto": true}'::jsonb
  );
  $cron_cmd$
);
