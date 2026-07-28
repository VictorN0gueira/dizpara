-- Fase 3.1 da auditoria completa (2026-07-28): data_subject_requests não
-- tinha nenhum campo pra registrar O QUE aconteceu quando o link de
-- confirmação era processado — só existia `processed`/`processed_at`
-- (booleano cego). Se a exclusão falhasse (como falhava sempre, por causa
-- dos nomes de coluna errados corrigidos nas migrations 316/317), o registro
-- ficava com `processed = false` para sempre, sem nenhum rastro do erro —
-- indistinguível de "usuário nunca clicou no link".
ALTER TABLE public.data_subject_requests
  ADD COLUMN IF NOT EXISTS leads_erased_count integer,
  ADD COLUMN IF NOT EXISTS error text;
