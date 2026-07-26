-- Fase 6 do plano de melhorias de Leads: tela de notificações dedicada.
-- Categoria semântica (além da severidade `type`) — permite filtrar por
-- leads/campanhas/whatsapp/billing/sistema. Nullable: notificações antigas
-- sem categoria explícita são inferidas no client a partir do `link`
-- (src/lib/notificationCategory.ts) — este backfill só corrige o histórico
-- pra deixar a coluna já populada, não é a única fonte de verdade.

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS category text
    CHECK (category IN ('leads', 'campanhas', 'whatsapp', 'billing', 'sistema'));

UPDATE public.notifications
SET category = CASE
  WHEN link LIKE '/leads%' OR link LIKE '/radar%' OR link LIKE '/pipeline%' OR link LIKE '/groups%' THEN 'leads'
  WHEN link LIKE '/campaigns%' OR link LIKE '/whatsapp-groups%' OR link LIKE '/calendar%' THEN 'campanhas'
  WHEN link LIKE '/connections%' THEN 'whatsapp'
  WHEN link LIKE '/billing%' THEN 'billing'
  ELSE 'sistema'
END
WHERE category IS NULL;

-- Índice pra paginação da tela dedicada (org + ordenação por data, o padrão
-- de acesso da nova /notifications) — a política RLS já filtra por org_id,
-- este índice só acelera o ORDER BY created_at DESC dentro do resultado.
CREATE INDEX IF NOT EXISTS notifications_org_created_idx
  ON public.notifications(org_id, created_at DESC);
