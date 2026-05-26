-- Índice único parcial para dedup atômico de mensagens WhatsApp.
-- Garante que a Evolution API não processe o mesmo messageId duas vezes,
-- mesmo em retentativas concorrentes (SELECT + INSERT → INSERT ON CONFLICT).
-- Partial index (WHERE external_id IS NOT NULL) para não bloquear mensagens
-- sem external_id (mensagens internas, notas, etc.).
CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_messages_org_external_id_uniq
  ON whatsapp_messages (org_id, external_id)
  WHERE external_id IS NOT NULL;
