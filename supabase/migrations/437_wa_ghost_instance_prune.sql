-- Achado real (superadmin, 2026-08-05): instâncias apagadas diretamente na
-- Evolution API (fora do fluxo de "Excluir" do app) nunca são limpas do banco.
-- reconcileConnectedInstances (353_wa_connection_reconcile_cron.sql) só olha
-- linhas com status='connected' e as rebaixa pra 'disconnected' — nunca
-- deleta, e nunca reexamina uma linha que já está 'disconnected'/'error'.
-- Resultado: instância some da Evolution, mas o painel do superadmin
-- (admin_whatsapp_health, migration 431) e o seletor de campanhas continuam
-- mostrando ela pra sempre.
--
-- Esta coluna é o debounce usado pela nova prune (ver
-- _shared/wa-connection-check.ts, pruneGhostInstances): só apaga uma
-- instância depois de ela ficar ausente da Evolution em duas checagens
-- consecutivas (~10-20min de intervalo, mesmo cron), evitando apagar por
-- engano numa falha transitória da Evolution ou race com uma instância
-- recém-criada.
ALTER TABLE public.whatsapp_instances
  ADD COLUMN IF NOT EXISTS evolution_not_found_since timestamptz NULL;

COMMENT ON COLUMN public.whatsapp_instances.evolution_not_found_since IS
  'Marcado pela reconciliação periódica na primeira vez que a instância não aparece mais na Evolution API. Limpo se ela reaparecer. Instância é apagada do banco (respeitando FK RESTRICT de campanhas/histórico) só depois de confirmada ausente por 2 checagens seguidas.';
