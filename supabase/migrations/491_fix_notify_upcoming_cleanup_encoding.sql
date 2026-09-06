-- Migration 491: Corrige encoding corrompido em notify_upcoming_cleanup()
--
-- Achado (2026-09-06): a notificação "Limpeza de dados em N dias" mostrava
-- caracteres quebrados ("histÃ³ricos", "serÃ£o", "nÃ£o sÃ£o", "Ã s") na tela
-- de Notificações. Causa raiz confirmada ao vivo via pg_get_functiondef: o
-- texto ficou double-encoded (bytes UTF-8 originais interpretados como
-- Latin-1/Windows-1252 e recodificados) DENTRO da própria definição da
-- função armazenada em pg_proc, num deploy antigo da migration 077 — o
-- arquivo git da migration 077 sempre teve os bytes corretos, só a versão
-- aplicada em produção ficou corrompida. server_encoding e client_encoding
-- confirmados como UTF8 (não é bug de conexão/exibição em tempo real).
-- Escopo confirmado ao vivo: só esta função tinha o defeito (as outras
-- funções que geram notificações com acento, migration 423, estão corretas)
-- e só 1 notificação já inserida carregava o texto quebrado (corrigida
-- abaixo). Grants já corretos (has_function_privilege confirmou public/
-- anon/authenticated = false), não precisam de ajuste nesta migration.
CREATE OR REPLACE FUNCTION public.notify_upcoming_cleanup()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INTEGER := 0;
BEGIN
  INSERT INTO notifications (org_id, title, body, type, link, metadata, read)
  SELECT
    o.id,
    'Limpeza de dados em ' || EXTRACT(DAY FROM (o.next_cleanup_at - NOW()))::int || ' dias',
    'Seus logs históricos (mensagens WhatsApp, registros de campanhas) serão limpos em ' ||
      TO_CHAR(o.next_cleanup_at AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY') ||
      ' às 03:30h. Seus leads não são afetados.',
    'warning',
    '/leads',
    jsonb_build_object(
      'cleanup_10d', true,
      'next_cleanup_at', o.next_cleanup_at,
      'days_remaining', EXTRACT(DAY FROM (o.next_cleanup_at - NOW()))::int
    ),
    false
  FROM organizations o
  WHERE o.next_cleanup_at BETWEEN NOW() + INTERVAL '9 days' AND NOW() + INTERVAL '10 days'
    AND NOT EXISTS (
      SELECT 1 FROM notifications n
      WHERE n.org_id = o.id
        AND (n.metadata->>'cleanup_10d')::boolean = true
        AND n.created_at > o.next_cleanup_at - INTERVAL '15 days'
    );

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_upcoming_cleanup() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.notify_upcoming_cleanup() TO service_role;

-- Corrige a única notificação já inserida com o texto quebrado (org interna
-- "DizPara Admin", usada só para testes desta sessão — não afeta cliente
-- real).
UPDATE notifications
SET body = 'Seus logs históricos (mensagens WhatsApp, registros de campanhas) serão limpos em ' ||
  TO_CHAR((metadata->>'next_cleanup_at')::timestamptz AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY') ||
  ' às 03:30h. Seus leads não são afetados.'
WHERE id = '99be48aa-0172-4f2c-b8f2-1bf051ef5374';
