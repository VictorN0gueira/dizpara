-- 595: RESUMO DA ORG ANTES DA EXCLUSAO quando ela foi SUSPENSA MANUALMENTE por abuso (Fase C, 2026-10-05).
--
-- Problema (revisao de seguranca da Fase A3c): a rota /conta passou a oferecer "apagar minha conta" tambem
-- para a org suspensa por abuso (o servidor ja permitia por HTTP direto). `delete_operator_account` apaga a org
-- em CASCATA — leads, campanhas e a trilha de auditoria (`org_activity_log`) — e nao sobra NADA fora dela:
-- quem foi suspenso por abuso apagava a propria evidencia.
--
-- Solucao: antes do DELETE, na MESMA transacao, grava um resumo MINIMO numa tabela de plataforma sem FK para
-- a org (so admin de plataforma le). Nao bloqueia a exclusao (a LGPD vem primeiro; art. 18) e nao reune mais
-- dado que o necessario para provar o que houve.
--
--   * So quando `suspended_at IS NOT NULL AND suspended_by IS NOT NULL` (suspensao MANUAL, que e a de abuso).
--     Suspensao automatica por falta de pagamento tem `suspended_by` nulo e NAO retem nada: minimizacao de dados.
--   * Conteudo: nome/plano da org, dono (id + e-mail), quem/quando/por que suspendeu, CONTAGENS (leads,
--     campanhas, membros, conexoes, eventos do log) — nunca o conteudo dos leads.
--   * Retencao: `retain_until` = 5 anos (sugestao: prescricao civil; o prazo e decisao JURIDICA e pode ser
--     ajustado) + cron mensal que apaga o vencido, para nao reter para sempre.
--   * Falha ao gravar NAO bloqueia a exclusao: vira WARNING (a exclusao a pedido do titular vem antes).
--
-- A injecao em `delete_operator_account` le a definicao VIVA (pg_get_functiondef) e acrescenta UMA linha logo
-- depois de `IF v_is_sole_owner THEN` (a org so e apagada nesse ramo). Nunca cola uma versao antiga da funcao
-- (armadilha "logica perdida em CREATE OR REPLACE" do CLAUDE.md); se o formato nao for o esperado, a migration
-- inteira aborta.

-- 1) Tabela. Sem FK para organizations: a org deixa de existir.
CREATE TABLE IF NOT EXISTS public.org_deletion_snapshots (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid        NOT NULL,
  org_name         text,
  plan             text,
  owner_user_id    uuid,
  owner_email      text,
  suspended_at     timestamptz,
  suspended_by     uuid,
  suspended_reason text,
  counts           jsonb       NOT NULL DEFAULT '{}'::jsonb,
  deleted_at       timestamptz NOT NULL DEFAULT now(),
  retain_until     timestamptz NOT NULL DEFAULT (now() + interval '5 years')
);

COMMENT ON TABLE public.org_deletion_snapshots IS
  'Resumo minimo de uma org suspensa MANUALMENTE (abuso) que foi excluida pelo proprio dono. Escrita so por _snapshot_org_before_deletion; leitura so por admin de plataforma; purgada apos retain_until (migration 595).';

CREATE INDEX IF NOT EXISTS org_deletion_snapshots_org_idx ON public.org_deletion_snapshots (org_id);
CREATE INDEX IF NOT EXISTS org_deletion_snapshots_retain_idx ON public.org_deletion_snapshots (retain_until);

ALTER TABLE public.org_deletion_snapshots ENABLE ROW LEVEL SECURITY;

-- Os default privileges do schema public dao ALL a anon/authenticated em tabela nova: nomear as roles.
REVOKE ALL ON public.org_deletion_snapshots FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.org_deletion_snapshots TO authenticated;

DROP POLICY IF EXISTS platform_admins_read_org_deletion_snapshots ON public.org_deletion_snapshots;
CREATE POLICY platform_admins_read_org_deletion_snapshots ON public.org_deletion_snapshots
  FOR SELECT TO authenticated USING (public.is_platform_admin());

