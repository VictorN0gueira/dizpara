-- ─────────────────────────────────────────────────────────────────────────────
-- 382: whatsapp_campaign_limit ganha auto-sync + trigger para de clobbar
--      ajuste manual de admin em renovação do mesmo plano
--
-- PROBLEMA (Ultimate Code Review, achado 7.10 — ALTO):
--   Parte 1: leads_storage_cap tem trg_sync_leads_storage_cap (migration 293)
--   disparando em qualquer escrita de organizations.plan, cobrindo os 12+
--   pontos de escrita de plano de uma vez (stripe-webhook, admin-actions,
--   change-plan, grantTrial...). whatsapp_campaign_limit NUNCA ganhou o
--   trigger equivalente — só um backfill único (migration 279:174-176).
--   Resultado: qualquer caminho que grava plan sem lembrar de também setar
--   whatsapp_campaign_limit (ex.: admin-actions grantTrial) deixa a org com
--   o limite de campanhas WhatsApp zerado (ou do plano anterior) — trial
--   'pro' fica preso em whatsapp_campaign_limit=0 e nenhuma campanha WhatsApp
--   dispara.
--
--   Parte 2: o trigger de leads_storage_cap dispara em "UPDATE OF plan" pelo
--   SET clause conter a coluna, não pelo VALOR mudar — uma renovação Stripe
--   que reconfirma o MESMO plano (ex.: customer.subscription.updated com
--   plan inalterado) já é o suficiente pra rodar o trigger e sobrescrever um
--   leads_storage_cap ajustado manualmente pelo admin de volta pro default
--   do plano.
--
-- FIX: um único trigger cobre os dois campos, e só age quando o plano REALMENTE
--   muda de valor (INSERT sempre aplica o default; UPDATE só quando
--   OLD.plan IS DISTINCT FROM NEW.plan) — preserva overrides manuais do
--   admin durante renovações do mesmo plano, e ainda reseta os defaults do
--   plano novo numa mudança de tier de verdade.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public._sync_leads_storage_cap()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.plan IS DISTINCT FROM NEW.plan THEN
    NEW.leads_storage_cap := public.leads_storage_cap_for_plan(NEW.plan);
    NEW.whatsapp_campaign_limit := public.whatsapp_campaign_limit_for_plan(NEW.plan);
  END IF;
  RETURN NEW;
END;
$$;

-- O trigger já cobre plan em INSERT/UPDATE (migration 293) — sem mudança na
-- definição do trigger em si, só no corpo da função acima.
