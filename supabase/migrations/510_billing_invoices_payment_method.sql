-- Migration 510 — acrescenta metodo de pagamento (tipo + bandeira) em
-- billing_invoices, respondendo a um pedido real do usuario na tela
-- /admin/financeiro. Ver docs/superpowers/specs/2026-09-17-financeiro-metodo-pagamento-design.md.
--
-- Nullable de proposito: faturas ja ingeridas antes desta migration nao tem
-- esse dado ate o botao "Rodar carga historica" (billing-backfill) rodar de
-- novo -- upsert por PK (stripe_invoice_id) preenche essas 2 colunas sem
-- duplicar nada.
--
-- Texto livre (sem CHECK), mesmo raciocinio de transactional_send_log.send_type
-- (migration 506): a Stripe pode adicionar um payment_method_details.type
-- novo (ex: um metodo de pagamento novo lancado no Brasil) sem que isso
-- exija uma migration aqui. payment_method_brand so e preenchido quando
-- type='card' (visa/mastercard/elo/...), fica NULL pros demais tipos.
ALTER TABLE public.billing_invoices
  ADD COLUMN payment_method_type text,
  ADD COLUMN payment_method_brand text;
