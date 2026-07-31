-- Ultimate Code Review — Fase 5.3/5.4 (ALTO): fraude de reembolso repetível
-- + claim_refund_slot com placeholder eterno e falso positivo por IP.
--
-- 5.3: subscription_refunds.org_id é ON DELETE CASCADE. O sole owner de uma
-- org que já recebeu 1 reembolso pode excluir a própria conta (delete-account)
-- e apagar, junto, o próprio histórico anti-fraude — o cascade some com a
-- linha inteira, incluindo card_fingerprint/billing_email/account_email/
-- ip_address. Assinando de novo com o MESMO cartão, claim_refund_slot conta
-- 0 reembolsos prévios (a linha não existe mais) e libera outro reembolso
-- "de primeira viagem" pro mesmo cartão. Fix: ON DELETE SET NULL em vez de
-- CASCADE — a linha sobrevive (torna-se necessário permitir org_id NULL), e
-- o WHERE de claim_refund_slot já casa por card_fingerprint/billing_email/
-- account_email independente de org_id, então a proteção continua valendo
-- mesmo com a org de origem apagada.
--
-- 5.4a: a linha placeholder (stripe_refund_id='pending', inserida ANTES de
-- chamar a Stripe) conta no total de claim_refund_slot pra sempre — se a
-- Edge Function crashar/for morta pelo isolate entre o INSERT e o UPDATE que
-- grava o refund_id real, a vaga fica reservada eternamente sem nenhum
-- reembolso de fato ter acontecido, e a org perde o direito pra sempre. Fix:
-- ignora placeholders 'pending' com mais de 10 minutos (tempo generoso pra
-- qualquer chamada real à API da Stripe) na contagem — um placeholder
-- abandonado libera a vaga automaticamente; um em voo (dentro da janela)
-- continua contando, preservando a proteção contra corrida real.
--
-- 5.4b: `ip_address = p_ip_address` era uma condição OR independente — duas
-- orgs legítimas, cartões e e-mails completamente diferentes, atrás do
-- mesmo NAT/CGNAT (comum em rede móvel/corporativa no Brasil) negavam
-- reembolso uma à outra. Fix: remove o IP como critério de correspondência
-- (deixa de ser um sinal confiável de identidade sozinho); a coluna
-- continua sendo GRAVADA na linha para investigação manual futura, só não
-- participa mais da contagem automática.

ALTER TABLE public.subscription_refunds
  ALTER COLUMN org_id DROP NOT NULL;

ALTER TABLE public.subscription_refunds
  DROP CONSTRAINT IF EXISTS subscription_refunds_org_id_fkey;

ALTER TABLE public.subscription_refunds
  ADD CONSTRAINT subscription_refunds_org_id_fkey
    FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION public.claim_refund_slot(
  p_org_id uuid,
  p_card_fingerprint text,
  p_stripe_customer_id text,
  p_billing_email text,
  p_account_email text,
  p_ip_address text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lock_key   bigint;
  v_allowed    int;
  v_count      int;
  v_claim_id   uuid;
BEGIN
  v_lock_key := hashtextextended(coalesce(p_card_fingerprint, p_org_id::text), 0);
  PERFORM pg_advisory_xact_lock(v_lock_key);

  SELECT 1 + refund_exceptions_granted INTO v_allowed
  FROM public.organizations WHERE id = p_org_id;

  SELECT count(*) INTO v_count FROM public.subscription_refunds
  WHERE (
      org_id = p_org_id
      OR (p_card_fingerprint IS NOT NULL AND card_fingerprint = p_card_fingerprint)
      OR (p_billing_email IS NOT NULL AND billing_email = p_billing_email)
      OR (p_account_email IS NOT NULL AND account_email = p_account_email)
    )
    -- placeholder abandonado (crash entre claim e confirmação) não bloqueia
    -- a vaga pra sempre — só um claim em voo (< 10 min) ainda conta.
    AND NOT (stripe_refund_id = 'pending' AND created_at < NOW() - INTERVAL '10 minutes');

  IF v_count >= COALESCE(v_allowed, 1) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.subscription_refunds
    (org_id, stripe_customer_id, card_fingerprint, billing_email, account_email, ip_address, refund_amount_cents, stripe_refund_id)
  VALUES (p_org_id, p_stripe_customer_id, p_card_fingerprint, p_billing_email, p_account_email, p_ip_address, 1, 'pending')
  RETURNING id INTO v_claim_id;

  RETURN v_claim_id;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_refund_slot(uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_refund_slot(uuid, text, text, text, text, text) TO service_role;
