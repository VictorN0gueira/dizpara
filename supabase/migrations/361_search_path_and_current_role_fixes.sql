-- Ultimate Code Review — Fase 2.9, 2.10, 2.11.
--
-- 2.9 (ALTO): `IF current_role = 'service_role'` é código morto nos
-- triggers de fluxo. Dentro de uma função SECURITY DEFINER, `current_role`
-- (= `current_user`) é sempre o DONO da função (postgres/supabase_admin)
-- pela duração da execução — nunca reflete o role efetivo do chamador que
-- disparou o UPDATE/INSERT (que é o que o guard queria checar). O guard
-- correto, já usado e testado neste projeto (migration 141, e agora 357),
-- é `current_setting('role', true)` — lê o GUC de sessão, que continua
-- refletindo o role que o PostgREST/pg_net setou para a requisição, sem
-- ser afetado pela troca de identidade do SECURITY DEFINER. Sem este fix,
-- o guard anti-loop nunca disparava: flow-processor/trigger-processor
-- (que usam service_role para atualizar leads) sempre re-disparavam estes
-- triggers, inflando `flow_automation_runs`/re-executando fluxos.
--
-- 2.10 (ALTO): `SET search_path = public` nunca existiu nestas 4 funções
-- (só têm SECURITY DEFINER, sem pin de search_path) nem em
-- claim_campaign_recipients (perdido num CREATE OR REPLACE — tinha em
-- 206/207/216), campaigns_update_counts (a irmã campaign_steps_update_counts
-- na MESMA migration 313 tem; esta não) e sync_ai_triggers_on_plan_change.
-- Todos os corpos já são 100% schema-qualified (public.xxx em toda
-- referência), então o risco prático de sequestro via search_path malicioso
-- é baixo — mas fixar o GUC custa nada e fecha a classe de bug por completo,
-- em vez de depender de nunca esquecer o prefixo em uma linha futura. Os
-- dois `claim_campaign_recipients` abaixo são reproduzidos EXATAMENTE como
-- estão em produção hoje (migration 222) — só com SET search_path
-- acrescentado, nenhuma outra linha de lógica mudou.

CREATE OR REPLACE FUNCTION public.fire_lead_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url   TEXT;
  v_token TEXT;
BEGIN
  IF current_setting('role', true) = 'service_role' THEN
    RETURN NEW;
  END IF;

  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets WHERE name = 'storage_supabase_url' LIMIT 1;
  IF v_url IS NULL THEN
    v_url := current_setting('app.supabase_url', true);
  END IF;

  SELECT decrypted_secret INTO v_token
    FROM vault.decrypted_secrets WHERE name = 'internal_function_token' LIMIT 1;

  IF v_token IS NULL OR v_url IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM net.http_post(
    url     := v_url || '/functions/v1/trigger-processor',
    body    := jsonb_build_object(
      'event',   'lead_created',
      'lead_id', NEW.id::text,
      'org_id',  NEW.org_id::text,
      'source',  COALESCE(NEW.source, 'manual')
    ),
    headers := jsonb_build_object(
      'Content-Type',     'application/json',
      'X-Internal-Token', v_token
    )
  );

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.fire_lead_status_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url   TEXT;
  v_token TEXT;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  IF current_setting('role', true) = 'service_role' THEN
    RETURN NEW;
  END IF;

  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets WHERE name = 'storage_supabase_url' LIMIT 1;
  IF v_url IS NULL THEN
    v_url := current_setting('app.supabase_url', true);
  END IF;

  SELECT decrypted_secret INTO v_token
    FROM vault.decrypted_secrets WHERE name = 'internal_function_token' LIMIT 1;

  IF v_token IS NULL OR v_url IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM net.http_post(
    url     := v_url || '/functions/v1/trigger-processor',
    body    := jsonb_build_object(
      'event',      'lead_status_changed',
      'lead_id',    NEW.id::text,
      'org_id',     NEW.org_id::text,
      'old_status', OLD.status,
      'new_status', NEW.status
    ),
    headers := jsonb_build_object(
      'Content-Type',     'application/json',
      'X-Internal-Token', v_token
    )
  );

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.fire_tag_added()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url         TEXT;
  v_token       TEXT;
  v_added_tag   TEXT;
