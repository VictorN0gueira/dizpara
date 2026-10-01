-- Migration 546: Pipeline stages dinâmicos — schema (âncoras de sistema + customizados)
--
-- Contexto: pipeline_stages hoje é só display (label/cor/posição) para 4
-- estágios FIXOS, com seu próprio CHECK restringindo a esses 4 valores
-- (064_rename_convertido_to_qualificado.sql:60-62). O usuário só podia
-- renomear/recolorir, nunca criar colunas novas. Esta migration transforma
-- pipeline_stages na fonte real de estágios válidos por org: mantém os
-- estágios de SISTEMA (novo/em_contato/qualificado/descartado/vendido) com
-- o significado fixo que automações/campanhas/IA já dependem, e permite N
-- estágios CUSTOMIZADOS adicionais por org, sem remover nada que já funciona.
--
-- `em_contato` continua estágio de sistema (não deletável) porque é um
-- contrato de automação hardcoded fora do controle do usuário: campanhas
-- promovem o lead pra 'em_contato' ao enviar (send-email/index.ts,
-- send-whatsapp/index.ts), engajamento só age em 'em_contato' (track/index.ts),
-- e há crons de auto-descarte filtrando por esse status. Tornar isso
-- deletável deixaria leads órfãos na 1ª campanha enviada depois do delete.
--
-- NÃO semeia 'vendido' automaticamente: 0 leads usam esse status hoje
-- (migration 410) e nenhum caminho do código escreve nele ainda — criar a
-- coluna "Vendido" pra todas as orgs geraria uma coluna vazia surpresa no
-- Kanban. Fica disponível como estágio de sistema sob demanda (a UI oferece
-- "Ativar coluna Vendido", que insere essa linha pontualmente quando pedido).

ALTER TABLE public.pipeline_stages
  ADD COLUMN IF NOT EXISTS is_system BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS kind TEXT,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

ALTER TABLE public.pipeline_stages
  DROP CONSTRAINT IF EXISTS pipeline_stages_kind_check;
ALTER TABLE public.pipeline_stages
  ADD CONSTRAINT pipeline_stages_kind_check
    CHECK (kind IS NULL OR kind IN ('entrada', 'em_andamento', 'ganho', 'perda'));

-- Marca os estágios hoje existentes como sistema, com o "kind" semântico que
-- o resto do produto já assume implicitamente (novo=entrada,
-- em_contato=em_andamento, qualificado/vendido=ganho, descartado=perda).
-- 'vendido' é incluído aqui só para o caso de já existir linha (org que
-- tenha ativado manualmente) — não é semeado por esta migration.
UPDATE public.pipeline_stages SET is_system = true, kind = CASE status
  WHEN 'novo' THEN 'entrada'
  WHEN 'em_contato' THEN 'em_andamento'
  WHEN 'qualificado' THEN 'ganho'
  WHEN 'vendido' THEN 'ganho'
  WHEN 'descartado' THEN 'perda'
  ELSE kind
END
WHERE status IN ('novo', 'em_contato', 'qualificado', 'descartado', 'vendido');

-- Backfill defensivo: orgs criadas antes da 058 (ou que por qualquer motivo
-- não têm as 4 linhas) ganham o set padrão agora. Sem isso, uma org legada
-- sem linha 'novo' continuaria funcionando (o allowlist de sistema da
-- próxima migration não exige linha física para as âncoras), mas ficaria
-- inconsistente com o resto — toda org passa a ter as 4 linhas físicas.
INSERT INTO public.pipeline_stages (org_id, status, label, color, position, is_system, kind)
SELECT o.id, v.status, v.label, v.color, v.position, true, v.kind
FROM public.organizations o
CROSS JOIN (VALUES
  ('novo',        'Novo',        '#09C0E0', 0, 'entrada'),
  ('em_contato',  'Em Contato',  '#008BFE', 1, 'em_andamento'),
  ('qualificado', 'Qualificado', '#22c55e', 2, 'ganho'),
  ('descartado',  'Descartado',  '#a1a1aa', 3, 'perda')
) AS v(status, label, color, position, kind)
ON CONFLICT (org_id, status) DO NOTHING;

-- Normaliza position pra garantir ordenação estável mesmo em linhas antigas
-- que porventura tenham sido salvas com valores repetidos.
UPDATE public.pipeline_stages p SET position = sub.rn
FROM (
  SELECT org_id, status, ROW_NUMBER() OVER (PARTITION BY org_id ORDER BY position, status) - 1 AS rn
  FROM public.pipeline_stages
) sub
WHERE p.org_id = sub.org_id AND p.status = sub.status AND p.position IS DISTINCT FROM sub.rn;

-- Relaxa o CHECK de pipeline_stages.status: deixa de travar nos 4 valores
-- fixos (bloquearia qualquer INSERT de estágio customizado) e passa a só
-- validar formato (slug minúsculo, sem espaço/acento, até 40 chars) --
-- suficiente pra barrar lixo, sem reintroduzir lista fechada.
ALTER TABLE public.pipeline_stages DROP CONSTRAINT IF EXISTS pipeline_stages_status_check;
ALTER TABLE public.pipeline_stages ADD CONSTRAINT pipeline_stages_status_check
  CHECK (status ~ '^[a-z0-9_]{1,40}$');

