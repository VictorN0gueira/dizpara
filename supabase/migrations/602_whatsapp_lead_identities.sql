-- 602_whatsapp_lead_identities.sql
--
-- BSUID (IDs de usuário no escopo da empresa, Meta) -- parte ADITIVA do schema.
-- Spec: docs/superpowers/specs/2026-10-05-bsuid-adaptacao-design.md (§5.1)
-- Plano: docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md (Task 5; correções da Task 30)
--
-- Por que existe: desde abril/2026 a Meta manda um BSUID (`user_id`) em todo
-- webhook e, quando o usuário adota um username e não há interação por
-- telefone nos últimos 30 dias, OMITE o telefone (`from`/`wa_id`). Hoje o
-- DizPara trata telefone = identidade do lead. Esta migration cria onde
-- guardar o par BSUID <-> lead SEM tocar em `leads` (decisão D2 do dono) e
-- deixa `whatsapp_messages` capaz de guardar uma mensagem sem telefone.
--
-- REGRA DE OURO (spec §2b): nada do que funciona hoje por telefone muda. Tudo
-- aqui é aditivo: tabela nova, colunas novas e anuláveis, um CHECK que as
-- linhas existentes já satisfazem (todas têm telefone), um índice parcial.
-- Nenhum código atual lê ou escreve as colunas/tabela novas até as tasks
-- seguintes (e, lá, atrás do interruptor BSUID_SUPPORT).
--
-- 1. Tabela lead_whatsapp_identities: UM BSUID por linha, ligado a UM lead.
--    Um lead pode ter vários (várias WABAs/portfólios, e o BSUID anterior
--    depois de uma troca de número -- `superseded_at`). Só o service_role
--    (Edge Functions) escreve; a UI lê o @username no detalhe do lead.
-- 2. whatsapp_messages: `phone` passa a aceitar NULL e ganha
--    contact_bsuid/contact_parent_bsuid (servem inbound e outbound). O CHECK
--    garante que toda mensagem tenha ALGUM identificador do contato.
--
-- COMO APLICAR (revisão independente da Task 30): `psql -v ON_ERROR_STOP=1`.
-- docs/runbooks/deploy-backend-vps.md faz `cat arquivo | psql` e, sem
-- ON_ERROR_STOP, o psql SEGUE depois de um RAISE EXCEPTION -- a tabela já
-- commitada ficaria no ar sem a verificação final ter parado nada. NÃO colocar
-- BEGIN/COMMIT dentro do arquivo (no dry-run `BEGIN; \i arquivo; ROLLBACK;` o
-- COMMIT do arquivo commitaria de verdade). Aplicar fora do horário dos crons
-- (anonymize_inactive_leads 07:00 UTC, cleanup_old_data): o ALTER de
-- whatsapp_messages pede ACCESS EXCLUSIVE e espera transação longa.
--
-- Notas de segurança (armadilhas já vividas neste projeto, ver CLAUDE.md):
--  - ALTER DEFAULT PRIVILEGES do schema public concede ALL a anon/authenticated
--    em tabela NOVA: o REVOKE nomeia as 3 roles (PUBLIC, anon, authenticated) e
--    vem LOGO DEPOIS do CREATE TABLE, junto com o ENABLE RLS (a tabela nunca
--    fica aberta entre statements). O bloco final de verificação dá RAISE
--    EXCEPTION se algum privilégio sobreviver.
--  - bsuid/parent_bsuid NÃO são legíveis por `authenticated`: GRANT SELECT por
--    COLUNA, sem essas duas -- "o BSUID nunca vai para o navegador" é imposto
--    pelo banco, não só pela convenção do hook. (REVOKE por coluna sobre um
--    GRANT de tabela inteira seria no-op; aqui não existe grant de tabela
--    inteira: o REVOKE ALL acima remove os grants de tabela E de coluna antes.)
--  - ON DELETE CASCADE em lead_id NÃO cobre a LGPD: erase_lead_data
--    anonimiza o lead, nunca o apaga -- a migration 603 faz o DELETE explícito.
--    E o trigger abaixo impede o caminho inverso (identidade nascendo para um
--    lead já anonimizado, o que nunca mais seria limpo).
--  - A tabela não tem policy de escrita para `authenticated`, então não
--    entra no portão de pagamento (migration 592): não há caminho de escrita
--    de usuário logado.
--  - 1 trigger BEFORE INSERT, só na tabela NOVA (nenhum trigger em tabela
--    quente; BEFORE INSERT não interfere no cascade de exclusão de org).

