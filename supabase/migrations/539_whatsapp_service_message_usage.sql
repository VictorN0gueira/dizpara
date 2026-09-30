-- Migration 539 — RPC de consumo APROXIMADO de mensagens de serviço do mês
-- civil corrente, por instância (WABA). "Aproximado" de propósito: a Meta é
-- a fonte autoritativa de cobrança (cliente paga direto, ver contexto no
-- plano) -- esta RPC conta pelo NOSSO outbound (whatsapp_messages.variant
-- = 'free', migration 538), não pela fatura real da Meta. Suficiente pra dar
-- visibilidade/alerta ao cliente, nunca deve ser apresentada como valor
-- exato ou cobrança oficial.
--
-- p_org_id = my_org_id(): protege contra virar oráculo cross-org (RPC
-- chamada direto pelo frontend via supabase.rpc, precisa ser RLS-aware).
-- Sem SECURITY DEFINER de propósito -- roda como SECURITY INVOKER (default),
-- então a RLS de whatsapp_instances/whatsapp_messages (org_id = my_org_id())
-- já filtraria sozinha; o check explícito é defesa em profundidade e documenta
-- a intenção, mesmo padrão já usado em get_org_members/get_org_invites
-- (migration 140) e check_subscription_active (migration 473) pra RPCs que
-- recebem p_org_id como parâmetro.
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
  SELECT
    wi.id,
    wi.instance_name,
    COUNT(wm.id) AS service_messages_this_month,
    GREATEST(0, 1000 - COUNT(wm.id)) AS free_quota_remaining_estimate
  FROM public.whatsapp_instances wi
  LEFT JOIN public.whatsapp_messages wm
    ON wm.instance_id = wi.id
    AND wm.direction = 'outbound'
    AND wm.variant = 'free'
    AND wm.sent_at >= date_trunc('month', now())
  WHERE wi.org_id = p_org_id
    AND wi.provider = 'meta_official'
  GROUP BY wi.id, wi.instance_name;
END;
$$;

REVOKE ALL ON FUNCTION public.get_org_service_message_usage(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_org_service_message_usage(uuid) TO authenticated;
