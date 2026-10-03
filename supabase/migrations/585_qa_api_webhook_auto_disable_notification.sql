-- ═══════════════════════════════════════════════════════════════════════════
-- 585: notificação no app quando um webhook é desativado automaticamente
-- ═══════════════════════════════════════════════════════════════════════════
-- Achado do QA ao vivo da API pública (2026-10-03, MEDIUM): depois de 30 falhas seguidas de entrega o endpoint
-- vira 'disabled', mas a única trilha era o evento api_webhook_auto_disabled no histórico de atividades
-- (que ninguém olha): nenhuma notificação nem e-mail. Quem recebe leads por N8N/Make deixava de receber e
-- não sabia. record_webhook_delivery_result passa a gravar uma notificação da organização (user_id nulo =
-- todos os membros veem, categoria 'sistema', link para /api) no mesmo instante da desativação.
--
-- Corpo colado INTEIRO da definição VIVA (pg_get_functiondef em 2026-10-03); só o bloco "NOVO (585)" é novo.
-- Mesma assinatura (6 parâmetros) => CREATE OR REPLACE preserva a ACL (service_role only, conferida no dry-run).

CREATE OR REPLACE FUNCTION public.record_webhook_delivery_result(p_delivery_id uuid, p_success boolean, p_response_code integer DEFAULT NULL::integer, p_response_snippet text DEFAULT NULL::text, p_error text DEFAULT NULL::text, p_permanent boolean DEFAULT false)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_d        record;
  v_ep       record;
  v_exhaust  boolean;
  v_failures integer;
  v_disable  boolean;
BEGIN
  SELECT * INTO v_d FROM public.api_webhook_deliveries WHERE id = p_delivery_id FOR UPDATE;
  -- Resultado duplicado/atrasado (reclaim já tratou): ignora.
  IF NOT FOUND OR v_d.status <> 'delivering' THEN
    RETURN;
  END IF;

  IF p_success THEN
    UPDATE public.api_webhook_deliveries
       SET status = 'delivered', delivered_at = now(), claimed_at = NULL,
           response_code = p_response_code,
           response_snippet = left(p_response_snippet, 1000),
           last_error = NULL
     WHERE id = p_delivery_id;

    UPDATE public.api_webhook_endpoints
       SET consecutive_failures = 0, last_success_at = now()
     WHERE id = v_d.endpoint_id;
    RETURN;
  END IF;

  v_exhaust := p_permanent OR v_d.attempts >= v_d.max_attempts;

  UPDATE public.api_webhook_deliveries
     SET status = CASE WHEN v_exhaust THEN 'exhausted' ELSE 'pending' END,
         claimed_at = NULL,
         next_retry_at = now() + make_interval(
           secs => least(30 * power(4, greatest(v_d.attempts - 1, 0)), 21600)::double precision),
         response_code = p_response_code,
         response_snippet = left(p_response_snippet, 1000),
         last_error = left(p_error, 1000)
   WHERE id = p_delivery_id;

  SELECT id, org_id, name, status, last_success_at INTO v_ep
    FROM public.api_webhook_endpoints WHERE id = v_d.endpoint_id FOR UPDATE;
  -- Endpoint pausado/desativado/apagado no meio do voo: só registra a entrega.
  IF NOT FOUND OR v_ep.status <> 'active' THEN
    RETURN;
  END IF;

  UPDATE public.api_webhook_endpoints
     SET consecutive_failures = consecutive_failures + 1, last_failure_at = now()
   WHERE id = v_ep.id
  RETURNING consecutive_failures INTO v_failures;

  v_disable := v_failures >= 30
    AND (v_ep.last_success_at IS NULL OR v_ep.last_success_at < now() - interval '1 hour');
  IF v_disable THEN
    UPDATE public.api_webhook_endpoints
       SET status = 'disabled', disabled_at = now(),
           disabled_reason = 'Desativado automaticamente após ' || v_failures || ' falhas consecutivas de entrega'
     WHERE id = v_ep.id;

    PERFORM public.log_org_event(
      v_ep.org_id, NULL, 'api_webhook_auto_disabled', v_ep.name,
      jsonb_build_object('endpoint_id', v_ep.id, 'consecutive_failures', v_failures)
    );

    -- NOVO (585): avisa a organização no app. Antes só ficava o evento no histórico de atividades: quem
    -- recebe leads por um endpoint (N8N, Make) deixava de receber e ninguém era avisado. Roda uma única vez
    -- (o endpoint passa a 'disabled' e o ramo acima, só para 'active', não repete). Falha ao avisar NUNCA
    -- derruba o registro do resultado da entrega.
    BEGIN
      INSERT INTO public.notifications (org_id, title, body, type, category, link, metadata)
      VALUES (
        v_ep.org_id,
        'Webhook desativado automaticamente',
        'O endpoint "' || left(v_ep.name, 80) || '" falhou ' || v_failures || ' vezes seguidas e foi desativado: nenhum evento é enviado a ele até você reativá-lo. Corrija o problema no seu servidor (ou no N8N/Make) e reative em API e Integrações.',
        'error',
        'sistema',
        '/api',
        jsonb_build_object('endpoint_id', v_ep.id, 'consecutive_failures', v_failures)
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING '[record_webhook_delivery_result] não consegui avisar a org sobre o endpoint %: %', v_ep.id, SQLERRM;
    END;
  END IF;
END;
$function$;

NOTIFY pgrst, 'reload schema';
