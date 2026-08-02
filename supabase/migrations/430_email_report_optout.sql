-- Fase 21.2 da auditoria completa: weekly-report/send-radar-digest mandam
-- resumo semanal pro owner da org sem nenhuma forma de opt-out (LGPD exige
-- que qualquer e-mail automático não-transacional tenha descadastro).
-- Duas colunas simples em profiles (cada owner só recebe esses e-mails,
-- então o flag no profile já é suficiente — sem precisar de tabela nova).

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS weekly_report_opt_out boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS radar_digest_opt_out boolean NOT NULL DEFAULT false;
