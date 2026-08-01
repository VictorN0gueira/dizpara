-- ─────────────────────────────────────────────────────────────────────────────
-- 389: leads.phone_digits (achado 9.4 — descoberto CRÍTICO em produção)
--
-- PROBLEMA (pior do que o achado original do plano descrevia): findLead()
-- em whatsapp-webhook/index.ts casava o lead por
--   .ilike('phone', '%' || últimos_8_dígitos_do_remetente)
-- comparando um SUFIXO DE DÍGITOS PUROS contra a coluna `leads.phone`, que em
-- produção é gravada com pontuação humana: "+55 81 98767-8250" (confirmado:
-- 110 de 111 leads). O hífen do número de celular (formato DDDDD-DDDD) cai
-- bem dentro da janela dos últimos 8 caracteres, então o ILIKE por sufixo
-- NUNCA bate pra esse formato — confirmado ao vivo:
--   SELECT '+55 81 98767-8250' ILIKE '%87678250'  -- retorna FALSE
-- Na prática, TODA resposta real de cliente cujo lead foi cadastrado pelo
-- formulário/import/UI normal (ou seja, quase todos) era descartada em
-- silêncio (`if (!leadData) continue`) — sem automação, sem IA, sem
-- histórico de conversa. Só o único lead cujo `phone` por acaso está gravado
-- sem pontuação (teste manual) já teve mensagens inbound corretamente
-- vinculadas.
--
-- FIX: coluna gerada `phone_digits` (sempre dígitos puros, extraída de
-- `phone` via regexp_replace) + índice — findLead passa a comparar dígitos
-- contra dígitos, e junto (mesmo commit lógico) troca o fuzzy-suffix de 8
-- dígitos por candidatos EXATOS (com/sem DDI, com/sem o 9º dígito do
-- celular) — fecha também a segunda metade do achado 9.4 (números de DDDs
-- diferentes que compartilhavam os mesmos 8 dígitos finais colidiam no lead
-- errado).
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS phone_digits text GENERATED ALWAYS AS (regexp_replace(phone, '\D', '', 'g')) STORED;

CREATE INDEX IF NOT EXISTS leads_org_phone_digits_idx
  ON public.leads (org_id, phone_digits);
