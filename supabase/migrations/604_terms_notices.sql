-- 604 — terms_notices: prova do aviso de mudança dos Termos/Política (seção 10 da Política: e-mail 30 dias antes da vigência).
-- Aplicar com: psql -v ON_ERROR_STOP=1 (o runbook usa `cat | psql`, que SEGUE depois de um erro). NÃO colocar BEGIN/COMMIT aqui.
--
-- Uma linha por (usuário, versão) com 3 estados:
--   'sending' = reserva feita ANTES de enviar (duas chamadas simultâneas nunca mandam 2 e-mails à mesma pessoa)
--   'sent'    = e-mail aceito pelo SMTP (message_id guardado)
--   'failed'  = envio falhou ou reserva abandonada; libera nova tentativa
-- O índice único parcial vale para ('sending','sent'): falhas se repetem à vontade (histórico).
-- Só service_role escreve/lê (Edge Function interna). RLS ligada, SEM política. ON DELETE CASCADE: a exclusão de conta continua
-- funcionando (nenhum trigger BEFORE DELETE aqui — lição da migration 594).

SET lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS public.terms_notices (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  version      text NOT NULL CHECK (version ~ '^\d{4}-\d{2}[a-z]?-accept$'),
  effective_at timestamptz NOT NULL,
  sent_at      timestamptz NOT NULL DEFAULT now(),
  status       text NOT NULL CHECK (status IN ('sending', 'sent', 'failed')),
  message_id   text,
  error        text
);

ALTER TABLE public.terms_notices ENABLE ROW LEVEL SECURITY;
-- O default privileges do schema public dá ALL a anon/authenticated em tabela nova: nomear as TRÊS roles (CLAUDE.md).
REVOKE ALL ON public.terms_notices FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.terms_notices TO service_role;

CREATE UNIQUE INDEX IF NOT EXISTS terms_notices_one_active_per_user_version
  ON public.terms_notices (user_id, version) WHERE status IN ('sending', 'sent');
CREATE INDEX IF NOT EXISTS terms_notices_version_status_idx ON public.terms_notices (version, status);

COMMENT ON TABLE public.terms_notices IS
  'Prova do aviso por e-mail de mudança dos Termos/Política (1 linha ativa por usuário e versão). Só service_role. Some com a conta (CASCADE).';

DO $$
BEGIN
  IF has_table_privilege('anon', 'public.terms_notices', 'SELECT') OR has_table_privilege('anon', 'public.terms_notices', 'INSERT')
     OR has_table_privilege('authenticated', 'public.terms_notices', 'SELECT') OR has_table_privilege('authenticated', 'public.terms_notices', 'INSERT')
     OR has_table_privilege('authenticated', 'public.terms_notices', 'UPDATE') OR has_table_privilege('authenticated', 'public.terms_notices', 'DELETE') THEN
    RAISE EXCEPTION '604: terms_notices com privilegio indevido para anon/authenticated';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.terms_notices', 'INSERT') THEN
    RAISE EXCEPTION '604: service_role sem INSERT em terms_notices';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.terms_notices'::regclass) THEN
    RAISE EXCEPTION '604: RLS desligada em terms_notices';
  END IF;
END $$;

RESET lock_timeout;
NOTIFY pgrst, 'reload schema';
