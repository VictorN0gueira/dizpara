-- Migration 522: Bloco E (Qualidade + Custo) da API oficial do WhatsApp. Ver
-- docs/superpowers/plans/2026-09-20-whatsapp-oficial-bloco-e-qualidade-custo.md.
--
-- 1. Kill-switch administrativo por org (mesmo padrão de
--    interactive_messages_enabled, migration 307): boolean simples, não
--    suspende a org inteira, só bloqueia o canal oficial. Necessário porque
--    o app da Meta é Tech Provider único compartilhado por TODOS os
--    clientes do DizPara -- abuso de 1 cliente pode arriscar o app inteiro.
--
-- 2. Novo pause_reason 'quality_degraded' para campanhas pausadas
--    automaticamente quando a instância cai pra qualidade RED. Nome da
--    constraint (campaigns_pause_reason_check) confirmado em
--    371_campaigns_pause_reason_org_suspended.sql, MAS a lista de valores
--    daquele arquivo (só até 'org_suspended') está DESATUALIZADA -- migration
--    487_fix_fase2_pending_findings.sql adicionou 'wa_disconnected' por
--    cima, depois de 371, sem migration própria dedicada. Confirmado ao
--    vivo contra o `pg_get_constraintdef` da constraint em produção (dry-run
--    desta migration, 2026-09-20): a lista viva tem 7 valores, não 6. Ler só
--    371 e colar a lista de lá teria repetido a mesma classe de bug que o
--    CLAUDE.md já documenta pra `plan_resource_limit()`/
--    `get_ready_sequence_steps()` (lógica perdida em CREATE OR REPLACE) --
--    aqui via DROP+ADD CONSTRAINT em vez de CREATE OR REPLACE FUNCTION,
--    mesma causa raiz: reescrever a partir de UMA migration antiga em vez do
--    estado vivo. Lista completa e correta abaixo: 'user', 'daily_limit',
--    'rate_limit', 'error', 'no_engagement', 'org_suspended',
--    'wa_disconnected', mais 'quality_degraded' novo.
--
-- 3. Coluna wamid + índice único em whatsapp_official_usage_log: a Meta
--    migrou de cobrança por CONVERSA (modelo CBP) pra cobrança por MENSAGEM
--    ENTREGUE (modelo PMP) em julho/2025 -- confirmado via pesquisa nesta
--    sessão (pricing_model do webhook de status hoje vem como "PMP", não
--    mais "CBP"). O índice único original em (conversation_id, category) da
--    migration 516 foi desenhado sob o modelo antigo; sob PMP a granularidade
--    de cobrança é por mensagem, então o dedup correto é por wamid (mesma
--    chave que já usamos pra dedup de webhook em geral). conversation_id
--    continua existindo e sendo populado quando o payload trouxer, só deixa
--    de ser a chave de dedup.
--
-- 4. Seed inicial de whatsapp_conversation_prices pro Brasil -- ver nota no
--    plano docs/superpowers/plans/2026-09-20-whatsapp-oficial-bloco-e-qualidade-custo.md:
--    valores de fontes de mercado, NÃO o rate card oficial (que é uma
--    calculadora JS sem números em texto estático), marcados com source
--    explícito de "pendente confirmação oficial" -- aceitável por ora
--    porque o projeto ainda está pré-lançamento pro canal oficial (zero
--    cliente pagando de verdade), mas não deve ficar disfarçado de preciso.

-- 1. Kill-switch por org.
ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS official_whatsapp_blocked boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS official_whatsapp_blocked_reason text,
  ADD COLUMN IF NOT EXISTS official_whatsapp_blocked_at timestamptz;

-- 2. Novo pause_reason. Lista completa = 371 (org_suspended) + 487
--    (wa_disconnected, adicionado depois de 371) + quality_degraded (novo
--    aqui) -- ver nota no cabeçalho sobre por que 371 sozinho não bastava.
ALTER TABLE public.campaigns DROP CONSTRAINT IF EXISTS campaigns_pause_reason_check;
ALTER TABLE public.campaigns ADD CONSTRAINT campaigns_pause_reason_check
  CHECK (pause_reason IS NULL OR pause_reason IN (
    'user', 'daily_limit', 'rate_limit', 'error', 'no_engagement',
    'org_suspended', 'wa_disconnected', 'quality_degraded'
  ));

-- 3. wamid pra dedup correto sob o modelo PMP.
ALTER TABLE public.whatsapp_official_usage_log
  ADD COLUMN IF NOT EXISTS wamid text;

CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_official_usage_log_wamid
  ON public.whatsapp_official_usage_log (wamid)
  WHERE wamid IS NOT NULL;

-- 4. Seed de preços de referência (Brasil). Ver nota de fonte no cabeçalho.
INSERT INTO public.whatsapp_conversation_prices (country, category, price_usd, effective_from, source)
VALUES
  ('BR', 'MARKETING', 0.0625, CURRENT_DATE, 'estimativa_mercado_2026_09_20_pendente_confirmacao_oficial'),
  ('BR', 'UTILITY', 0.008, CURRENT_DATE, 'estimativa_mercado_2026_09_20_pendente_confirmacao_oficial'),
  ('BR', 'AUTHENTICATION', 0.032, CURRENT_DATE, 'estimativa_mercado_2026_09_20_pendente_confirmacao_oficial'),
  ('BR', 'SERVICE', 0, CURRENT_DATE, 'estimativa_mercado_2026_09_20_pendente_confirmacao_oficial')
ON CONFLICT (country, category, effective_from) DO NOTHING;

COMMENT ON COLUMN public.organizations.official_whatsapp_blocked IS
  'Kill-switch administrativo do canal WhatsApp oficial (Meta). Não suspende a org inteira -- só bloqueia envio via provider=meta_official. Setado via admin-actions (ação setOfficialWhatsAppBlocked).';