SET lock_timeout = '3s';

-- ─────────────────────────── 1. lead_whatsapp_identities ───────────────────────────

CREATE TABLE IF NOT EXISTS public.lead_whatsapp_identities (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  lead_id       uuid NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  -- WABA da instância onde o par foi visto (preferência de envio: BSUID só vale
  -- no portfólio que o gerou). Nullable porque whatsapp_instances.waba_id é
  -- nullable (migration 515): sem ele o envio aceita qualquer identidade da org.
  waba_id       text,
  bsuid         text NOT NULL,
  parent_bsuid  text,
  username      text,
  linked_via    text NOT NULL CHECK (linked_via IN ('inbound', 'status', 'contacts', 'coexistence', 'user_id_update', 'system_message')),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  -- BSUID anterior depois de o usuário trocar de número (a Meta regenera o
  -- BSUID). Mantido para casar eventos atrasados; nunca apagado por isso.
  superseded_at timestamptz,
  CONSTRAINT lead_whatsapp_identities_org_bsuid_key UNIQUE (org_id, bsuid),
  -- Só limites de tamanho (o formato é "provisório" segundo a própria Meta:
  -- uma regex estrita derrubaria o vínculo se o formato mudar).
  CONSTRAINT lead_whatsapp_identities_bsuid_len CHECK (char_length(bsuid) BETWEEN 3 AND 160),
  CONSTRAINT lead_whatsapp_identities_parent_len CHECK (parent_bsuid IS NULL OR char_length(parent_bsuid) BETWEEN 3 AND 160),
  CONSTRAINT lead_whatsapp_identities_username_len CHECK (username IS NULL OR char_length(username) <= 100)
);

-- Fecha a tabela ANTES de qualquer outra coisa: RLS ligada e privilégios revogados
-- das 3 roles (a default privilege do schema acabou de conceder ALL a anon/authenticated).
ALTER TABLE public.lead_whatsapp_identities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lead_whatsapp_identities FROM PUBLIC, anon, authenticated;

-- FK sem índice faz seq scan a cada operação no lead; também serve a busca por lead no envio.
CREATE INDEX IF NOT EXISTS idx_lead_whatsapp_identities_lead
  ON public.lead_whatsapp_identities (lead_id);
-- Busca por BSUID pai (portfólios inscritos no mesmo grupo de BSUID pai).
CREATE INDEX IF NOT EXISTS idx_lead_whatsapp_identities_org_parent
  ON public.lead_whatsapp_identities (org_id, parent_bsuid)
  WHERE parent_bsuid IS NOT NULL;
-- (org_id, bsuid) já é indexado pela UNIQUE acima.

COMMENT ON TABLE public.lead_whatsapp_identities IS
  'BSUID (Meta) ligado a um lead. Escrita só por service_role (Edge Functions). Apagada por erase_lead_data (migration 603). Dado pessoal (LGPD art. 5º I). bsuid/parent_bsuid não são legíveis por authenticated (GRANT por coluna).';
COMMENT ON COLUMN public.lead_whatsapp_identities.waba_id IS
  'WABA da instância onde o par foi visto; o BSUID só vale no portfólio que o gerou.';
COMMENT ON COLUMN public.lead_whatsapp_identities.superseded_at IS
  'Preenchido quando o usuário trocou de número e a Meta gerou um BSUID novo; o antigo fica para casar eventos atrasados.';

-- Leitura: visível a quem enxerga o PRÓPRIO lead. O EXISTS roda sob a RLS de
-- `leads` -- que HOJE deixa todo membro da org ler todos os leads da org
-- (migration 247, leads_member_read_write) --, então a visibilidade desta tabela
-- acompanha a de `leads` e não duplica a regra de papéis aqui. DE PROPÓSITO sem
-- cláusula de admin de plataforma (decisão do dono, 2026-10-07): o @username é
-- identificador pessoal e nenhuma tela de admin lê esta tabela -- o painel usa
-- Edge Functions com service_role --, então o menor privilégio é o certo.
DROP POLICY IF EXISTS "lead_whatsapp_identities_read_via_lead" ON public.lead_whatsapp_identities;
CREATE POLICY "lead_whatsapp_identities_read_via_lead" ON public.lead_whatsapp_identities
  FOR SELECT TO authenticated
  USING (
    org_id = public.my_org_id()
    AND EXISTS (SELECT 1 FROM public.leads l WHERE l.id = lead_whatsapp_identities.lead_id)
  );

