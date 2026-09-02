# Migrations

453+ arquivos, `NNN_descricao_snake_case.sql`, numeração sequencial a partir da última existente. Sem índice exaustivo aqui — a lista real está no diretório; cada arquivo é auto-documentado (ver convenção abaixo).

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

Bootstrap de uma instância nova (todas as migrations em sequência): [docs/INSTALACAO.md](../../docs/INSTALACAO.md#2-as-migrations-453-arquivos).

## Armadilha documentada: `plan_resource_limit`

Função com um único `CASE` gigante cobrindo todos os recursos limitados por plano (leads, e-mails, WhatsApp, gatilhos, Fluxos PLUS, etc.). `CREATE OR REPLACE` substitui o corpo **inteiro** — pelo menos duas migrations históricas (230, 417) já reduziram recursos anteriores por engano ao adicionar um novo sem colar o `CASE` completo da versão anterior. **Sempre copie o `CASE` inteiro da migration mais recente que redefine essa função antes de adicionar um ramo novo.**

## Irregularidade conhecida: número 230 duplicado

Dois arquivos, `230_fix_self_hosted_urls.sql` e `230_flow_automations_plan_limit.sql`, compartilham o prefixo numérico — ambos já foram aplicados em produção, a ordem entre eles não importa (não têm dependência mútua). Não renomeado retroativamente pra não invalidar o registro histórico de qual migration já rodou onde. Ao numerar a próxima migration, use `456` (a última numeração real, ignorando a duplicata).
