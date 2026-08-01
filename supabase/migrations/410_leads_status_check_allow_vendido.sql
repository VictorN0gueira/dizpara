-- Ultimate Code Review — Fase 23.7 (raiz real, achada na verificação ao vivo).
--
-- O CHECK constraint leads_status_check nunca permitiu 'vendido' — só
-- novo/em_contato/qualificado/descartado. Mas 'vendido' é tratado como
-- status legítimo em vários pontos do produto: flow-processor.VALID_LEAD_STATUSES
-- (index.ts:55), o funil de conversão do Dashboard (ConversionFunnel.tsx,
-- que renderiza um estágio "Vendido" com cor própria) e o construtor de
-- fluxos (flow-editor/types.ts, action change_status → vendido). Como todo
-- `.update()` deste projeto descarta o `error` de retorno (padrão repetido
-- em toda a auditoria), qualquer tentativa de marcar um lead como vendido —
-- por automação (achado 23.7 original) ou por qualquer chamada futura —
-- sempre falhou em silêncio com 23514: nenhum lead nunca chegou a
-- status='vendido' desde que o produto existe (confirmado ao vivo:
-- 0 leads com esse status hoje). O funil "Vendido" no Dashboard está
-- estruturalmente vazio pra sempre até este fix.
--
-- Sem risco de dado: constraint só amplia (não remove nenhum valor
-- existente), 0 linhas afetadas por esta migration.

ALTER TABLE public.leads DROP CONSTRAINT leads_status_check;
ALTER TABLE public.leads ADD CONSTRAINT leads_status_check
  CHECK (status = ANY (ARRAY['novo'::text, 'em_contato'::text, 'qualificado'::text, 'descartado'::text, 'vendido'::text]));
