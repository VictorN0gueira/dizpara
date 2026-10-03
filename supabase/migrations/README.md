# Migrations

Mais de 580 arquivos, `NNN_descricao_snake_case.sql`, numeração sequencial a partir da última existente (`ls supabase/migrations | sort -V | tail -3`). Sem índice exaustivo aqui — a lista real está no diretório; cada arquivo é auto-documentado (ver convenção abaixo).

## Convenção

Toda migration relevante abre com um bloco de comentário explicando **causa raiz** e **fix**, não só "o que" — no mesmo espírito de `docs/CONTRIBUTING.md`. Exemplo real (`455_fix_seed_triggers_plan_limit_signup_outage.sql`):

```sql
-- 455: CRÍTICO — corrige apagão de cadastro (signup e admin-actions falhando
-- com "Database error creating new user")
--
-- CAUSA RAIZ (confirmada ao vivo via POST direto em /auth/v1/signup):
--   {"code":"23514","hint":"plan_limit_exceeded:triggers"}
-- ...
-- FIX: gatilhos semeados no onboarding não devem contar pro limite de
-- gatilhos CRIADOS PELO USUÁRIO...
```

Cross-referencie migrations relacionadas por número (`"a migration 417 (2026-08-01) adicionou..."`) e código do frontend por `arquivo.tsx:linha` quando a mudança de banco depende de/afeta comportamento de UI.

## Aplicando uma migration nova

Sem pipeline `supabase db push` conectado a este servidor — processo manual, documentado em [docs/runbooks/deploy-backend-vps.md](../../docs/runbooks/deploy-backend-vps.md): dry-run em transação `BEGIN;`/`ROLLBACK;` via SSH, depois aplicação real.

Bootstrap de uma instância nova (todas as migrations em sequência): [docs/INSTALACAO.md](../../docs/INSTALACAO.md#2-as-migrations).

## Armadilha documentada: `plan_resource_limit`

Função com um único `CASE` gigante cobrindo todos os recursos limitados por plano (leads, e-mails, WhatsApp, gatilhos, Fluxos PLUS, etc.). `CREATE OR REPLACE` substitui o corpo **inteiro** — pelo menos duas migrations históricas (230, 417) já reduziram recursos anteriores por engano ao adicionar um novo sem colar o `CASE` completo da versão anterior. **Sempre copie o `CASE` inteiro da migration mais recente que redefine essa função antes de adicionar um ramo novo.**

## Irregularidade conhecida: número 230 duplicado

Dois arquivos, `230_fix_self_hosted_urls.sql` e `230_flow_automations_plan_limit.sql`, compartilham o prefixo numérico — ambos já foram aplicados em produção, a ordem entre eles não importa (não têm dependência mútua). Não renomeado retroativamente pra não invalidar o registro histórico de qual migration já rodou onde. Ao numerar a próxima migration, some 1 à **maior** numeração existente (ignorando a duplicata do 230) e confira antes se não há uma migration com esse mesmo número em andamento em outra branch ou sessão. Não fixe o número aqui: um "use o número X" escrito neste README envelhece a cada migration nova.

## Checklist de armadilhas (confira antes de aplicar)

Cada item abaixo já causou incidente real neste projeto. O histórico completo de cada um está em [CLAUDE.md](../../CLAUDE.md).

- **Dry-run obrigatório** em transação `BEGIN;`/`ROLLBACK;`: é a única etapa que executa o SQL de verdade. Já pegou migration "revisada" que nem parseava (palavra reservada em `RETURNS TABLE`, ex.: `current_role` exige aspas).
- **Reescrever função ou CHECK constraint:** leia a definição **viva** (`pg_get_functiondef`, `pg_get_constraintdef`), nunca só a última migration que a menciona. Reescrever a partir de uma versão antiga já apagou lógica de segurança mais de uma vez.
- **Mudou a assinatura de uma função** (parâmetro novo, mesmo com `DEFAULT`)? Isso cria uma **sobrecarga nova**, já com `EXECUTE` aberto. Faça `DROP FUNCTION` da assinatura antiga e `REVOKE` explícito na nova.
- **`REVOKE` de função sensível:** nomeie `PUBLIC, anon, authenticated` e confirme com `has_function_privilege` nas três roles. Revogar só de `PUBLIC` ou só de `anon` é no-op silencioso aqui.
- **`REVOKE UPDATE (coluna)`** não faz nada quando a role já tem `GRANT UPDATE` de tabela inteira (o caso da maioria das tabelas). Proteja coluna sensível com trigger `BEFORE INSERT OR UPDATE` e confirme com `has_column_privilege`.
- **Limite de plano:** sempre trigger de banco, contando sob `FOR UPDATE` na linha da organização (nunca `FOR SHARE`, que não serializa). Em tabela com chaves estrangeiras cruzadas, prefira `FOR NO KEY UPDATE`.
- **Advisory lock** (`pg_advisory_xact_lock(hashtextextended(...))`): o par entrada+seed precisa ser exclusivo da feature. Procure o par nas migrations existentes antes de reusar.
- **pg_cron:** `cron.unschedule('nome')` não faz nada fora do role dono do job. Busque o `jobid` em `cron.job` e use `cron.unschedule(jobid)`, depois confirme que sobrou exatamente 1 linha.
- **Trigger por linha em tabela quente** (ex.: `leads`): custo O(1) por linha e teto por transação, porque o `statement_timeout` de `authenticated` é curto e `EXCEPTION WHEN OTHERS` não captura cancelamento por timeout.
