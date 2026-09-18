-- Migration 517 — PIN de 2FA do /register da Meta (WhatsApp API Oficial,
-- Fase 1). Achado na revisão de segurança do commit 2ba149a
-- (meta-embedded-signup-callback): generatePin() rodava incondicionalmente
-- antes de todo /register, mesmo em reconexão. A Meta associa o PIN ao
-- phone_number_id no primeiro /register -- reenviar um PIN novo aleatório
-- numa reconexão tende a falhar (a Meta não devolve o PIN de volta depois de
-- definido), e sem persistir isso o sistema não tem como recuperar. Sem
-- procedimento de recuperação, isso travaria a reconexão de um número já
-- registrado.
--
-- Não é Vault-worthy: é um PIN de 6 dígitos usado só na chamada /register,
-- não um bearer token -- sensibilidade bem menor que meta_access_token
-- (migration 515, que já vai pro Vault). Coluna simples basta.
ALTER TABLE public.whatsapp_instances
  ADD COLUMN meta_register_pin text;

COMMENT ON COLUMN public.whatsapp_instances.meta_register_pin IS
  'PIN de 6 digitos usado no POST /{phone_number_id}/register da Meta -- precisa ser reenviado identico em toda chamada subsequente pro mesmo numero (a Meta associa o PIN ao phone_number_id no primeiro registro). Gerado uma vez e reusado em reconexoes.';
