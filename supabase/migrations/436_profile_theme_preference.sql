-- ─────────────────────────────────────────────────────────────────────────────
-- 436: Preferência de tema (claro/escuro) por usuário
--
-- Cada usuário tem sua própria escolha, independente dos outros membros da
-- mesma org (não é uma configuração de org). NULL = a pessoa nunca escolheu
-- manualmente ainda — nesse caso o frontend segue prefers-color-scheme do
-- sistema.
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE public.profiles
  ADD COLUMN theme_preference text NULL
  CHECK (theme_preference IN ('light', 'dark'));
