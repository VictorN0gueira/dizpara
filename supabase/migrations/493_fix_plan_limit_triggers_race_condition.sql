-- Migration 493: corrige race condition (TOCTOU) em 5 triggers de
-- enforcement de limite de plano.
--
-- Achado (2026-09-06), durante uma auditoria de concorrência pedida pelo
-- usuário ("nosso sistema de filas/cache/'Redis' é totalmente funcional e
-- seguro sob carga concorrente?"): 4 dos 6 triggers que aplicam limite de
-- plano por org usam `SELECT ... FOR SHARE` na linha de organizations
-- antes de contar os registros ativos, e um quinto não usa lock nenhum.
--
-- `FOR SHARE` NÃO serializa transações concorrentes entre si — é um lock
-- compartilhado, compatível com outros `FOR SHARE` concorrentes na mesma
-- linha. Duas transações concorrentes (2 abas do navegador, ou uma
-- requisição retentada) podem ambas adquirir o lock `FOR SHARE`
-- simultaneamente, ambas contarem o mesmo número de registros existentes
-- (nenhuma vê o INSERT da outra antes do commit), ambas passarem no `IF
-- v_count >= v_limit` e ambas commitarem — deixando a org com 1+ recursos
-- acima do limite do plano. Esse exato bug já tinha sido identificado e
-- corrigido para `enforce_flow_automations_limit()` na migration 231
-- ("FOR SHARE não serializa INSERTs concorrentes... Fix: FOR UPDATE") —
-- mas o mesmo fix nunca foi replicado pros outros 5 triggers análogos,
-- apesar de todos seguirem o mesmo padrão de código (alguns até citam
-- "padrão de enforce_flow_automations_limit()" no comentário sem de fato
-- copiar o FOR UPDATE). Confirmado ao vivo via pg_get_functiondef antes
-- desta migration: as 5 funções abaixo tinham FOR SHARE (ou nenhum lock),
-- 231 (flow_automations) já estava correta com FOR UPDATE.
--
-- Fix: troca FOR SHARE por FOR UPDATE nas 4 funções que já tinham algum
-- lock, e adiciona um FOR UPDATE só-de-serialização em
-- enforce_campaign_schedules_limit() (que não tinha lock nenhum — lê o
-- plano de `subscriptions`, não de `organizations`, então o lock é
-- adicionado como um PERFORM separado, sem mudar de onde o plano é lido).
-- Nenhuma outra lógica muda — mesma mensagem de erro, mesma contagem, mesmo
-- comportamento de "plano nulo" que cada função já tinha (não
-- padronizado pra não arriscar mudar comportamento de organizações sem
-- plano ainda em onboarding, que é justamente a classe de incidente já
-- documentada no CLAUDE.md para `seed_default_triggers`).

CREATE OR REPLACE FUNCTION public.enforce_email_config_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
declare
  v_plan       text;
  v_limit      integer;
  v_count      integer;
begin
  -- FOR UPDATE serializa INSERTs concorrentes da mesma org — FOR SHARE
  -- (versão anterior, migration 031) não bloqueia outro FOR SHARE
  -- concorrente, permitindo que 2 transações passem no limite ao mesmo
  -- tempo (mesma classe de bug já corrigida em enforce_flow_automations_limit,
  -- migration 231).
  select plan into v_plan
  from public.organizations
  where id = NEW.org_id
  for update;

  if v_plan is null then
    raise exception 'Organizacao nao encontrada (org_id=%)', NEW.org_id
      using errcode = 'foreign_key_violation';
  end if;

  v_limit := public.plan_resource_limit(v_plan, 'email_configs');

  select count(*) into v_count
  from public.email_configs
  where org_id = NEW.org_id;

  if v_count >= v_limit then
    raise exception 'Limite de % conta(s) de email atingido para o plano %. Remova uma existente ou faca upgrade.',
      v_limit, v_plan
      using errcode = 'check_violation',
            hint = 'plan_limit_exceeded:email_configs';
  end if;

  return NEW;
end;
$$;

CREATE OR REPLACE FUNCTION public.enforce_whatsapp_instance_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
declare
  v_plan       text;
  v_limit      integer;
  v_count      integer;
begin
  -- FOR UPDATE serializa INSERTs concorrentes da mesma org (ver comentário
  -- em enforce_email_config_limit acima e no topo desta migration).
  select plan into v_plan
  from public.organizations
  where id = NEW.org_id
  for update;

  if v_plan is null then
    raise exception 'Organizacao nao encontrada (org_id=%)', NEW.org_id
      using errcode = 'foreign_key_violation';
  end if;

  v_limit := public.plan_resource_limit(v_plan, 'whatsapp_instances');

  select count(*) into v_count
  from public.whatsapp_instances
  where org_id = NEW.org_id;

  if v_count >= v_limit then
    raise exception 'Limite de % instancia(s) WhatsApp atingido para o plano %. Remova uma existente ou faca upgrade.',
      v_limit, v_plan
      using errcode = 'check_violation',
            hint = 'plan_limit_exceeded:whatsapp_instances';
  end if;

  return NEW;
end;
$$;

CREATE OR REPLACE FUNCTION public.enforce_radar_monitor_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan  text;
  v_limit integer;
  v_count integer;
BEGIN
  -- Só conta para o limite quando o monitor está/ficará ativo
  IF NEW.active IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  -- FOR UPDATE serializa INSERTs/UPDATEs concorrentes da mesma org (ver
  -- comentário no topo desta migration).
  SELECT plan INTO v_plan
  FROM public.organizations
  WHERE id = NEW.org_id
  FOR UPDATE;

  IF v_plan IS NULL THEN
    RAISE EXCEPTION 'Organização não encontrada (org_id=%)', NEW.org_id
      USING errcode = 'foreign_key_violation';
  END IF;

  v_limit := public.plan_resource_limit(v_plan, 'radar_monitors');

  SELECT count(*) INTO v_count
  FROM public.radar_monitors
  WHERE org_id = NEW.org_id
    AND active = true
    AND id <> NEW.id;   -- não conta a própria linha (relevante em UPDATE)

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'Limite de % monitor(es) ativo(s) do Radar atingido para o plano %. Pause um existente ou faça upgrade.',
      v_limit, v_plan
      USING errcode = 'check_violation',
            hint = 'plan_limit_exceeded:radar_monitors';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_triggers_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_plan  text;
  v_count integer;
  v_limit integer;
BEGIN
  IF NEW.is_system THEN
    RETURN NEW;
  END IF;

  IF NEW.is_seed_default THEN
    RETURN NEW;
  END IF;

  -- FOR UPDATE serializa INSERTs concorrentes da mesma org (ver comentário
  -- no topo desta migration). Comportamento de "plano nulo" preservado
  -- (RETURN NEW, não bloqueia) — não é o alvo deste fix, mudar isso
  -- arriscaria repetir a classe de incidente de seed_default_triggers já
  -- documentada no CLAUDE.md.
  SELECT o.plan INTO v_plan
  FROM public.organizations o
  WHERE o.id = NEW.org_id
  FOR UPDATE;

  IF v_plan IS NULL THEN
    RETURN NEW;
  END IF;

  v_limit := plan_resource_limit(v_plan, 'triggers');

  SELECT COUNT(*) INTO v_count
  FROM public.triggers
  WHERE org_id = NEW.org_id
    AND is_system = false
    AND is_seed_default = false;

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'Limite de % gatilho(s) atingido para o plano %', v_limit, v_plan
      USING ERRCODE = 'check_violation',
            HINT    = 'plan_limit_exceeded:triggers';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_campaign_schedules_limit()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_plan  text;
  v_limit int;
  v_count int;
BEGIN
  IF NEW.enabled IS NOT TRUE THEN RETURN NEW; END IF;

  -- Lock de serialização puro (a versão anterior desta função não tinha
  -- lock nenhum) — o plano continua sendo lido de `subscriptions`, não de
  -- `organizations`, mas travar a linha de organizations é suficiente pra
  -- serializar INSERTs/UPDATEs concorrentes desta mesma org contra este
  -- trigger (mesmo princípio do FOR UPDATE nos outros triggers desta
  -- migration).
  PERFORM 1 FROM public.organizations WHERE id = NEW.org_id FOR UPDATE;

  SELECT plan INTO v_plan FROM public.subscriptions WHERE org_id = NEW.org_id LIMIT 1;
  v_limit := public.plan_resource_limit(COALESCE(v_plan,'basico'), 'campaign_schedules');

  SELECT count(*) INTO v_count
    FROM public.campaign_schedules
   WHERE org_id = NEW.org_id AND enabled = true AND id <> COALESCE(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid);

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'Limite de % recorrências atingido para o plano.', v_limit
      USING ERRCODE = 'check_violation', HINT = 'plan_limit_exceeded:campaign_schedules';
  END IF;
  RETURN NEW;
END $$;
