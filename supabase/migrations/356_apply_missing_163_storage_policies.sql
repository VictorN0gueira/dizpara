-- Ultimate Code Review — Fase 1 (achado adicional, descoberto ao verificar
-- a 355 em produção): a migration 163_security_storage_notifications.sql
-- nunca foi de fato aplicada neste banco, apesar de existir no repositório
-- desde então. Confirmado via consulta direta a pg_policies em produção
-- (2026-07-31): as duas policies que 163 deveria ter dropado continuam
-- ativas — "campaign_media_read" com role `public` (SELECT), ou seja,
-- QUALQUER requisição autenticada com a anon key (que é pública, embutida
-- em todo bundle do frontend) lê qualquer arquivo de `campaign-media` de
-- qualquer org via /object/authenticated/..., independentemente do bucket
-- ter sido tornado privado na migration 355. "campaign_media_upload"
-- (INSERT, authenticated, sem escopo de org) permite subir arquivo na
-- pasta de outra org.
--
-- Este projeto não tem tracking de migrations aplicadas (deploy 100%
-- manual via psql, sem `supabase_migrations.schema_migrations`) — não há
-- como saber quantas outras migrations do histórico sofrem do mesmo
-- problema sem uma varredura completa (item para a Fase 22, teste de
-- disaster recovery / reconciliação de schema).
--
-- Reaplica exatamente o que 163 já pretendia.

DROP POLICY IF EXISTS "campaign_media_upload" ON storage.objects;
DROP POLICY IF EXISTS "campaign_media_read"   ON storage.objects;
