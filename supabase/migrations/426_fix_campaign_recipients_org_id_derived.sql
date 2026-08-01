-- Achado 27.17 (Ultimate Code Review, BAIXO): o trigger da migration 336 só
-- derivava `org_id` de campaigns quando NEW.org_id vinha NULL — um INSERT
-- que informasse um org_id explícito (divergente do campaigns.org_id real)
-- passava direto (COALESCE implícito via "IF NULL", não validação). Essa
-- coluna existe SÓ pra alimentar o filtro de isolamento do Realtime
-- (migration 336) — não é um valor que algum caller legítimo deveria estar
-- decidindo, é sempre derivado de campaign_id. Fix: sempre sobrescreve a
-- partir de campaigns, nunca confia em um valor explícito do INSERT.

CREATE OR REPLACE FUNCTION public.set_campaign_recipient_org_id()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  SELECT org_id INTO NEW.org_id FROM public.campaigns WHERE id = NEW.campaign_id;
  RETURN NEW;
END;
$$;
