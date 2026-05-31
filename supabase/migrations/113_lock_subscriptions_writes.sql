-- SECURITY (crítico): a policy subscription_isolation era FOR ALL (permissiva),
-- permitindo que um usuário autenticado desse UPDATE/INSERT/DELETE na própria linha
-- de subscriptions (org_id = my_org_id()). Isso deixava qualquer cliente setar
-- status='active' / plan='business' direto pela API REST do Supabase com o próprio
-- JWT — FURANDO O PAYWALL sem pagar (needsPlan passa a false).
--
-- Todas as escritas LEGÍTIMAS em subscriptions vêm de edge functions com service_role
-- (stripe-webhook, cancel-subscription, create-checkout-session), que bypassam RLS.
-- O frontend NUNCA escreve em subscriptions — só lê (OrgContext).
--
-- Fix: restringe a policy do usuário para SELECT. Espelha o lock já existente em
-- organizations (migration 035), que não tem policy de write.

drop policy if exists subscription_isolation on public.subscriptions;

create policy subscription_isolation on public.subscriptions
  for select
  using (org_id = my_org_id());
