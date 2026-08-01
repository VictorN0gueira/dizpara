-- ─────────────────────────────────────────────────────────────────────────────
-- 387: índices quentes ausentes (achado 7.16 — MÉDIO)
--
-- Verificação prévia contra produção (pg_indexes) mostrou que a maioria dos
-- itens citados no achado já está coberta:
--   - whatsapp_instances(instance_name): já existe (UNIQUE, whatsapp_instances_instance_name_key)
--   - pipeline_stages(org_id): coberto pelo PK composto (org_id, status) — leftmost prefix
--   - lead_favorites(user_id): coberto pelo PK composto (user_id, lead_id) — leftmost prefix
--   - UNIQUE (phone_number) WHERE status='connected': a proteção real já foi
--     corrigida a nível de aplicação (commit 35820a4, achado de sessão anterior,
--     cobre os 3 caminhos que marcam 'connected'). Este índice entra como
--     defesa em profundidade — confirmado 0 duplicatas em produção antes de criar.
--
-- Genuinamente ausentes e adicionados aqui:
--   - profiles(org_id): profiles só tinha PK em (id) — qualquer listagem de
--     equipe por org (TeamSection) ou checagem administrativa fazia seq scan
--     na tabela inteira da plataforma.
--   - email_tracking_links(org_id): só tinha índices por campaign_id/recipient_id
--     — RLS (org_id = my_org_id()) e o cron de limpeza (achado 4.3) por org
--     não tinham índice de suporte.
--   - whatsapp_messages(org_id, sent_at): existiam org_id sozinho e
--     (org_id, phone, sent_at), mas nenhum cobre "todas as mensagens da org
--     mais antigas que X" (o padrão exato do cron de retenção) sem arrastar
--     a coluna phone no meio.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE INDEX IF NOT EXISTS profiles_org_id_idx
  ON public.profiles(org_id);

CREATE INDEX IF NOT EXISTS email_tracking_links_org_id_idx
  ON public.email_tracking_links(org_id);

CREATE INDEX IF NOT EXISTS whatsapp_messages_org_sent_idx
  ON public.whatsapp_messages(org_id, sent_at);

-- Defesa em profundidade: garante no banco o que a aplicação já impõe desde
-- o commit 35820a4 — um número só pode estar 'connected' numa instância por
-- vez, em qualquer org (checado: 0 duplicatas em produção antes deste índice).
CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_instances_connected_phone_uniq
  ON public.whatsapp_instances(phone_number)
  WHERE status = 'connected' AND phone_number IS NOT NULL;
