-- Migration 538 — coluna `variant` em whatsapp_messages, pra distinguir
-- mensagem de TEMPLATE de mensagem de SERVIÇO (resposta livre) no outbound
-- via Meta. Necessário pra contar consumo aproximado da cota grátis mensal
-- de mensagens de serviço (1.000/mês por WABA, a partir de 1º/out/2026) --
-- ver docs/superpowers/plans/2026-09-30-whatsapp-meta-pricing-oct2026.md.
--
-- Nullable e sem default: só é preenchida por recordOutbound() pra envios
-- outbound via canal meta_official; linhas antigas e linhas do canal
-- Evolution (que não tem esse conceito) ficam NULL, e a agregação da
-- Task A3 já filtra por isso.
ALTER TABLE public.whatsapp_messages
  ADD COLUMN IF NOT EXISTS variant text CHECK (variant IN ('template', 'free'));

COMMENT ON COLUMN public.whatsapp_messages.variant IS
  'Só preenchida pra outbound via canal meta_official (recordOutbound): "free" = mensagem de serviço/resposta livre (conta pra cota grátis mensal da Meta), "template" = mensagem de template (regra de cobrança separada). NULL pra Evolution ou mensagens antigas.';