BEGIN
  IF current_setting('role', true) = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF OLD.tags IS NOT DISTINCT FROM NEW.tags THEN
    RETURN NEW;
  END IF;

  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets WHERE name = 'storage_supabase_url' LIMIT 1;
  IF v_url IS NULL THEN
    v_url := current_setting('app.supabase_url', true);
  END IF;

  SELECT decrypted_secret INTO v_token
    FROM vault.decrypted_secrets WHERE name = 'internal_function_token' LIMIT 1;

  IF v_token IS NULL OR v_url IS NULL THEN
    RETURN NEW;
  END IF;

  FOR v_added_tag IN
    SELECT unnest(NEW.tags)
    EXCEPT
    SELECT unnest(COALESCE(OLD.tags, '{}'))
  LOOP
    PERFORM net.http_post(
      url     := v_url || '/functions/v1/trigger-processor',
      body    := jsonb_build_object(
        'event',     'tag_added',
        'lead_id',   NEW.id::text,
        'org_id',    NEW.org_id::text,
        'added_tag', v_added_tag
      ),
      headers := jsonb_build_object(
        'Content-Type',     'application/json',
        'X-Internal-Token', v_token
      )
    );
  END LOOP;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.fire_lead_in_group()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url    TEXT;
  v_token  TEXT;
  v_org_id TEXT;
BEGIN
  IF current_setting('role', true) = 'service_role' THEN
    RETURN NEW;
  END IF;

  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets WHERE name = 'storage_supabase_url' LIMIT 1;
  IF v_url IS NULL THEN
    v_url := current_setting('app.supabase_url', true);
  END IF;

  SELECT decrypted_secret INTO v_token
    FROM vault.decrypted_secrets WHERE name = 'internal_function_token' LIMIT 1;

  IF v_token IS NULL OR v_url IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT org_id::text INTO v_org_id FROM public.lead_groups WHERE id = NEW.group_id;

  PERFORM net.http_post(
    url     := v_url || '/functions/v1/trigger-processor',
    body    := jsonb_build_object(
      'event',    'lead_in_group',
      'lead_id',  NEW.lead_id::text,
      'org_id',   v_org_id,
      'group_id', NEW.group_id::text
    ),
    headers := jsonb_build_object(
      'Content-Type',     'application/json',
      'X-Internal-Token', v_token
    )
  );

  RETURN NEW;
END;
$$;

-- ── 2.10 restante: search_path pinado, sem mudar NENHUMA linha de lógica ──

