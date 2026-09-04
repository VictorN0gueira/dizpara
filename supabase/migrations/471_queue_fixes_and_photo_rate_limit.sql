-- Migration 471 — Fecha os achados MÉDIOS restantes da revisão de
-- segurança de 2026-09-04 sobre a fila de chamadas ao Google
-- (google_api_request_queue) e as chamadas de Photos API.
--
-- 1) Heartbeat só acordava o worker quando havia linha 'pending' — uma
--    linha travada em 'processing' (worker morreu no meio, sem deixar
--    nenhuma 'pending' nova) não disparava o heartbeat, mesmo já elegível
--    pro reclaim de 2min da migration 461. Só se autocurava quando QUALQUER
--    busca nova (de qualquer org) chamasse process-google-api-queue de
--    novo. Em janela de baixíssimo tráfego (madrugada, sem Radar ativo) a
--    linha podia ficar órfã por um tempo indeterminado. Fix: a condição de
--    existência agora também cobre 'processing' há mais de 2 minutos.
--
-- 2) Rate limit para chamadas de Photos API do Google — hoje
--    resolvePhotosForPlaces() (collect-leads) chama a Photos API direto,
--    em lotes de até 25 requisições CONCORRENTES por chunk, sem nenhuma
--    coordenação entre orgs buscando ao mesmo tempo — exatamente a classe
--    de rajada descoordenada que motivou criar a fila de search_text/
--    geocode (migration 460, achado real de 403 intermitente em produção).
--    Não movemos a Photos API pra dentro da fila (o resultado é binário —
--    bytes de imagem — não cabe bem no formato jsonb da fila atual, e
--    isso seria uma reescrita maior). Em vez disso, o código TS
--    (_shared/place-photo.ts) passa a usar o MESMO rate-limiter atômico
--    (check_rate_limit, já existente desde a migration 116, já usado pelo
--    worker da fila) diretamente nas chamadas de foto — nenhuma tabela ou
--    função nova é necessária aqui, só a chamada do lado da Edge Function.

-- ── Heartbeat: também acorda o worker se houver 'processing' travado ──
DO $$ BEGIN PERFORM cron.unschedule('dizpara-google-api-queue-heartbeat'); EXCEPTION WHEN OTHERS THEN NULL; END $$;

select cron.schedule(
  'dizpara-google-api-queue-heartbeat',
  '* * * * *',
  $cron$
  with cfg as (
    select
      (select decrypted_secret from vault.decrypted_secrets where name = 'storage_supabase_url' limit 1) as url,
      (select decrypted_secret from vault.decrypted_secrets where name = 'internal_function_token' limit 1) as token
  )
  select net.http_post(
    url := cfg.url || '/functions/v1/process-google-api-queue',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Internal-Token', cfg.token)
  )
  from cfg
  where cfg.url is not null
    and cfg.token is not null
    and exists (
      select 1 from public.google_api_request_queue
      where status = 'pending'
         or (status = 'processing' and claimed_at < now() - interval '2 minutes')
    )
  $cron$
);
