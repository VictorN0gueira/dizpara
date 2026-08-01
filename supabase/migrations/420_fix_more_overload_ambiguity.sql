-- Continuação da varredura do incidente de 2026-08-01 (migrations 418/419):
-- o usuário pediu para verificar TODAS as funções do sistema pelo mesmo
-- padrão de bug (sobrecarga acumulada sem dropar a versão anterior).
-- Auditoria em pg_proc encontrou mais 2 casos reais:
--
-- 1. record_terms_acceptance: migration 339 criou a versão de 5 params
--    (p_version, p_context, p_ip, p_user_agent, p_user_id); migration
--    348/349 adicionou p_instance_id (Modo Livre WhatsApp) criando uma 6ª
--    sobrecarga SEM dropar a de 5 — accept-invite/index.ts:209 chama com
--    exatamente os 5 params antigos (todos também presentes na versão de
--    6) e bate em PGRST203 AO VIVO, confirmado por chamada HTTP real
--    (status 300, "Could not choose the best candidate function"). Isso
--    quebra o aceite de convite de equipe (accept-invite) — qualquer novo
--    membro convidado que aceita o convite falha ao registrar o aceite dos
--    termos (accept-invite não bloqueia a criação da conta por isso, mas o
--    TermsGate cobraria de novo no primeiro login, e o log de auditoria de
--    consentimento LGPD nunca é criado). record-terms-acceptance/index.ts
--    (o gate normal de login) usa p_instance_id sempre, então SÓ bate na
--    versão de 6 e não é afetado por esta ambiguidade.
--
-- 2. get_analytics_kpis: migration 173 criou a versão de 3 params
--    (p_start, p_end, p_user_id); migration 180 adicionou p_prev_start/
--    p_prev_end criando uma 5ª sobrecarga SEM dropar a de 3. O único
--    caller real (AnalyticsTab.tsx) sempre passa os 5 params, então hoje
--    não bate em ambiguidade na prática — mas a sobrecarga de 3 é dead
--    code que deixa a armadilha viva pra qualquer chamada futura com só 3
--    params. Removida preventivamente.

DROP FUNCTION IF EXISTS public.record_terms_acceptance(text, text, text, text, uuid);
DROP FUNCTION IF EXISTS public.get_analytics_kpis(timestamptz, timestamptz, uuid);