CREATE OR REPLACE FUNCTION public.claim_campaign_recipients(
  p_campaign_id  uuid,
  p_batch_size   integer,
  p_step_id      uuid    DEFAULT NULL,
  p_instance_id  uuid    DEFAULT NULL
)
RETURNS TABLE (id uuid, lead_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.campaign_recipients
  SET status = 'pendente', claimed_at = NULL
  WHERE campaign_id = p_campaign_id
    AND status = 'processando'
    AND claimed_at < NOW() - INTERVAL '4 minutes';

  RETURN QUERY
  WITH to_claim AS (
    SELECT cr.id
    FROM public.campaign_recipients cr
    WHERE cr.campaign_id = p_campaign_id
      AND cr.status = 'pendente'
    ORDER BY cr.id
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.campaign_recipients cr
  SET status     = 'processando',
      claimed_at = NOW()
  FROM to_claim
  WHERE cr.id = to_claim.id
  RETURNING cr.id, cr.lead_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_campaign_recipients(
  p_campaign_id  uuid,
  p_batch_size   integer,
  p_step_id      uuid    DEFAULT NULL,
  p_instance_id  uuid    DEFAULT NULL,
  p_daily_limit  integer DEFAULT NULL,
  p_today        date    DEFAULT NULL
)
RETURNS TABLE (id uuid, lead_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reserved integer;
BEGIN
  -- Guard de isolamento de org (service_role tem my_org_id() = NULL -> pula)
  IF public.my_org_id() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.campaigns c
    WHERE c.id = p_campaign_id AND c.org_id = public.my_org_id()
  ) THEN
    RAISE EXCEPTION 'Campanha nao encontrada ou sem permissao';
  END IF;

  -- Reserva de cota diaria (opcional)
  IF p_instance_id IS NOT NULL AND p_daily_limit IS NOT NULL AND p_today IS NOT NULL THEN
    INSERT INTO public.instance_daily_quotas (instance_id, quota_date, reserved)
    VALUES (p_instance_id, p_today, p_batch_size)
    ON CONFLICT (instance_id, quota_date) DO UPDATE
      SET reserved = public.instance_daily_quotas.reserved + p_batch_size
    WHERE public.instance_daily_quotas.reserved < p_daily_limit
    RETURNING public.instance_daily_quotas.reserved INTO v_reserved;

    IF v_reserved IS NULL THEN
      RETURN;
    END IF;
  END IF;

  -- Reset de orphans: Supabase mata Edge Functions apos 150s (~2.5 min).
  -- Recipients em 'processando' por >4 min sao definitivamente orfaos.
  UPDATE public.campaign_recipients cr
  SET status = 'pendente', claimed_at = NULL
  WHERE cr.campaign_id = p_campaign_id
    AND cr.status = 'processando'
    AND cr.claimed_at < NOW() - INTERVAL '4 minutes';

  -- Claim atomico com SKIP LOCKED
  RETURN QUERY
  WITH to_claim AS (
    SELECT cr.id
    FROM public.campaign_recipients cr
    WHERE cr.campaign_id = p_campaign_id
      AND cr.status = 'pendente'
      AND (cr.retry_after IS NULL OR cr.retry_after <= NOW())
      AND (p_step_id IS NULL OR cr.step_id = p_step_id)
      AND (p_instance_id IS NULL OR cr.whatsapp_instance_id = p_instance_id)
    ORDER BY cr.id
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.campaign_recipients cr
  SET status     = 'processando',
      claimed_at = NOW()
  FROM to_claim
  WHERE cr.id = to_claim.id
  RETURNING cr.id, cr.lead_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.campaigns_update_counts()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status != NEW.status THEN
    UPDATE public.campaigns c
    SET
      sent_count   = counts.sent_count,
      failed_count = counts.failed_count
    FROM (
      SELECT
        COUNT(*) FILTER (WHERE status IN ('enviado', 'abriu', 'clicou')) AS sent_count,
        COUNT(*) FILTER (WHERE status = 'falhou') AS failed_count
      FROM public.campaign_recipients
      WHERE campaign_id = NEW.campaign_id
    ) counts
    WHERE c.id = NEW.campaign_id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_ai_triggers_on_plan_change()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_has_trigger boolean;
BEGIN
  IF NEW.plan IN ('pro', 'business') THEN
    SELECT EXISTS (
      SELECT 1 FROM public.triggers
      WHERE org_id = NEW.id AND action_type = 'ai_qualify_lead'
    ) INTO v_has_trigger;

    IF v_has_trigger THEN
      UPDATE public.triggers
      SET enabled = true
      WHERE org_id = NEW.id AND action_type = 'ai_qualify_lead';
    ELSE
      INSERT INTO public.triggers
        (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
      VALUES (
        NEW.id,
        '🤖 Qualificação automática por IA (WhatsApp)',
        'message_received', '{}', 'ai_qualify_lead', '{}',
        '[{"action_type":"ai_qualify_lead","action_payload":{}}]'::jsonb,
        true
      );
    END IF;

    IF OLD.plan NOT IN ('pro', 'business') THEN
      INSERT INTO public.notifications (org_id, title, body, type, link)
      VALUES (
        NEW.id,
        '🤖 Qualificação por IA agora disponível!',
        'Seu plano foi atualizado. Acesse Automações para ativar a qualificação automática de leads via WhatsApp.',
        'success',
        '/automations'
      );
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- ── 2.11 (ALTO): pode_contatar sem SECURITY DEFINER retorna NULL sob RLS ───
-- `LANGUAGE sql STABLE` sem SECURITY DEFINER: quando chamada num contexto
-- `authenticated` que não enxerga a linha do lead via RLS, o SELECT devolve
-- 0 linhas e a função retorna NULL — um chamador que testa
-- `pode_contatar(...) === false` para decidir bloquear o envio deixa passar
-- (NULL !== false). Adicionado SECURITY DEFINER + SET search_path (a função
-- já era só leitura de um único lead por id, sem side effect — elevar
-- privilégio aqui não abre superfície nova, ela já era chamável por
-- `authenticated` sem filtro de org) + COALESCE final para fail-closed:
-- lead inexistente ou fora de alcance nunca mais é tratado como "pode
-- contatar". Escopo deliberadamente limitado a este fix — NÃO adiciona
-- checagem de blacklist/lgpd_erased_at/consent_given aqui (achado 2.11
-- também aponta essas ausências, mas mudar o que essa função aprova exige
-- verificar cada chamador real primeiro; fica para a auditoria dedicada do
-- motor de WhatsApp/e-mail, Fases 8/9).
CREATE OR REPLACE FUNCTION public.pode_contatar(p_lead_id uuid, p_canal text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT CASE p_canal
      WHEN 'email' THEN NOT COALESCE(l.unsubscribed_email, false)
      WHEN 'whatsapp' THEN NOT COALESCE(l.unsubscribed_whatsapp, false) AND l.contact_pause_at IS NULL
      ELSE false
    END
    FROM public.leads l
    WHERE l.id = p_lead_id),
    false
  );
$$;

REVOKE ALL ON FUNCTION public.pode_contatar(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.pode_contatar(uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.pode_contatar(uuid, text) TO authenticated, service_role;