-- GRANT por COLUNA para authenticated -- SEM bsuid e parent_bsuid.
GRANT SELECT (id, org_id, lead_id, waba_id, username, linked_via, first_seen_at, last_seen_at, superseded_at)
  ON public.lead_whatsapp_identities TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.lead_whatsapp_identities TO service_role;

-- Guarda de integridade (revisão da Task 30): a identidade tem de nascer na MESMA org do
-- lead e NUNCA para lead já anonimizado (o erase_lead_data não roda duas vezes, então uma
-- identidade criada depois da anonimização -- corrida entre o lookup e o vínculo --
-- sobreviveria para sempre). Roda como o invocador (service_role), sem SECURITY DEFINER.
CREATE OR REPLACE FUNCTION public.lead_whatsapp_identities_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_org    uuid;
  v_erased timestamptz;
BEGIN
  SELECT l.org_id, l.lgpd_erased_at INTO v_org, v_erased
  FROM public.leads l
  WHERE l.id = NEW.lead_id;
  IF NOT FOUND THEN
    RETURN NEW; -- sem o lead, a FK recusa com a mensagem dela
  END IF;
  IF v_org IS DISTINCT FROM NEW.org_id THEN
    RAISE EXCEPTION 'identidade WhatsApp com org diferente da do lead' USING ERRCODE = 'check_violation';
  END IF;
  IF v_erased IS NOT NULL THEN
    RAISE EXCEPTION 'lead anonimizado (LGPD): não recebe identidade WhatsApp' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.lead_whatsapp_identities_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS lead_whatsapp_identities_guard_trg ON public.lead_whatsapp_identities;
CREATE TRIGGER lead_whatsapp_identities_guard_trg
  BEFORE INSERT ON public.lead_whatsapp_identities
  FOR EACH ROW EXECUTE FUNCTION public.lead_whatsapp_identities_guard();

-- ─────────────────────────── 2. whatsapp_messages ───────────────────────────

ALTER TABLE public.whatsapp_messages
  ALTER COLUMN phone DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS contact_bsuid text,
  ADD COLUMN IF NOT EXISTS contact_parent_bsuid text;

COMMENT ON COLUMN public.whatsapp_messages.phone IS
  'Telefone do contato (E.164 sem +). NULL só em mensagem de contato identificado apenas por BSUID (contact_bsuid).';
COMMENT ON COLUMN public.whatsapp_messages.contact_bsuid IS
  'BSUID do contato (Meta) -- remetente no inbound, destinatário no outbound. Nunca guardar BSUID em `phone`. O código só grava valor com 3 a 160 caracteres (sanitizeBsuid); fora disso grava NULL.';
COMMENT ON COLUMN public.whatsapp_messages.contact_parent_bsuid IS
  'BSUID pai do contato (só para portfólios inscritos pela Meta). Sozinho NÃO identifica a mensagem: sem telefone exige-se contact_bsuid.';

