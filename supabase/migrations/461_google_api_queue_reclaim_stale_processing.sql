-- Migration 461 — Reclaim de linhas travadas em 'processing' na fila de
-- chamadas ao Google (google_api_request_queue, migration 460).
--
-- Achado real na revisão de qualidade da Task 3 (2026-09-02): se qualquer uma
-- das 3 escritas finais do trabalhador (process-google-api-queue) falhar de
-- verdade (blip de rede/DB — já vimos instabilidades reais de infra neste
-- projeto: FD leak do dockerd, zumbi do postgres-meta), a linha fica presa em
-- 'processing' pra sempre — nem claim_google_api_requests (só olha
-- 'pending') nem o heartbeat de 1 minuto (idem) enxergam esse estado.
--
-- O próprio projeto já resolve esse exato problema em ~10 filas diferentes
-- com um reclaim por idade de claimed_at (ex: migrations 056, 199, 201, 202,
-- 204, 206, 207, 216, 221, 222, 361, 378; watchdogs equivalentes em
-- flow-processor e auto-resume-campaigns). Aplica o mesmo padrão aqui: uma
-- linha 'processing' há mais de 2 minutos (bem acima do tempo máximo real de
-- processamento por linha: até 10s de timeout do Google + até 5s de espera
-- do rate limiter) é tratada como órfã e volta a ser capturável, sem
-- incrementar attempts (o processamento anterior nunca chegou a concluir de
-- verdade, então não deve contar como uma tentativa gasta).
create or replace function public.claim_google_api_requests(p_batch_size int default 10)
returns setof public.google_api_request_queue
language sql
security definer
set search_path = public
as $$
  update public.google_api_request_queue
  set status = 'processing', claimed_at = now()
  where id in (
    select id from public.google_api_request_queue
    where (
      (status = 'pending' and (next_attempt_at is null or next_attempt_at <= now()))
      or (status = 'processing' and claimed_at < now() - interval '2 minutes')
    )
    order by priority desc, created_at asc
    limit p_batch_size
    for update skip locked
  )
  returning *;
$$;

revoke all on function public.claim_google_api_requests(int) from public;
grant execute on function public.claim_google_api_requests(int) to service_role;
