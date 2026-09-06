-- Migration 494: seleção justa entre orgs pro cron do Radar + aumento de
-- frequência/lote.
--
-- Ver docs/superpowers/specs/2026-09-06-radar-capacidade-justica-design.md
-- pro raciocínio completo. Resumo: run-radar-scans hoje seleciona monitores
-- vencidos por ORDER BY next_scan_at ASC LIMIT 3, globalmente — uma org com
-- muitos monitores atrasados pode fazer as de outras esperarem
-- indefinidamente. Esta função replica o mesmo padrão de rodízio-por-org já
-- provado em produção em claim_pending_flow_runs (migration 462), mas
-- SÓ-DE-LEITURA (devolve os IDs em ordem justa; NÃO faz claim/UPDATE — a
-- lógica de claim atômico já existente em run-radar-scans/index.ts
-- continua 100% intacta, minimizando risco de regressão).
CREATE OR REPLACE FUNCTION public.radar_due_monitors_fair(p_limit int)
RETURNS TABLE(id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT id FROM (
    SELECT id, next_scan_at,
           row_number() OVER (PARTITION BY org_id ORDER BY next_scan_at) AS org_rank
    FROM public.radar_monitors
    WHERE active = true AND scanning = false AND next_scan_at <= now()
  ) ranked
  ORDER BY org_rank, next_scan_at
  LIMIT p_limit;
$$;

REVOKE ALL ON FUNCTION public.radar_due_monitors_fair(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.radar_due_monitors_fair(int) TO service_role;

-- Reagenda dizpara-run-radar-scans de */30 pra */5 minutos.
--
-- ACHADO AO VIVO (não estava na spec/plano original): o padrão de
-- "cron.unschedule('nome text')" usado pela migration 192_radar_cron.sql
-- pra (supostamente) reagendar com segurança NUNCA funcionou de verdade
-- quando a migration é aplicada como o role supabase_admin — o
-- overload unschedule(job_name text) do pg_cron filtra internamente por
-- `username = current_user`, e todo cron job deste projeto foi criado
-- com username='postgres' (confirmado ao vivo: SELECT username FROM
-- cron.job), nunca 'supabase_admin'. Um dry-run revelou o sintoma exato:
-- a migration "reagendada" resultou em DOIS jobs com o mesmo nome (um
-- */30, outro */5) em vez de substituir o antigo — o unschedule(text)
-- lançava 'could not find valid entry for job...', engolido em silêncio
-- pelo EXCEPTION WHEN OTHERS THEN NULL da migration 192, e o
-- cron.schedule() seguinte sempre insere uma linha nova (nunca faz
-- upsert por nome). Nenhum job duplicado real foi encontrado em
-- produção por esse motivo até agora (confirmado via GROUP BY jobname
-- HAVING count(*) > 1) — aparentemente nenhuma migration anterior
-- precisou reagendar um job JÁ EXISTENTE por esse caminho — mas o
-- padrão em si estava quebrado e teria duplicado silenciosamente na
-- primeira vez que fosse exercido, como agora.
--
-- Fix: cron.unschedule(job_id bigint) NÃO filtra por username (testado
-- ao vivo, funciona independente do dono do job) — busca o jobid pelo
-- nome primeiro, e só chama unschedule se encontrar, sem depender de
-- capturar exceção.
DO $$
DECLARE
  v_jobid bigint;
BEGIN
  SELECT jobid INTO v_jobid FROM cron.job WHERE jobname = 'dizpara-run-radar-scans';
  IF v_jobid IS NOT NULL THEN
    PERFORM cron.unschedule(v_jobid);
  END IF;
END $$;

SELECT cron.schedule(
  'dizpara-run-radar-scans',
  '*/5 * * * *',
  $cron_cmd$ SELECT public.trigger_radar_scans(); $cron_cmd$
);
