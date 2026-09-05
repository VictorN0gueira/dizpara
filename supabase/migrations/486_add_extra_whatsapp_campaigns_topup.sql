-- Migration 486 — implementa de verdade o topup de "extra_whatsapp_campaigns"
-- (pedido do usuário depois da mega-auditoria: a coluna já existia e era
-- decrementada/estornada em OrgContext.tsx, mas nunca existiu um jeito de
-- comprar — sem Price ID, sem handler no webhook, sem UI). RPCs espelham
-- add_extra_leads/deduct_extra_leads exatamente (mesma idempotência via
-- stripe_processed_events, mesmo lock pessimista, mesmo audit log).

CREATE OR REPLACE FUNCTION public.add_extra_whatsapp_campaigns(
  p_org_id uuid, p_amount integer, p_stripe_session_id text DEFAULT NULL::text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
declare
  v_new_total integer;
  v_event_key text;
  v_already_processed boolean := false;
begin
  -- Validacao defensiva — defesa em profundidade (Stripe API ja limita)
  if p_amount <= 0 or p_amount > 100000 then
    raise exception 'Quantidade invalida: %', p_amount
      using errcode = 'check_violation';
  end if;

  -- Idempotencia: se session_id foi fornecido e ja processou, no-op
  if p_stripe_session_id is not null and length(p_stripe_session_id) > 0 then
    v_event_key := 'topup:' || p_stripe_session_id;

    -- Try-insert; se ja existe, marcamos como dup
    begin
      insert into public.stripe_processed_events (event_key, metadata)
      values (v_event_key, jsonb_build_object('org_id', p_org_id, 'amount', p_amount));
    exception when unique_violation then
      v_already_processed := true;
    end;

    if v_already_processed then
      -- Retorna o total atual sem creditar de novo
      select extra_whatsapp_campaigns into v_new_total from public.organizations where id = p_org_id;
      return coalesce(v_new_total, 0);
    end if;
  end if;

  -- Lock pessimista da org pra evitar race com outros credits/reservations
  perform 1 from public.organizations where id = p_org_id for update;

  update public.organizations
  set extra_whatsapp_campaigns = coalesce(extra_whatsapp_campaigns, 0) + p_amount
  where id = p_org_id
  returning extra_whatsapp_campaigns into v_new_total;

  if v_new_total is null then
    raise exception 'Org nao encontrada: %', p_org_id
      using errcode = 'foreign_key_violation';
  end if;

  -- Audit (admin_id = null = sistema)
  insert into public.admin_audit_log (admin_id, action, target_org_id, metadata)
  values (
    null,
    'add_extra_whatsapp_campaigns',
    p_org_id,
    jsonb_build_object(
      'amount', p_amount,
      'stripe_session_id', p_stripe_session_id,
      'new_extra_total', v_new_total
    )
  );

  return v_new_total;
end;
$$;

CREATE OR REPLACE FUNCTION public.deduct_extra_whatsapp_campaigns(p_org_id uuid, p_amount integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  -- Atômico: nunca reduz abaixo de zero, sem leitura separada
  UPDATE public.organizations
    SET extra_whatsapp_campaigns = GREATEST(0, COALESCE(extra_whatsapp_campaigns, 0) - p_amount)
    WHERE id = p_org_id;
END;
$$;

REVOKE ALL ON FUNCTION public.add_extra_whatsapp_campaigns(uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_extra_whatsapp_campaigns(uuid, integer, text) TO service_role;

REVOKE ALL ON FUNCTION public.deduct_extra_whatsapp_campaigns(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deduct_extra_whatsapp_campaigns(uuid, integer) TO service_role;
