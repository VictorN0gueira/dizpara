-- Achado 16.6 (Ultimate Code Review): quando send-whatsapp/send-email falha
-- ao disparar uma campanha 'agendada' (timeout, função fora do ar),
-- auto-resume-campaigns reagendava scheduled_at pra +5min e tentava de
-- novo — SEM NENHUM teto. Se a falha for persistente (chip quebrado, bug
-- na função), a campanha fica reagendando de 5 em 5 minutos PARA SEMPRE,
-- sem nunca virar erro nem avisar o usuário. Coluna nova conta as
-- tentativas de dispatch pra permitir desistir depois de um número máximo.

ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS dispatch_retry_count integer NOT NULL DEFAULT 0;
