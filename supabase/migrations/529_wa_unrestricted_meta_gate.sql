-- 529_wa_unrestricted_meta_gate.sql
--
-- Achado LOW (auditoria 2026-09-22, "chip Meta + Modo Livre: teto do tier só
-- parcialmente aplicado"): o canal oficial da Meta (Cloud API via Embedded
-- Signup) nunca teve o conceito de "aquecimento de WhatsApp Web/Baileys" que
-- o perfil de risco 'livre' (Modo Livre) desliga -- o teto de volume dele é
-- imposto pela própria Meta via messaging_limit_tier (getTierDailyCap em
-- send-whatsapp/index.ts), não por warm-up local.
--
-- send-whatsapp/index.ts já prioriza corretamente o teto do tier sobre
-- unrestricted(inst) no VALOR do limite (skipWarmupForMeta -- ver
-- jitteredMaxPerDay/jitteredInstMaxPerDay). O bug real estava num GATE
-- diferente: o código que dispara pausa/notificação/redistribuição quando o
-- teto é atingido (instanceCapHit no modo legado, instCapHit no modo
-- multi-instância) começa com `!unrestricted &&` / `!unrestrictedInst &&` --
-- se um chip Meta estivesse em risk_profile='livre', esse gate nunca
-- dispararia mesmo com o teto do tier já batido "por baixo" (a reserva via
-- claim_campaign_recipients/instDailyLimit já limita corretamente quantas
-- linhas são reivindicadas). Resultado: leads reservados pro chip ficam
-- presos sem processar até o dia seguinte, sem pausar a instância nem
-- avisar ninguém.
--
-- Duas correções possíveis: (a) bloquear a combinação na origem (nunca
-- deixar um chip meta_official entrar em Modo Livre), ou (b) trocar a
-- condição do gate em CADA um dos pontos onde ela aparece (send-whatsapp
-- modo legado, modo multi-instância, e possivelmente whatsapp-send-guard.ts)
-- para `(!unrestricted || skipWarmupForMeta) && ...`, espelhando a mesma
-- precedência que jitteredMaxPerDay já usa.
--
-- Escolhida (a): mais simples e evita ter 2 pontos de lógica (o VALOR do
-- limite e o GATE de sinalização) precisando ficar sincronizados pra sempre
-- -- exatamente a classe de risco que o CLAUDE.md deste projeto documenta
-- repetidamente (ex.: lost-update replicado em motores irmãos, error_kind
-- espelhado em 3 lugares). Bloquear na origem também é semanticamente mais
-- correto: "desligar aquecimento Baileys" não faz sentido num canal que
-- nunca teve aquecimento Baileys.
--
-- Investigação confirmou que o FRONTEND já não oferece essa combinação:
-- - src/features/settings/Connections.tsx só renderiza <InstanceHealthBadge>
--   (o único caminho de UI que abre o painel com o seletor de perfil e o
--   fluxo de aceite de termo do Modo Livre) quando
--   `inst.status === 'connected' && inst.provider === 'evolution'` -- um
--   chip meta_official nunca chega nem a mostrar o botão.
-- - supabase/functions/admin-actions/index.ts (RPC set_wa_risk_profile,
--   usada pelo painel de superadmin em AdminOrgDetail.tsx) rejeita
--   explicitamente qualquer valor != conservador/equilibrado/agressivo --
--   o superadmin não consegue ATIVAR 'livre' por ali (só revogar de volta).
--
-- O gap real que sobrava era só o caminho de escrita direta via API (PATCH
-- no PostgREST em whatsapp_instances, ou chamar record-terms-acceptance
-- diretamente com context='wa_unrestricted' pra um instance_id meta_official
-- e depois fazer o UPDATE) -- nenhum dos dois checa provider hoje. Mesma
-- classe de achado que motivou prevent_whatsapp_instance_sensitive_update
-- (migration 519): a UI é conveniência, não segurança; falta o mesmo guard
-- no trigger que já existe pra Modo Livre (enforce_wa_unrestricted_mode_gate,
-- migration 348).
--
-- CREATE OR REPLACE colado a partir da ÚNICA definição desta função em todo
-- o histórico de migrations (348_wa_risk_profile.sql -- grep confirmou
-- nenhuma reescrita posterior) -- ver CLAUDE.md sobre o risco de perder
-- lógica de uma versão anterior ao reescrever com CREATE OR REPLACE.
--
-- Não-destrutivo: só bloqueia a TRANSIÇÃO pra 'livre' daqui pra frente (INSERT
-- ou UPDATE que muda o valor) -- uma linha que já estivesse com
-- risk_profile='livre' antes desta migration não é tocada (a condição
-- `OLD.risk_profile IS DISTINCT FROM 'livre'` já fazia isso desde a 348, e
-- continua valendo). Nenhuma migration de dados foi escrita aqui porque não
-- foi possível confirmar via SSH, a partir deste worktree isolado, se já
-- existem instâncias meta_official com risk_profile='livre' em produção
-- (Acessos/ é gitignored e não existe neste worktree) -- ver relatório do
-- agente que escreveu esta migration para o pedido explícito de checagem
-- manual antes de aplicar.

BEGIN;

CREATE OR REPLACE FUNCTION public.enforce_wa_unrestricted_mode_gate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_latest_context text;
  v_latest_version text;
BEGIN
  IF NEW.risk_profile = 'livre' AND (TG_OP = 'INSERT' OR OLD.risk_profile IS DISTINCT FROM 'livre') THEN
    -- Novo guard (migration 529): canal oficial da Meta nunca pode entrar em
    -- Modo Livre -- ver comentário completo no cabeçalho desta migration.
    -- Incondicional (nem aceite de termo salva): a combinação não faz
    -- sentido, então nem tentamos decidir se o termo está "vigente" pra ela.
    IF NEW.provider = 'meta_official' THEN
      RAISE EXCEPTION 'Modo Livre não se aplica ao canal oficial da Meta -- o teto de volume já é imposto pelo tier de mensagens da própria Cloud API, não por aquecimento de WhatsApp Web' USING ERRCODE = 'invalid_parameter_value';
    END IF;

    SELECT context, terms_version INTO v_latest_context, v_latest_version
    FROM public.terms_acceptances
    WHERE instance_id = NEW.id
      AND context IN ('wa_unrestricted', 'wa_unrestricted_revoked')
    ORDER BY seq DESC
    LIMIT 1;

    IF v_latest_context IS DISTINCT FROM 'wa_unrestricted'
       OR v_latest_version IS DISTINCT FROM public.current_unrestricted_term_version() THEN
      RAISE EXCEPTION 'Modo Livre exige aceite registrado do termo vigente para esta instância' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

COMMIT;
