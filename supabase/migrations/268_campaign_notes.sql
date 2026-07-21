-- Campo de anotação livre por campanha — permite ao usuário registrar
-- aprendizados pós-campanha ("lista antiga, resposta baixa por isso").
-- Sem RLS nova: a policy de UPDATE em campaigns já existente (mesma usada
-- por pausar/retomar/reiniciar) cobre a escrita, já org-scoped.

ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS notes text;
