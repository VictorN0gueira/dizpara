-- Fase 14 da auditoria completa (2026-08-01), achado 14.3 (decisão do
-- usuário: foto sob demanda — só baixa quando o lead é aceito/capturado de
-- verdade). No modo Radar, collect-leads passa a gravar apenas a referência
-- crua da foto do Google (photo_reference) em vez de já baixar e subir pro
-- Storage — isso só acontece quando o cliente aceita a oportunidade
-- (resolve-lead-photos), evitando pagar a Photo API e ocupar Storage por
-- oportunidades que nunca serão aceitas (a maioria, no Radar).

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS photo_reference text;
