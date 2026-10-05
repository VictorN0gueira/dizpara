-- 599: retenção do resumo da org excluída passa de 5 para 3 anos (decisão do dono em 2026-10-05, junto com a nova versão
-- dos Termos/Política: '2026-10b-accept').
--
-- Por quê 3 anos: o resumo existe para o exercício regular de direitos (LGPD art. 7º VI) e a prevenção a fraude/abuso
-- (art. 7º IX) quando uma org suspensa manualmente por abuso é excluída pelo próprio dono. 3 anos coincide com a
-- prescrição da pretensão de reparação civil (CC art. 206, §3º, V) e respeita a minimização (art. 6º, III): 5 anos só
-- ajudaria em cobrança de dívida líquida, que não é o caso de uso. O prazo é decisão JURÍDICA do controlador e pode ser
-- trocado de novo por uma migration como esta (só o DEFAULT e as linhas existentes).
--
-- O que muda:
--   1) o DEFAULT de `retain_until` (aplicado pelo INSERT de `_snapshot_org_before_deletion`, que não informa a coluna);
--   2) as linhas JÁ gravadas sob o prazo antigo: `retain_until` nunca passa de `deleted_at + 3 anos` (LEAST: nunca
--      ALONGA um prazo). Hoje a tabela tem 0 linhas; a regra existe para que a Política ("3 anos") seja verdadeira
--      para qualquer resumo, não só para os futuros;
--   3) o COMMENT da tabela.
-- O cron mensal `cleanup-org-deletion-snapshots` (DELETE ... WHERE retain_until < now()) não muda. Idempotente.

ALTER TABLE public.org_deletion_snapshots
  ALTER COLUMN retain_until SET DEFAULT (now() + interval '3 years');

UPDATE public.org_deletion_snapshots
   SET retain_until = LEAST(retain_until, deleted_at + interval '3 years')
 WHERE retain_until > deleted_at + interval '3 years';

COMMENT ON TABLE public.org_deletion_snapshots IS
  'Resumo minimo de uma org suspensa MANUALMENTE (abuso) que foi excluida pelo proprio dono. Escrita so por _snapshot_org_before_deletion; leitura so por admin de plataforma; retencao de 3 anos (retain_until, migration 599) e purga mensal.';

DO $verify$
BEGIN
  IF (SELECT column_default FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'org_deletion_snapshots' AND column_name = 'retain_until')
     NOT LIKE '%3 years%' THEN
    RAISE EXCEPTION 'retencao 599: default de retain_until nao ficou em 3 anos';
  END IF;
  IF EXISTS (SELECT 1 FROM public.org_deletion_snapshots WHERE retain_until > deleted_at + interval '3 years') THEN
    RAISE EXCEPTION 'retencao 599: ainda ha resumo com retencao acima de 3 anos';
  END IF;
  -- Nada de permissao mudou: so admin de plataforma le; ninguem escreve fora do helper SECURITY DEFINER.
  IF has_table_privilege('anon', 'public.org_deletion_snapshots', 'SELECT')
     OR has_table_privilege('authenticated', 'public.org_deletion_snapshots', 'INSERT')
     OR has_table_privilege('authenticated', 'public.org_deletion_snapshots', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.org_deletion_snapshots', 'DELETE') THEN
    RAISE EXCEPTION 'retencao 599: privilegios da tabela de resumos ficaram abertos';
  END IF;
END
$verify$;