-- 2) Helper (chamado so por delete_operator_account, que e SECURITY DEFINER).
CREATE OR REPLACE FUNCTION public._snapshot_org_before_deletion(p_org_id uuid, p_deleted_by uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_org   record;
  v_email text;
BEGIN
  SELECT id, name, plan, suspended_at, suspended_by, suspended_reason
    INTO v_org
    FROM public.organizations
   WHERE id = p_org_id;

  -- So suspensao MANUAL (de abuso). Falta de pagamento suspende com suspended_by NULL e nao retem nada.
  IF NOT FOUND OR v_org.suspended_at IS NULL OR v_org.suspended_by IS NULL THEN
    RETURN;
  END IF;

  BEGIN
    -- Quem exclui a org e o owner unico (e a unica pessoa que dispara este ramo).
    SELECT email INTO v_email FROM auth.users WHERE id = p_deleted_by;

    INSERT INTO public.org_deletion_snapshots (
      org_id, org_name, plan, owner_user_id, owner_email,
      suspended_at, suspended_by, suspended_reason, counts
    ) VALUES (
      p_org_id, v_org.name, v_org.plan, p_deleted_by, v_email,
      v_org.suspended_at, v_org.suspended_by, v_org.suspended_reason,
      jsonb_build_object(
        'leads',               (SELECT count(*) FROM public.leads WHERE org_id = p_org_id),
        'campaigns',           (SELECT count(*) FROM public.campaigns WHERE org_id = p_org_id),
        'members',             (SELECT count(*) FROM public.profiles WHERE org_id = p_org_id),
        'whatsapp_instances',  (SELECT count(*) FROM public.whatsapp_instances WHERE org_id = p_org_id),
        'activity_log_events', (SELECT count(*) FROM public.org_activity_log WHERE org_id = p_org_id)
      )
    );

    -- Aparece em /admin/sistema. org_id fica NULL de proposito: a org esta prestes a deixar de existir.
    INSERT INTO public.platform_error_log (function_name, error_message, error_context, severity)
    VALUES (
      'delete_operator_account',
      format('Org suspensa manualmente por abuso foi EXCLUIDA pelo proprio dono: "%s" (%s). Resumo gravado em org_deletion_snapshots.', v_org.name, p_org_id),
      jsonb_build_object('org_id', p_org_id, 'owner_user_id', p_deleted_by, 'suspended_by', v_org.suspended_by, 'suspended_reason', v_org.suspended_reason),
      'warning'
    );
  EXCEPTION WHEN OTHERS THEN
    -- A exclusao a pedido do titular NAO pode ser barrada por uma falha de retencao de evidencia.
    RAISE WARNING '[_snapshot_org_before_deletion] falhou para org=%: %', p_org_id, SQLERRM;
  END;
END;
$$;

REVOKE ALL ON FUNCTION public._snapshot_org_before_deletion(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- 3) Injecao em delete_operator_account (definicao VIVA).
DO $inject$
DECLARE
  v_oid    oid;
  v_def    text;
  v_new    text;
  v_n      int;
  v_anchor constant text := E'  IF v_is_sole_owner THEN\n';
  v_call   constant text := E'    PERFORM public._snapshot_org_before_deletion(v_org_id, p_user_id);\n';
BEGIN
  SELECT p.oid INTO STRICT v_oid
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'delete_operator_account';
  v_def := pg_get_functiondef(v_oid);

  IF v_def LIKE '%_snapshot_org_before_deletion%' THEN
    RETURN; -- idempotente
  END IF;

  v_n := (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor);
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'resumo 595: ancora "IF v_is_sole_owner THEN" encontrada % vez(es) (esperado 1) em delete_operator_account', v_n;
  END IF;

  v_new := replace(v_def, v_anchor, v_anchor || v_call);
  IF replace(v_new, v_call, '') <> v_def THEN
    RAISE EXCEPTION 'resumo 595: a injecao alterou mais que a linha do resumo';
  END IF;
  EXECUTE v_new;
END
$inject$;

-- 4) Cron mensal de purga do que passou da retencao (job novo; por jobid caso o nome ja exista).
DO $cron_setup$
DECLARE
  v_jobid bigint;
  v_count int;
BEGIN
  FOR v_jobid IN SELECT jobid FROM cron.job WHERE jobname = 'cleanup-org-deletion-snapshots' LOOP
    PERFORM cron.unschedule(v_jobid);
  END LOOP;

  PERFORM cron.schedule(
    'cleanup-org-deletion-snapshots',
    '0 4 1 * *',
    'DELETE FROM public.org_deletion_snapshots WHERE retain_until < now();'
  );

  SELECT count(*) INTO v_count FROM cron.job WHERE jobname = 'cleanup-org-deletion-snapshots';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'cron inconsistente: cleanup-org-deletion-snapshots=% (esperado 1)', v_count;
  END IF;
END
$cron_setup$;

-- 5) Verificacao: falha a migration se algo ficou pela metade.
DO $verify$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'delete_operator_account'
       AND p.prosrc LIKE '%_snapshot_org_before_deletion%'
  ) THEN
    RAISE EXCEPTION 'resumo 595: delete_operator_account nao chama o resumo';
  END IF;

  IF has_function_privilege('anon', 'public._snapshot_org_before_deletion(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._snapshot_org_before_deletion(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('public', 'public._snapshot_org_before_deletion(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'resumo 595: _snapshot_org_before_deletion ainda executavel por anon/authenticated/public';
  END IF;

  IF has_table_privilege('anon', 'public.org_deletion_snapshots', 'SELECT')
     OR has_table_privilege('authenticated', 'public.org_deletion_snapshots', 'INSERT')
     OR has_table_privilege('authenticated', 'public.org_deletion_snapshots', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.org_deletion_snapshots', 'DELETE') THEN
    RAISE EXCEPTION 'resumo 595: org_deletion_snapshots com privilegio indevido para anon/authenticated';
  END IF;
END
$verify$;