DO $$
BEGIN
  -- Toda mensagem precisa de ALGUM identificador do contato. As 455+ linhas
  -- atuais têm telefone, então o CHECK valida sem varredura problemática.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.whatsapp_messages'::regclass AND conname = 'whatsapp_messages_contact_present_check') THEN
    ALTER TABLE public.whatsapp_messages
      ADD CONSTRAINT whatsapp_messages_contact_present_check
      CHECK (phone IS NOT NULL OR contact_bsuid IS NOT NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.whatsapp_messages'::regclass AND conname = 'whatsapp_messages_contact_bsuid_len') THEN
    ALTER TABLE public.whatsapp_messages
      ADD CONSTRAINT whatsapp_messages_contact_bsuid_len
      CHECK (
        (contact_bsuid IS NULL OR char_length(contact_bsuid) BETWEEN 3 AND 160)
        AND (contact_parent_bsuid IS NULL OR char_length(contact_parent_bsuid) BETWEEN 3 AND 160)
      );
  END IF;
END $$;

-- Janela de 24h quando o remetente não tem telefone (a idx_whatsapp_messages_instance_phone_inbound
-- só cobre `phone`). Parcial: só mensagens com BSUID entram no índice.
CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_instance_bsuid_inbound
  ON public.whatsapp_messages (instance_id, contact_bsuid, sent_at DESC)
  WHERE direction = 'inbound' AND contact_bsuid IS NOT NULL;

-- ─────────────────────────── verificação (RAISE EXCEPTION se falhar -- ver COMO APLICAR) ───────────────────────────

DO $$
DECLARE
  v_role text;
  v_priv text;
BEGIN
  -- anon, authenticated e PUBLIC NÃO podem escrever (nem por coluna) nem apagar/truncar.
  FOREACH v_role IN ARRAY ARRAY['public', 'anon', 'authenticated'] LOOP
    FOREACH v_priv IN ARRAY ARRAY['INSERT', 'UPDATE', 'REFERENCES'] LOOP
      IF has_any_column_privilege(v_role, 'public.lead_whatsapp_identities', v_priv) THEN
        RAISE EXCEPTION '602: % ainda tem % (tabela ou coluna) em lead_whatsapp_identities', v_role, v_priv;
      END IF;
    END LOOP;
    FOREACH v_priv IN ARRAY ARRAY['DELETE', 'TRUNCATE', 'TRIGGER'] LOOP
      IF has_table_privilege(v_role, 'public.lead_whatsapp_identities', v_priv) THEN
        RAISE EXCEPTION '602: % ainda tem % em lead_whatsapp_identities', v_role, v_priv;
      END IF;
    END LOOP;
  END LOOP;
  -- anon/PUBLIC não leem nada (nem por coluna).
  IF has_any_column_privilege('anon', 'public.lead_whatsapp_identities', 'SELECT')
     OR has_any_column_privilege('public', 'public.lead_whatsapp_identities', 'SELECT') THEN
    RAISE EXCEPTION '602: anon/PUBLIC ainda lê lead_whatsapp_identities';
  END IF;
  -- authenticated: SELECT só por coluna, e NUNCA bsuid/parent_bsuid.
  IF has_table_privilege('authenticated', 'public.lead_whatsapp_identities', 'SELECT') THEN
    RAISE EXCEPTION '602: authenticated tem SELECT de tabela inteira (leria bsuid/parent_bsuid)';
  END IF;
  IF has_column_privilege('authenticated', 'public.lead_whatsapp_identities', 'bsuid', 'SELECT')
     OR has_column_privilege('authenticated', 'public.lead_whatsapp_identities', 'parent_bsuid', 'SELECT') THEN
    RAISE EXCEPTION '602: authenticated lê bsuid/parent_bsuid';
  END IF;
  IF NOT (has_column_privilege('authenticated', 'public.lead_whatsapp_identities', 'org_id', 'SELECT')
          AND has_column_privilege('authenticated', 'public.lead_whatsapp_identities', 'lead_id', 'SELECT')
          AND has_column_privilege('authenticated', 'public.lead_whatsapp_identities', 'username', 'SELECT')
          AND has_column_privilege('authenticated', 'public.lead_whatsapp_identities', 'superseded_at', 'SELECT')
          AND has_column_privilege('authenticated', 'public.lead_whatsapp_identities', 'last_seen_at', 'SELECT')) THEN
    RAISE EXCEPTION '602: authenticated perdeu SELECT das colunas que a tela e a policy usam';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.lead_whatsapp_identities', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.lead_whatsapp_identities', 'UPDATE')
     OR NOT has_table_privilege('service_role', 'public.lead_whatsapp_identities', 'SELECT') THEN
    RAISE EXCEPTION '602: service_role sem SELECT/INSERT/UPDATE em lead_whatsapp_identities';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.lead_whatsapp_identities'::regclass) THEN
    RAISE EXCEPTION '602: RLS desligada em lead_whatsapp_identities';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.lead_whatsapp_identities'::regclass AND tgname = 'lead_whatsapp_identities_guard_trg' AND NOT tgisinternal) THEN
    RAISE EXCEPTION '602: trigger lead_whatsapp_identities_guard_trg ausente';
  END IF;
  FOREACH v_role IN ARRAY ARRAY['public', 'anon', 'authenticated'] LOOP
    IF has_function_privilege(v_role, 'public.lead_whatsapp_identities_guard()', 'EXECUTE') THEN
      RAISE EXCEPTION '602: % executa lead_whatsapp_identities_guard()', v_role;
    END IF;
  END LOOP;
  IF (SELECT is_nullable FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'whatsapp_messages' AND column_name = 'phone') <> 'YES' THEN
    RAISE EXCEPTION '602: whatsapp_messages.phone continua NOT NULL';
  END IF;
END $$;

RESET lock_timeout;

-- O PostgREST (Edge Functions e UI) precisa enxergar a tabela e as colunas novas; sem isto o
-- cache de schema pode devolver PGRST204/205 e o INSERT de mensagem com contact_bsuid falharia.
NOTIFY pgrst, 'reload schema';
