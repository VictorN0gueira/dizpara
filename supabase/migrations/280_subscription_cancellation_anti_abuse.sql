-- ═══════════════════════════════════════════════════════════════════════════════
-- Anti-abuso no cancelamento de assinatura
--
-- Histórico de reembolsos proporcionais REALMENTE EMITIDOS (não um contador —
-- permite auditoria completa e checagem cruzada por cartão, não só por org).
-- Alimenta a regra de reincidência vitalícia em cancel-subscription/index.ts:
-- 1ª vez sempre livre, da 2ª em diante (por org OU por cartão) o cancelamento
-- passa a ser agendado pro fim do ciclo, sem reembolso.
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.subscription_refunds (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  stripe_customer_id  text NOT NULL,
  card_fingerprint    text,
  -- Sinais cruzados adicionais (adendo pós-revisão de segurança) — capturados
  -- no momento do cancelamento, sem exigir nenhuma coleta nova na assinatura.
  billing_email       text,  -- e-mail do Stripe Customer (cobrança)
  account_email       text,  -- e-mail de login de quem executou o cancelamento
  ip_address          text,  -- IP do request de cancelamento (x-forwarded-for)
  refund_amount_cents int NOT NULL CHECK (refund_amount_cents > 0),
  stripe_refund_id    text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS subscription_refunds_org_id_idx
  ON public.subscription_refunds (org_id);
CREATE INDEX IF NOT EXISTS subscription_refunds_card_fingerprint_idx
  ON public.subscription_refunds (card_fingerprint) WHERE card_fingerprint IS NOT NULL;
CREATE INDEX IF NOT EXISTS subscription_refunds_billing_email_idx
  ON public.subscription_refunds (billing_email) WHERE billing_email IS NOT NULL;
CREATE INDEX IF NOT EXISTS subscription_refunds_account_email_idx
  ON public.subscription_refunds (account_email) WHERE account_email IS NOT NULL;
CREATE INDEX IF NOT EXISTS subscription_refunds_ip_address_idx
  ON public.subscription_refunds (ip_address) WHERE ip_address IS NOT NULL;

ALTER TABLE public.subscription_refunds ENABLE ROW LEVEL SECURITY;
-- Sem policies — só service_role (que ignora RLS) lê/escreve. O painel admin
-- lê via Edge Function (get_org_refund_history), nunca direto pelo cliente.
-- Nenhuma policy = nenhum acesso via anon/authenticated.

-- Quantos "passes extras" o superadmin já concedeu (gesto de suporte). A regra
-- final em cancel-subscription é: reincidente = já tem >= 1 + este valor
-- reembolsos registrados (por org ou por cartão).
ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS refund_exceptions_granted int NOT NULL DEFAULT 0;

-- Guarda o resultado do último cancelamento processado, pra o webhook
-- customer.subscription.deleted (que dispara o e-mail de cancelamento, às
-- vezes dias depois no caso de cancelamento agendado) saber o que aconteceu
-- sem precisar duplicar a lógica de decisão.
ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS last_cancel_refund_amount_cents int,
  ADD COLUMN IF NOT EXISTS last_cancel_refund_reason text;

-- ── Reserva atômica do "passe" de reembolso (fecha race entre orgs diferentes
-- que compartilham o mesmo cartão cancelando quase ao mesmo tempo) ──────────
-- A contagem de reincidência em cancel-subscription/index.ts é feita 2x:
-- 1) leitura cedo (best-effort, só decide se agenda pro fim do ciclo ou segue
--    o fluxo normal); 2) esta função, chamada bem antes de emitir o reembolso
-- de fato — é ELA quem garante atomicidade via pg_advisory_xact_lock travado
-- no fingerprint do cartão (ou no org_id, se não houver cartão), serializando
-- QUALQUER outra chamada concorrente pra esse mesmo cartão/org, mesmo vindo
-- de orgs diferentes. Insere uma linha placeholder (1 centavo, stripe_refund_id
-- 'pending') pra reservar a vaga antes de chamar a Stripe; o caller confirma
-- com um UPDATE (reembolso emitido) ou libera com um DELETE (reembolso falhou
-- na Stripe — não deve contar).
-- p_card_fingerprint/p_billing_email/p_account_email/p_ip_address entram na
-- CONTAGEM de reincidência (qualquer um batendo com um reembolso anterior já
-- conta), mas só o cartão (ou org_id, na ausência de cartão) trava o
-- pg_advisory_xact_lock — travar em 4+ chaves arriscaria deadlock por ordem
-- inconsistente entre chamadas concorrentes. E-mail/IP cobrem o padrão mais
-- comum de evasão (org nova dias depois, não simultânea), que não precisa de
-- atomicidade pra ser pego — a linha anterior já está commitada quando a
-- nova tentativa lê a contagem.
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
  WHERE org_id = p_org_id
     OR (p_card_fingerprint IS NOT NULL AND card_fingerprint = p_card_fingerprint)
     OR (p_billing_email IS NOT NULL AND billing_email = p_billing_email)
     OR (p_account_email IS NOT NULL AND account_email = p_account_email)
     OR (p_ip_address IS NOT NULL AND ip_address = p_ip_address);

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
