-- Migration 052: Expande event_type e action_type dos gatilhos de automação

-- ── Novos event_types ─────────────────────────────────────────────────────────
-- form_submitted: quando alguém preenche um formulário público de captura
-- tag_added: quando uma tag é adicionada ao lead (ex: por outro gatilho add_tag)
ALTER TABLE public.triggers DROP CONSTRAINT IF EXISTS triggers_event_type_check;
ALTER TABLE public.triggers ADD CONSTRAINT triggers_event_type_check
  CHECK (event_type IN (
    'lead_created',
    'lead_status_changed',
    'scheduled',
    'message_received',
    'form_submitted',
    'tag_added'
  ));

-- ── Novos action_types ────────────────────────────────────────────────────────
-- remove_tag:      remove tag específica do lead
-- add_note:        acrescenta nota automática no campo de notas do lead
-- send_webhook:    faz POST para URL externa (Zapier, n8n, etc.)
-- assign_to_group: adiciona lead a um grupo (lead_group_members)
-- update_score:    define ou incrementa o lead_score (0–100)
ALTER TABLE public.triggers DROP CONSTRAINT IF EXISTS triggers_action_type_check;
ALTER TABLE public.triggers ADD CONSTRAINT triggers_action_type_check
  CHECK (action_type IN (
    'send_whatsapp',
    'send_email',
    'add_tag',
    'change_status',
    'remove_tag',
    'add_note',
    'send_webhook',
    'assign_to_group',
    'update_score'
  ));
