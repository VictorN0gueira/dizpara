-- ═══════════════════════════════════════════════════════════════════════════
-- 587: auto-desativação de webhook não dispara em rajada + lock do endpoint sem conflito com FK
-- ═══════════════════════════════════════════════════════════════════════════
-- Revisão independente (2026-10-03, MEDIUM): `consecutive_failures` conta TENTATIVAS, não tempo. Com o último sucesso há mais de
-- 1 h (tráfego baixo) e o receptor fora do ar por alguns segundos, uma importação de 30+ leads gera 30+ `lead.created`; todos
-- falham na 1ª tentativa, o contador chega a 30 em ~20 s e o endpoint vira `disabled` ANTES do primeiro retry (30 s) que teria
-- funcionado -- contradiz a tabela de retentativa da doc.
--
-- FIX: coluna `first_failure_at` (quando a série de falhas começou; zera no sucesso). A desativação passa a exigir, além de 30
-- falhas e nenhum sucesso na última hora, que a série dure MAIS DE 1 HORA. Destino realmente morto continua sendo desativado
-- (os retries 30 s/2 min/8 min/32 min/2 h acumulam >1 h de falhas); rajada curta não desativa.
--
-- LOCK: `SELECT ... FOR UPDATE` no endpoint conflitava com o FOR KEY SHARE que toda transação inserindo entregas daquele endpoint
-- segura até o commit (FK) -- o dispatcher ficava bloqueado durante uma importação longa. FOR NO KEY UPDATE continua
-- serializando os registros de resultado do mesmo endpoint (conflita com ele mesmo) sem bloquear a FK. Mesma lição da 584.
--
-- Corpo colado INTEIRO da definição VIVA (a 585 é a última a mexer nela); só os trechos "NOVO (587)" mudam.
-- Mesma assinatura (6 parâmetros) => CREATE OR REPLACE preserva a ACL (service_role only).

ALTER TABLE public.api_webhook_endpoints ADD COLUMN IF NOT EXISTS first_failure_at timestamptz;

-- Séries já em andamento: aproxima o início pela última falha (0 linhas em produção em 2026-10-03).
UPDATE public.api_webhook_endpoints
   SET first_failure_at = COALESCE(last_failure_at, now())
 WHERE consecutive_failures > 0 AND first_failure_at IS NULL;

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
  v_first_failure timestamptz; -- NOVO (587)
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
       SET consecutive_failures = 0, last_success_at = now(),
           first_failure_at = NULL -- NOVO (587): a serie de falhas acabou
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
    FROM public.api_webhook_endpoints WHERE id = v_d.endpoint_id FOR NO KEY UPDATE; -- NOVO (587): era FOR UPDATE
  -- Endpoint pausado/desativado/apagado no meio do voo: só registra a entrega.
  IF NOT FOUND OR v_ep.status <> 'active' THEN
    RETURN;
  END IF;

  UPDATE public.api_webhook_endpoints
     SET consecutive_failures = consecutive_failures + 1, last_failure_at = now(),
         -- NOVO (587): quando a serie de falhas COMECOU (zera no sucesso; se o contador estava em 0, uma data velha de
         -- antes da reativacao e sobrescrita)
         first_failure_at = CASE WHEN consecutive_failures = 0 THEN now() ELSE COALESCE(first_failure_at, now()) END
   WHERE id = v_ep.id
  RETURNING consecutive_failures, first_failure_at INTO v_failures, v_first_failure;

  -- NOVO (587): alem das 30 falhas e de nenhum sucesso na ultima hora, a SERIE de falhas tem de durar mais de 1 hora.
  -- Antes, uma importacao de 30 leads com o receptor fora do ar por alguns segundos zerava o 'sem sucesso na ultima
  -- hora' (trafego baixo), chegava a 30 falhas em ~20 s e desativava o endpoint ANTES do primeiro retry (30 s).
  v_disable := v_failures >= 30
    AND (v_ep.last_success_at IS NULL OR v_ep.last_success_at < now() - interval '1 hour')
    AND v_first_failure <= now() - interval '1 hour';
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
