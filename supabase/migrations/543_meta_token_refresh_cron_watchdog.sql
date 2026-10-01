-- Watchdog do cron meta-token-refresh (migration 518): hoje NÃO existe
-- nenhum alerta se esse cron parar de rodar silenciosamente (erro de rede,
-- segredo do Vault errado, bug de código) -- diferente de outros crons do
-- projeto que já têm esse padrão (ver migrations 438 e 209). Se o token de
-- acesso de uma conexão WhatsApp oficial (Meta) expirar sem aviso, o
-- cliente só descobre quando o envio de mensagens começa a falhar, e nesse
-- ponto já pode ter perdido dias de automação.
--
-- Design em 2 partes:
--
-- 1. Heartbeat (tabela nova, genérica o bastante pra outros crons reusarem
--    no futuro, não amarrada a este job específico): a própria Edge
--    Function meta-token-refresh (ver supabase/functions/meta-token-refresh/
--    index.ts) passou a gravar o resultado de CADA execução -- sucesso ou
--    falha fatal -- com timestamp. Isso é necessário porque confiar só em
--    cron.job_run_details (o padrão mais simples, usado na migration 438)
--    NÃO basta aqui: a função SQL trigger_meta_token_refresh() (migration
--    518) chama net.http_post de forma ASSÍNCRONA (pg_net) -- o job do
--    pg_cron aparece como "succeeded" mesmo que (a) os segredos do Vault
--    estejam ausentes (RAISE WARNING + RETURN, sem nunca chamar a Edge
--    Function de verdade) ou (b) a chamada HTTP em si falhe/time out
--    (pg_net não propaga isso de volta pro status do job do cron). Só a
--    própria Edge Function sabe se de fato rodou e terminou com sucesso.
--
-- 2. Watchdog (cron próprio, independente, só SQL -- mesmo espírito de
--    isolamento de check_wa_reconcile_cron_health() na migration 438: não
--    usa Vault nem net.http_post, só lê o heartbeat e escreve em
--    platform_error_log/notifications, reduzindo a superfície de falha do
--    watchdog em si ao mínimo possível): roda a cada 6h e, se não há
--    sucesso registrado há mais de 30h (o cron roda 1x/dia às 04:40 UTC --
--    30h dá ~6h de margem pra variação normal sem gerar alarme falso, mas
--    já avisa depois de perder só 1 execução, não semanas -- o token real
--    só expira em até 60 dias, mas silêncio prolongado não deveria passar
--    despercebido), registra em platform_error_log (auditoria passiva,
--    mesmo padrão da migration 438) E notifica os platform_admins via
--    `notifications` com dedup de 24h (mesmo padrão de
--    notifyPlatformAdminsOfUnrecognizedAccountEvent em
--    supabase/functions/meta-whatsapp-webhook/account-update.ts, pra não
--    gerar spam de alerta a cada tick de 6h enquanto o problema persiste).
--
-- ACHADO ao escrever esta migration (documentado, não corrigido aqui --
-- fora do escopo desta tarefa): notifyPlatformAdminsOfUnrecognizedAccountEvent
-- (account-update.ts) insere em `notifications` com
-- category='meta_account_restriction_alert', mas o CHECK de
-- public.notifications.category (migration 300) só permite
-- 'leads'/'campanhas'/'whatsapp'/'billing'/'sistema' -- esse valor nunca foi
-- adicionado à lista permitida. Isso provavelmente faz aquele INSERT falhar
-- silenciosamente em produção (o erro só vai pro console.error da Edge
-- Function, nunca propaga pro caller) -- não investigado/corrigido aqui,
-- só sinalizado pra quem for mexer depois. Por causa disso, o watchdog
-- abaixo usa category='whatsapp' (valor já aceito pelo CHECK) + um marcador
-- em `metadata` pro dedup, em vez de repetir o mesmo problema com outra
-- categoria nova inventada.

-- 1. Heartbeat genérico (reusável por outros crons no futuro -- não é
-- específico de meta-token-refresh, só o único usuário por enquanto).
CREATE TABLE public.cron_job_heartbeats (
  job_name          text PRIMARY KEY,
  last_run_at       timestamptz,
  last_success_at   timestamptz,
  last_error        text,
  last_run_summary  jsonb
);

ALTER TABLE public.cron_job_heartbeats ENABLE ROW LEVEL SECURITY;

CREATE POLICY "platform_admins_read_cron_heartbeats" ON public.cron_job_heartbeats
  FOR SELECT USING (public.is_platform_admin());

