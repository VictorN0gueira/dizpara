-- Migration 545 — índice parcial faltando pra get_org_service_message_usage()
-- (migrations 539/541). Achado numa revisão de performance (2026-09-30, foco
-- em banco, depois de rodadas anteriores de segurança/lógica de negócio).
--
-- get_org_service_message_usage() roda a cada abertura/refresh da tela de
-- Conexões (Connections.tsx, staleTime 60s, sem polling automático -- mas
-- SEM cache compartilhado entre orgs) pra TODA org com conexão WhatsApp
-- oficial (meta_official), filtrando:
--   wm.instance_id = wi.id AND wm.direction = 'outbound' AND wm.variant = 'free'
--   AND wm.sent_at >= date_trunc('month', now())
-- contra public.whatsapp_messages -- a tabela de histórico de TODAS as
-- mensagens do sistema (todos os canais, todas as orgs), com crescimento
-- ilimitado por natureza.
--
-- Confirmado ao vivo via EXPLAIN ANALYZE (SSH, banco de produção,
-- 2026-09-30): sem este índice, o plano faz Seq Scan completo em
-- whatsapp_messages dentro do Nested Loop Left Join (join condition
-- wm.instance_id = wi.id vira um Join Filter aplicado linha a linha depois
-- do scan sequencial -- "Rows Removed by Filter: 410", ou seja, a tabela
-- inteira). Com só 410 linhas hoje (pré-lançamento, zero compra real) o
-- custo é desprezível (<1ms), mas whatsapp_messages é justamente a tabela
-- que mais cresce no sistema conforme o produto ganha tração -- um seq scan
-- aqui degrada visivelmente (HIGH) assim que a tabela passar de
-- dezenas/centenas de milhares de linhas, porque RODA PRA CADA ORG que abrir
-- a tela, não é uma query administrativa rara.
--
-- Índice PARCIAL (não um índice genérico (instance_id, direction, variant,
-- sent_at)): variant só é preenchida (migration 538) pra outbound via
-- meta_official, então WHERE direction='outbound' AND variant='free' já
-- filtra pra um subconjunto pequeno da tabela inteira (mensagens de serviço
-- Meta, não todo o histórico Evolution+template+inbound) -- índice menor,
-- mais rápido de manter, e cobre exatamente o predicado da query (nenhuma
-- condição desperdiçada). sent_at incluído como 2ª coluna cobre a condição
-- de range (>= date_trunc('month', now())) sem precisar de lookup na heap
-- pra esse filtro -- confirmado Index Only Scan no dry-run.
--
-- Dry-run feito em produção via BEGIN;/ANALYZE;/EXPLAIN;/ROLLBACK; (não
-- aplicado de verdade por esta migration ainda -- ver relatório da revisão).
-- Resultado do dry-run: custo da query interna caiu de 27.32 (Seq Scan,
-- cost total) pra 8.09 (Index Only Scan), plano mudou de Seq Scan pra Index
-- Scan/Index Only Scan usando o índice novo, tamanho do índice 8192 bytes
-- (1 página, volume atual).
--
-- CREATE INDEX simples (não CONCURRENTLY): consistente com o padrão já usado
-- em todas as migrations deste projeto (nenhuma usa CONCURRENTLY até hoje) e
-- seguro no volume atual (410 linhas, lock de escrita ínfimo). Se este
-- arquivo for aplicado muito depois de escrito e a tabela já tiver crescido
-- bastante, considerar rodar CREATE INDEX CONCURRENTLY manualmente em vez
-- deste arquivo (fora de uma transação) pra não bloquear INSERTs em
-- whatsapp_messages durante a construção do índice.
CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_instance_free_sent
  ON public.whatsapp_messages (instance_id, sent_at)
  WHERE direction = 'outbound' AND variant = 'free';

COMMENT ON INDEX public.idx_whatsapp_messages_instance_free_sent IS
  'Cobre o filtro de get_org_service_message_usage() (migrations 539/541) -- instance_id + sent_at, parcial em direction=outbound/variant=free (único cenário em que variant é preenchida, migration 538). Sem este índice a query faz Seq Scan completo em whatsapp_messages a cada abertura da tela de Conexões, pra toda org com conexão meta_official (achado em revisão de performance 2026-09-30).';
