-- Fase 9 da auditoria completa (2026-07-30, continuação): enforce_smart_list_plan
-- (migration 166) só disparava em BEFORE INSERT. Uma org rebaixada pro plano
-- básico (que não inclui Smart Lists) mantinha edição livre de qualquer
-- Smart List criada antes do downgrade — só INSERT era bloqueado, UPDATE não.
-- Mesma função (check_smart_list_plan_limit), só estende o disparo pra
-- também cobrir UPDATE.

DROP TRIGGER IF EXISTS enforce_smart_list_plan ON public.smart_lists;
CREATE TRIGGER enforce_smart_list_plan
  BEFORE INSERT OR UPDATE ON public.smart_lists
  FOR EACH ROW EXECUTE FUNCTION public.check_smart_list_plan_limit();
