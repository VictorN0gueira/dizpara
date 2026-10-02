-- 558_pipeline_followup_volume_atomic_claim.sql
--
-- Achado real do dono (2026-10-02, preocupação explícita com clientes
-- "espertinhos" usando follow-up como canal de disparo em massa disfarçado):
-- checkPipelineFollowupVolumeLimit (trigger-processor/index.ts) fazia um
-- SELECT COUNT(*) ... WHERE status='sent' e comparava contra o teto do
-- plano (plan_resource_limit('pipeline_followup_volume_monthly'), migration
-- 553) -- um check-then-act clássico, SEM lock nenhum. É a MESMA classe de
-- corrida já documentada no CLAUDE.md (migration 493, FOR SHARE não
-- serializa): vários eventos lead_status_changed quase simultâneos (import
-- em lote mudando status de muitos leads, ou vários leads respondendo numa
-- janela curta) podem todos ler a MESMA contagem (abaixo do teto) e todos
-- passarem, antes de qualquer um deles persistir seu próprio envio --
-- estourando o teto mensal por uma rajada inteira, não só por 1.
--
-- Fix: tabela contador dedicada + upsert atômico (INSERT ... ON CONFLICT DO
-- UPDATE). Diferente de um pg_advisory_xact_lock envolvendo um SELECT COUNT
-- solto, o upsert É a própria seção crítica -- duas transações concorrentes
-- tentando incrementar a MESMA linha (org_id, month_start) serializam pelo
-- lock de linha do próprio UPDATE, sem precisar coordenar lock e leitura em
-- passos separados. Decisão de design: usar um contador PRÓPRIO em vez de
-- reaproveitar a contagem de pipeline_followup_schedule.status='sent' --
-- mantém esta migration 100% isolada de pipeline-followup-handlers.ts (que
-- continua inserindo a linha de auditoria 'sent' exatamente como antes, sem
-- nenhuma mudança de assinatura/comportamento ali, preservando a suíte de
-- testes existente intacta). Efeito colateral aceito: se o Edge Function
-- cair entre reivindicar o slot e de fato enviar, o contador fica 1 a mais
-- que o 'sent' real -- sempre no sentido CONSERVADOR (nunca permite exceder
-- o teto, na pior hipótese bloqueia 1 envio legítimo a mais no fim do mês).
CREATE TABLE IF NOT EXISTS public.pipeline_followup_volume_counter (
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  month_start date NOT NULL,
  sent_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, month_start)
);

-- Sem policy nenhuma de propósito -- tabela puramente interna, nunca lida/
-- escrita por PostgREST direto (só via a RPC SECURITY DEFINER abaixo,
-- chamada pelo trigger-processor com a service role key, que ignora RLS).
ALTER TABLE public.pipeline_followup_volume_counter ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.claim_pipeline_followup_volume_slot(p_org_id uuid)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public'
AS $function$
DECLARE
  v_plan text;
  v_limit integer;
  v_month date := date_trunc('month', now())::date;
  v_new_count integer;
BEGIN
  SELECT plan INTO v_plan FROM public.organizations WHERE id = p_org_id;
  v_limit := public.plan_resource_limit(coalesce(v_plan, ''), 'pipeline_followup_volume_monthly');

  -- Seção crítica real: o UPSERT serializa concorrentes pelo lock de linha
  -- de (org_id, month_start) -- a segunda transação concorrente só prossegue
  -- depois que a primeira commitar, e nesse ponto já vê o incremento dela.
  INSERT INTO public.pipeline_followup_volume_counter (org_id, month_start, sent_count, updated_at)
  VALUES (p_org_id, v_month, 1, now())
  ON CONFLICT (org_id, month_start)
    DO UPDATE SET sent_count = public.pipeline_followup_volume_counter.sent_count + 1, updated_at = now()
  RETURNING sent_count INTO v_new_count;

  IF v_new_count > v_limit THEN
    -- Estourou -- desfaz o incremento (esta tentativa não vai ser enviada)
    -- e recusa. Nunca deixa o contador avançar além do teto de propósito.
    UPDATE public.pipeline_followup_volume_counter
      SET sent_count = sent_count - 1, updated_at = now()
      WHERE org_id = p_org_id AND month_start = v_month;
    RETURN false;
  END IF;

  RETURN true;
END;
$function$;

-- REVOKE nomeando as 3 roles explicitamente (PUBLIC, anon, authenticated) --
-- lição do CLAUDE.md: REVOKE sem nomear anon/authenticated é no-op silencioso
-- neste projeto (ALTER DEFAULT PRIVILEGES concede EXECUTE direto pra essas
-- roles). Esta RPC só deve ser chamada pelo trigger-processor com a service
-- role key -- nunca por um usuário autenticado comum nem por anon.
REVOKE ALL ON FUNCTION public.claim_pipeline_followup_volume_slot(uuid) FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.claim_pipeline_followup_volume_slot(uuid) IS
  'Reivindica atomicamente 1 slot do teto mensal de follow-up (recurso '
  'pipeline_followup_volume_monthly, migration 553) via upsert em '
  'pipeline_followup_volume_counter -- substitui o SELECT COUNT solto '
  '(check-then-act vulnerável a corrida sob rajada, migration 558). '
  'Chamado só pelo trigger-processor (service role) nos 2 caminhos '
  '(immediate e inactivity) antes de tentar o envio real.';
