-- Migration 341: Fase 3 da auditoria de veracidade/LGPD (2026-07-30) —
-- consentimento do LEAD (titular terceiro) auditável.
--
-- Achado: `submit-capture-form/index.ts` aceitava `consent_given`/`consent_at`
-- direto do body enviado pelo VISITANTE — um POST forjado com
-- `{consent_given:true, consent_at:"<qualquer data>"}` era aceito sem
-- nenhuma verificação. Não se gravava IP, user-agent nem a versão do aviso
-- que o visitante realmente viu. O ônus da prova do consentimento é do
-- controlador (Art. 8º §1º da LGPD) — sem esses campos, o registro de
-- consentimento é inauditável e forjável.
--
-- Esta migration só adiciona as colunas de proveniência — a lógica de
-- não confiar mais em `consent_at` do cliente e capturar IP/user-agent está
-- em `submit-capture-form/index.ts` (Fase 3.1).

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS consent_ip             text,
  ADD COLUMN IF NOT EXISTS consent_user_agent     text,
  ADD COLUMN IF NOT EXISTS consent_notice_version text;