-- REVOKE nomeia as 3 roles explicitamente (PUBLIC, anon, authenticated) --
-- CLAUDE.md documenta que "REVOKE ... FROM PUBLIC" sozinho já foi um no-op
-- real neste projeto.
REVOKE ALL ON public.cron_job_heartbeats FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.cron_job_heartbeats TO authenticated; -- gated pela policy acima
GRANT INSERT, UPDATE ON public.cron_job_heartbeats TO service_role;

-- 2. Watchdog -- só leitura de heartbeat + escrita em
-- platform_error_log/notifications, SEM Vault nem net.http_post.
CREATE OR REPLACE FUNCTION public.check_meta_token_refresh_cron_health()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_last_success  timestamptz;
  v_last_run      timestamptz;
  v_last_error    text;
  v_dedup_since   timestamptz := now() - interval '24 hours';
  v_admin_org     record;
BEGIN
  SELECT last_success_at, last_run_at, last_error
    INTO v_last_success, v_last_run, v_last_error
  FROM public.cron_job_heartbeats
  WHERE job_name = 'meta-token-refresh';

  -- Saudável: já teve sucesso há menos de 30h. Cobre tanto "nunca rodou"
  -- (linha ausente -- v_last_success fica NULL) quanto "roda mas sempre
  -- falha" (v_last_success NULL ou velho demais mesmo com last_run_at
  -- recente).
  IF v_last_success IS NOT NULL AND v_last_success > now() - interval '30 hours' THEN
    RETURN;
  END IF;

  INSERT INTO public.platform_error_log (function_name, error_message, severity)
  VALUES (
    'meta-token-refresh-cron-watchdog',
    format(
      'Cron "meta-token-refresh" sem execução bem-sucedida há mais de 30h (última execução: %s, último sucesso: %s, último erro registrado: %s). Conexões WhatsApp oficial (Meta) podem perder o token de acesso sem aviso -- verifique o job "dizpara-meta-token-refresh", os segredos do Vault (storage_supabase_url, cron_secret) e os logs da Edge Function meta-token-refresh.',
      coalesce(v_last_run::text, 'nunca rodou'),
      coalesce(v_last_success::text, 'nunca teve sucesso'),
      coalesce(v_last_error, 'nenhum registrado')
    ),
    'warning'
  );

  -- Notificação ATIVA pros platform_admins (não só passiva via
  -- /admin/sistema) -- mesmo padrão de dedup de
  -- notifyPlatformAdminsOfUnrecognizedAccountEvent, adaptado pro CHECK real
  -- de category (ver comentário no topo deste arquivo).
  FOR v_admin_org IN
    SELECT DISTINCT p.org_id
    FROM public.platform_admins pa
    JOIN public.profiles p ON p.id = pa.user_id
    WHERE p.org_id IS NOT NULL
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.notifications
      WHERE org_id = v_admin_org.org_id
        AND category = 'whatsapp'
        AND metadata->>'alert_type' = 'meta_token_refresh_cron_stale'
        AND created_at >= v_dedup_since
    ) THEN
      INSERT INTO public.notifications (org_id, title, body, type, link, category, metadata)
      VALUES (
        v_admin_org.org_id,
        'Cron de renovação de token Meta sem execução recente',
        format(
          'O cron "meta-token-refresh" (renovação de token de WhatsApp oficial) não registra sucesso há mais de 30h -- última execução: %s. O token de acesso expira em até 60 dias; aja antes que alguma conexão perca o token sem aviso.',
          coalesce(v_last_run::text, 'nunca rodou')
        ),
        'error',
        '/admin/sistema',
        'whatsapp',
        jsonb_build_object('alert_type', 'meta_token_refresh_cron_stale')
      );
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.check_meta_token_refresh_cron_health() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_meta_token_refresh_cron_health() TO service_role;

-- A cada 6h -- busca o jobid por nome antes de reagendar, NUNCA
-- cron.unschedule('nome' text): esse overload filtra por
-- username = current_user internamente, e migrations são aplicadas via SSH
-- como supabase_admin enquanto todo cron deste projeto foi criado com
-- username='postgres' -- no-op silencioso documentado no CLAUDE.md (achado
-- real nas migrations 494/499, mesma correção já usada na migration 518).
DO $$
DECLARE
  v_jobid bigint;
BEGIN
  SELECT jobid INTO v_jobid FROM cron.job WHERE jobname = 'dizpara-meta-token-refresh-watchdog';
  IF v_jobid IS NOT NULL THEN
    PERFORM cron.unschedule(v_jobid);
  END IF;
END $$;

SELECT cron.schedule(
  'dizpara-meta-token-refresh-watchdog',
  '0 */6 * * *',
  $cron_cmd$ SELECT public.check_meta_token_refresh_cron_health(); $cron_cmd$
);
