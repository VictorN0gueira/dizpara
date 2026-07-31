-- Ultimate Code Review — Fase 2.12 (MÉDIO): get_instance_health concedida
-- a `anon` sem necessidade — a função lê saúde/risco de uma instância
-- WhatsApp (migration 349), sempre chamada a partir de telas autenticadas
-- (InstanceHealthPanel). Nenhum caminho anônimo do produto precisa dela.

REVOKE EXECUTE ON FUNCTION public.get_instance_health(uuid, uuid) FROM anon;
