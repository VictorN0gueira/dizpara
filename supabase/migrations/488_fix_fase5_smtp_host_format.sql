-- Migration 488 — achado pendente da Fase 5 (Conexões) da mega-auditoria
-- "de cabo a rabo": email_configs.smtp_host não tinha validação de formato
-- em nenhuma camada (nem Zod no frontend, nem CHECK no banco) — só a
-- checagem de SSRF em tempo de envio (já fechada na Fase 5 original)
-- protegia contra host malicioso; um host malformado (não-hostname/IP)
-- simplesmente falhava depois, sem feedback claro. Confirmado ao vivo antes
-- de aplicar: a única linha existente (smtp.hostinger.com) já é válida.
ALTER TABLE public.email_configs
  ADD CONSTRAINT email_configs_smtp_host_format_check
  CHECK (
    smtp_host ~ '^(([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+|(\d{1,3}\.){3}\d{1,3})$'
  );
