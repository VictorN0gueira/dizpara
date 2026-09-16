-- Migration 496 — tabelas base do painel de Inteligência de Receita do
-- Superadmin (/admin/financeiro). Ver
-- docs/superpowers/specs/2026-09-16-superadmin-financeiro-design.md.
--
-- billing_daily_snapshot: retrato diário de CADA org que tem linha em
-- `subscriptions` (paga ou não — admin_trial_*/admin_grant_* entram com
-- mrr_cents=0). É a base de MRR histórico, entrada/saída e troca de plano,
-- todos DERIVADOS da diferença entre dois dias consecutivos — nunca
-- capturados em tempo real, porque hoje nenhum evento de troca/renovação
-- deixa rastro (achado real: stripe-webhook sobrescreve `subscriptions` sem
-- logar o antes).
--
-- org_id usa ON DELETE SET NULL, NÃO CASCADE: apagar uma org não pode apagar
-- o MRR que ela gerou em meses passados — isso mudaria retroativamente um
-- gráfico que já foi mostrado. Como consequência, org_id NÃO pode ser parte
-- da chave primária (FK ON DELETE SET NULL nunca aponta pra coluna de PK,
-- que é NOT NULL por definição) — a tabela usa id substituto +
-- UNIQUE(snapshot_date, org_id).
CREATE TABLE public.billing_daily_snapshot (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_date date NOT NULL,
  org_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  stripe_subscription_id text,
  plan text NOT NULL,
  status text NOT NULL,
  mrr_cents integer NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'brl',
  is_paying boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (snapshot_date, org_id)
);

CREATE INDEX idx_billing_snapshot_date ON public.billing_daily_snapshot (snapshot_date);
CREATE INDEX idx_billing_snapshot_org ON public.billing_daily_snapshot (org_id, snapshot_date DESC);

ALTER TABLE public.billing_daily_snapshot ENABLE ROW LEVEL SECURITY;
CREATE POLICY "platform_admins_read_billing_snapshot" ON public.billing_daily_snapshot
  FOR SELECT USING (is_platform_admin());
REVOKE ALL ON public.billing_daily_snapshot FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.billing_daily_snapshot TO authenticated; -- gated pela RLS acima
GRANT INSERT, UPDATE ON public.billing_daily_snapshot TO service_role;

-- billing_invoices: dinheiro que efetivamente entrou, com a taxa REAL da
-- Stripe (lida do balance_transaction de cada cobrança, não estimada por
-- percentual). PK no id da Stripe: ingestão idempotente por construção,
-- reprocessar um período é seguro (upsert).
--
-- org_id com ON DELETE SET NULL (fatura paga é fato contábil, não some
-- porque a org foi excluída depois) — igual ao raciocínio do snapshot acima,
-- mas aqui org_id nunca foi PK, então não precisa de mudança de esquema.
--
-- mrr_cents_normalized: calculado NA INGESTÃO a partir de period_start/end
-- reais (normalizeInvoiceToMonthlyCents) — é o que permite reconstruir
-- billing_daily_snapshot pra trás sem conhecer o Price ID original de cada
-- fatura antiga.
CREATE TABLE public.billing_invoices (
  stripe_invoice_id text PRIMARY KEY,
  org_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  stripe_customer_id text,
  stripe_subscription_id text,
  amount_paid_cents integer NOT NULL,
  fee_cents integer,
  currency text NOT NULL,
  billing_reason text,
  plan text,
  mrr_cents_normalized integer NOT NULL DEFAULT 0,
  period_start timestamptz,
  period_end timestamptz,
  paid_at timestamptz NOT NULL,
  ingested_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_billing_invoices_org ON public.billing_invoices (org_id, paid_at DESC);
CREATE INDEX idx_billing_invoices_paid_at ON public.billing_invoices (paid_at);

ALTER TABLE public.billing_invoices ENABLE ROW LEVEL SECURITY;
CREATE POLICY "platform_admins_read_billing_invoices" ON public.billing_invoices
  FOR SELECT USING (is_platform_admin());
REVOKE ALL ON public.billing_invoices FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.billing_invoices TO authenticated;
GRANT INSERT, UPDATE ON public.billing_invoices TO service_role;

-- fx_rates_daily: cotação USD→BRL por dia, fonte PTAX/Banco Central
-- (olinda.bcb.gov.br — oficial, aberta, sem chave). PTAX não publica fim de
-- semana/feriado: nesse caso o cron REPETE a última cotação disponível e
-- marca source='fallback_anterior', em vez de fingir precisão que não tem.
CREATE TABLE public.fx_rates_daily (
  rate_date date PRIMARY KEY,
  usd_brl numeric(12,6) NOT NULL,
  source text NOT NULL CHECK (source IN ('ptax', 'fallback_anterior')),
  fetched_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.fx_rates_daily ENABLE ROW LEVEL SECURITY;
CREATE POLICY "platform_admins_read_fx_rates" ON public.fx_rates_daily
  FOR SELECT USING (is_platform_admin());
REVOKE ALL ON public.fx_rates_daily FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.fx_rates_daily TO authenticated;
GRANT INSERT ON public.fx_rates_daily TO service_role;
