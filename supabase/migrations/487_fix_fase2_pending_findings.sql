-- Migration 487 — fecha 2 achados pendentes da Fase 2 (admin-actions) da
-- mega-auditoria "de cabo a rabo" (2026-09-04), que o usuário pediu pra
-- resolver depois de a mega-auditoria original ter fechado.

-- ── 1) Índice único parcial pro invariante "1 dono por org" ────────────────
-- Antes só era garantido por checagem de aplicação (update_member_permissions,
-- updateUserProfile em admin-actions, etc.) — sem trava real no banco, uma
-- corrida de 2 requisições concorrentes promovendo 2 membros diferentes a
-- 'owner' quase ao mesmo tempo podia deixar uma org com 2 donos (TOCTOU).
-- Confirmado ao vivo antes de aplicar: 0 orgs violam o invariante hoje.
CREATE UNIQUE INDEX IF NOT EXISTS profiles_one_owner_per_org
  ON public.profiles (org_id)
  WHERE role = 'owner';

-- ── 2) Novo pause_reason 'wa_disconnected' ──────────────────────────────────
-- disconnectWaInstances (admin-actions) agora pausa campanhas 'enviando'/
-- 'agendada' antes de desconectar, mesmo padrão de suspendOrg/deleteOrg —
-- precisa de um motivo próprio (não reusar 'org_suspended', que tem
-- semântica diferente e pode confundir rotinas de auto-resume que tratam
-- pause_reason por valor específico).
ALTER TABLE public.campaigns DROP CONSTRAINT IF EXISTS campaigns_pause_reason_check;
ALTER TABLE public.campaigns ADD CONSTRAINT campaigns_pause_reason_check
  CHECK (pause_reason IS NULL OR pause_reason = ANY (ARRAY[
    'user'::text, 'daily_limit'::text, 'rate_limit'::text, 'error'::text,
    'no_engagement'::text, 'org_suspended'::text, 'wa_disconnected'::text
  ]));
