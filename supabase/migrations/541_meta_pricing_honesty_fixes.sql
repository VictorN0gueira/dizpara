-- Migration 541 — corrige 2 imprecisões reais achadas numa auditoria de
-- honestidade pós-deploy (2026-09-30, 4 agentes em paralelo revisando o
-- plano de adaptação à mudança de cobrança da Meta):
--
-- 1) get_org_service_message_usage (migration 539) tratava a cota grátis
--    de 1.000 mensagens/mês como POR NÚMERO (agrupava só por instance_id),
--    mas a regra real da Meta é POR WABA -- uma WABA pode ter vários
--    números de telefone (whatsapp_instances.waba_id já modela isso desde
--    a migration 515). Se uma org tivesse 2 instâncias meta_official na
--    MESMA WABA, cada uma mostraria "1.000 grátis restantes"
--    independentemente, quando na realidade a Meta só dá 1.000 TOTAL
--    compartilhado entre os dois números -- overclaim real, mesmo que hoje
--    (2026-09-30) não haja nenhum caso assim em produção (só 1 WABA/
--    instância no banco inteiro). Corrigido somando as mensagens de TODAS
--    as instâncias da mesma waba_id antes de calcular o restante; usa
--    COALESCE(waba_id, id::text) como chave de agrupamento pra nunca juntar
--    2 WABAs diferentes só porque ambas têm waba_id NULL (ainda não
--    resolvido) -- cada instância sem waba_id conhecido continua isolada,
--    igual ao comportamento anterior.
--
-- 2) admin_waba_health (migration 540) dava o MESMO risk_rank (2, o mais
--    baixo) pra billing_status='unknown' (default de toda instância nova,
--    migration 532 -- nunca verificado na Graph API ainda) e pra 'ok'
--    (confirmado saudável). Uma WABA recém-conectada aparecia disfarçada
--    de "sem risco" na lista que o superadmin usa pra escanear risco de
--    cima pra baixo. Corrigido subindo 'unknown' pro mesmo rank de
--    qualidade YELLOW/billing limited (rank 1) -- "ainda não sabemos" deve
--    chamar atenção tanto quanto "sabemos que está degradado", nunca menos
--    que isso.

CREATE OR REPLACE FUNCTION public.get_org_service_message_usage(p_org_id uuid)
RETURNS TABLE (
  instance_id uuid,
  instance_name text,
  service_messages_this_month bigint,
  free_quota_remaining_estimate bigint
)
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
  IF p_org_id IS DISTINCT FROM public.my_org_id() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  WITH per_instance AS (
    SELECT
      wi.id,
      wi.instance_name,
      COALESCE(wi.waba_id, wi.id::text) AS waba_key,
      COUNT(wm.id) AS instance_count
    FROM public.whatsapp_instances wi
    LEFT JOIN public.whatsapp_messages wm
      ON wm.instance_id = wi.id
      AND wm.direction = 'outbound'
      AND wm.variant = 'free'
      AND wm.sent_at >= date_trunc('month', now())
    WHERE wi.org_id = p_org_id
      AND wi.provider = 'meta_official'
    GROUP BY wi.id, wi.instance_name, wi.waba_id
  ),
  waba_totals AS (
    SELECT waba_key, SUM(instance_count)::bigint AS total_count
    FROM per_instance
    GROUP BY waba_key
  )
  SELECT
    pi.id,
    pi.instance_name,
    pi.instance_count,
    GREATEST(0, 1000 - wt.total_count) AS free_quota_remaining_estimate
  FROM per_instance pi
  JOIN waba_totals wt ON wt.waba_key = pi.waba_key;
END;
$$;

REVOKE ALL ON FUNCTION public.get_org_service_message_usage(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_org_service_message_usage(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_waba_health()
RETURNS TABLE (
  org_id uuid,
  org_name text,
  instance_id uuid,
  instance_name text,
  quality_rating text,
  messaging_limit_tier text,
  billing_status text,
  billing_checked_at timestamptz,
  risk_rank int
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    o.id,
    o.name,
    wi.id,
    wi.instance_name,
    wi.quality_rating,
    wi.messaging_limit_tier,
    wi.billing_status,
    wi.billing_checked_at,
    CASE
      WHEN wi.quality_rating = 'RED' OR wi.billing_status IN ('blocked', 'missing') THEN 0
      WHEN wi.quality_rating = 'YELLOW' OR wi.billing_status IN ('limited', 'unknown') THEN 1
      ELSE 2
    END AS risk_rank
  FROM public.whatsapp_instances wi
  JOIN public.organizations o ON o.id = wi.org_id
  WHERE wi.provider = 'meta_official'
  ORDER BY risk_rank ASC, wi.billing_checked_at ASC NULLS FIRST;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_waba_health() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_waba_health() TO authenticated;
