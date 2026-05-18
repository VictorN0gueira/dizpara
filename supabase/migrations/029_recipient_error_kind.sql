-- Categoriza o erro de cada destinatario que falhou.
-- error_msg ja tinha a mensagem; agora separamos a categoria pra UI
-- mostrar icone + permitir agrupar ("3 numeros invalidos, 1 instancia
-- desconectada, etc"). Valores nullable (compatibilidade com falhas antigas).

alter table public.campaign_recipients
  add column if not exists error_kind text;

comment on column public.campaign_recipients.error_kind is
  'Categoria do erro quando status=falhou (ver _shared/send-errors.ts):
   WhatsApp: invalid_number | invalid_format | instance_disconnected |
             instance_unauthorized | rate_limited | server_error | network |
             missing_phone | unknown
   Email:    recipient_invalid | recipient_inexistent | recipient_blocked |
             auth_failure | rate_limited | quota_exceeded | connection |
             tls_error | relay_denied | missing_email | unknown';