-- Gera slug opaco pra estágio customizado (status vazio/nulo no INSERT).
-- Evita slugify(label): renomear o label NUNCA pode trocar o valor gravado
-- em leads.status (quebraria todo lead já naquele estágio), e slugify sofre
-- com acentuação/colisão em PT-BR ("Contato"/"Contato " colidiriam).
CREATE OR REPLACE FUNCTION public.generate_pipeline_stage_slug()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  candidate TEXT;
  attempts INT := 0;
BEGIN
  IF NEW.status IS NOT NULL AND NEW.status <> '' THEN
    RETURN NEW;
  END IF;
  LOOP
    candidate := 'custom_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.pipeline_stages WHERE org_id = NEW.org_id AND status = candidate
    );
    attempts := attempts + 1;
    IF attempts > 20 THEN
      RAISE EXCEPTION 'não foi possível gerar slug único para novo estágio de pipeline';
    END IF;
  END LOOP;
  NEW.status := candidate;
  NEW.is_system := false;
  IF NEW.kind IS NULL THEN
    NEW.kind := 'em_andamento';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS generate_pipeline_stage_slug_trigger ON public.pipeline_stages;
CREATE TRIGGER generate_pipeline_stage_slug_trigger
  BEFORE INSERT ON public.pipeline_stages
  FOR EACH ROW EXECUTE FUNCTION public.generate_pipeline_stage_slug();

-- Blindagem no banco (CLAUDE.md: "UI é conveniência, não segurança"):
-- nenhuma linha de sistema pode ser excluída nem ter seu `status` trocado --
-- esse valor é o que leads/automações/IA já referenciam por string fixa.
-- Label/cor/posição de estágios de sistema continuam editáveis livremente.
--
-- Achado HIGH de revisão de segurança (2026-10-01, antes de qualquer deploy
-- desta migration): a versão original só bloqueava mudança em `status`,
-- nunca em `is_system` em si -- como a RLS de UPDATE (migration 143) não
-- restringe por coluna, um admin/owner podia fazer
-- `UPDATE ... SET is_system = false` (passa, pois status não mudou) e depois
-- excluir a âncora normalmente (o RPC delete_pipeline_stage lê o MESMO flag
-- manipulável). Agora qualquer UPDATE que mude `is_system` OU `status` numa
-- linha hoje is_system=true é bloqueado.
CREATE OR REPLACE FUNCTION public.protect_system_pipeline_stage()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.is_system THEN
      RAISE EXCEPTION 'estágio de sistema "%" não pode ser excluído', OLD.status
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.is_system
     AND (NEW.status <> OLD.status OR NEW.is_system IS DISTINCT FROM OLD.is_system) THEN
    RAISE EXCEPTION 'o estágio de sistema "%" não pode ter seu identificador ou flag de sistema alterados', OLD.status
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

-- Achado MEDIUM de revisão de segurança: nada impedia um INSERT direto com
-- `status` E `is_system=true` arbitrários definidos pelo cliente (o próprio
-- fluxo legítimo de "Ativar coluna Vendido" já demonstra esse padrão) --
-- isso contornava o teto de estágios (nunca conta is_system) e ficava
-- indeletável pra sempre pelo RPC de exclusão (que rejeita qualquer
-- is_system=true). Restringe is_system=true aos 5 slugs de sistema conhecidos.
ALTER TABLE public.pipeline_stages DROP CONSTRAINT IF EXISTS pipeline_stages_is_system_known_slugs;
ALTER TABLE public.pipeline_stages ADD CONSTRAINT pipeline_stages_is_system_known_slugs
  CHECK (NOT is_system OR status IN ('novo', 'em_contato', 'qualificado', 'descartado', 'vendido'));

DROP TRIGGER IF EXISTS protect_system_pipeline_stage_trigger ON public.pipeline_stages;
CREATE TRIGGER protect_system_pipeline_stage_trigger
  BEFORE UPDATE OR DELETE ON public.pipeline_stages
  FOR EACH ROW EXECUTE FUNCTION public.protect_system_pipeline_stage();

-- Seed de orgs novas: colada a versão viva da migration 064 (4 âncoras,
-- sem 'vendido') + is_system/kind. Ler a definição viva antes de reescrever
-- evitou repetir o erro já documentado no CLAUDE.md de "lógica perdida em
-- CREATE OR REPLACE FUNCTION".
CREATE OR REPLACE FUNCTION public.insert_default_pipeline_stages()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO pipeline_stages (org_id, status, label, color, position, is_system, kind) VALUES
    (NEW.id, 'novo',        'Novo',        '#09C0E0', 0, true, 'entrada'),
    (NEW.id, 'em_contato',  'Em Contato',  '#008BFE', 1, true, 'em_andamento'),
    (NEW.id, 'qualificado', 'Qualificado', '#22c55e', 2, true, 'ganho'),
    (NEW.id, 'descartado',  'Descartado',  '#a1a1aa', 3, true, 'perda')
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;
