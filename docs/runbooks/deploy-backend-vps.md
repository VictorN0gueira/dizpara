# Deploy de backend (migrations + Edge Functions) — VPS self-hosted

> Credenciais reais (IP, usuário, senha SSH) estão em `Acessos/Servidor VPS.md`. Este arquivo nunca terá esses valores — só o processo.

## Por que isso é manual

O projeto migrou de Supabase Cloud pra self-hosted (Easypanel + Docker Swarm). O pipeline `supabase db push` / `supabase functions deploy` **não está conectado a este servidor**. Todo deploy de migration SQL ou Edge Function é feito manualmente por SSH.

## Pré-requisitos

- Acesso SSH ao servidor (usuário/senha em `Acessos/Servidor VPS.md`).
- Cliente SSH/SFTP. Neste projeto o padrão usado é Python + `paramiko` (SSH + SFTP num script só), porque o subsistema SFTP do servidor tem uma limitação (ver "Armadilhas" abaixo).

## 1. Aplicar uma migration SQL nova

Toda migration nova mora em `supabase/migrations/NNN_nome_descritivo.sql`, numerada sequencialmente a partir da última existente.

1. **Sempre testar em transação antes de aplicar de verdade** (dry-run):
   ```bash
   (echo "BEGIN;"; cat NNN_nome.sql; echo "ROLLBACK;") | docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres
   ```
   Confirme que não há erro e que o resultado esperado aparece antes de seguir.
2. Subir o arquivo `.sql` pro servidor via SFTP. **Sempre em path relativo** (cai em `/root/`) — path absoluto tipo `/etc/easypanel/...` falha no SFTP deste servidor mesmo o diretório existindo (ver "Armadilhas").
3. Aplicar de verdade (sem `BEGIN`/`ROLLBACK`):
   ```bash
   cat /root/NNN_nome.sql | docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres
   ```
   ⚠️ **Migration com verificação interna (`DO $$ … RAISE EXCEPTION`) ou que depende de outra (ex.: 602 → 603 do BSUID) exige `psql -v ON_ERROR_STOP=1`** (`… psql -v ON_ERROR_STOP=1 -U postgres -d postgres`). O `psql` sem isso **segue executando** depois de um erro: a tabela/coluna já commitada fica no ar e a verificação que deveria ter parado tudo não para nada. Nunca coloque `BEGIN`/`COMMIT` dentro do arquivo (no dry-run o `COMMIT` do arquivo commitaria de verdade). Aplique fora do horário dos crons quando a migration fizer `ALTER TABLE` em tabela quente (pede lock exclusivo e espera transação longa).
4. Migrations aplicadas ficam gravadas nos **dados** do Postgres — sobrevivem a restart/redeploy de containers.

## 2. Atualizar uma Edge Function (`supabase/functions/*/index.ts`)

1. Fazer backup do arquivo atual no servidor antes de sobrescrever:
   ```bash
   cp <caminho-real>/index.ts <caminho-real>/index.ts.bak_$(date +%s)
   ```
2. Subir o(s) arquivo(s) `.ts` atualizado(s) por SFTP (path relativo, depois mover com `cp`/`mv` via SSH exec — ver "Armadilhas") pro caminho real das functions no servidor:
   `/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions/<nome-da-funcao>/index.ts`
3. Reiniciar **só** o container de functions (nunca o stack inteiro):
   ```bash
   cd /etc/easypanel/projects/dizpara/supabase/code/supabase/code
   docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.dizpara-secrets.yml restart functions
   ```
   **O `-p dizpara_supabase` é obrigatório** — sem ele, o Compose cria um projeto órfão novo, desconectado da rede real do stack.

   ⚠️ **`restart` NÃO relê variável de ambiente nova.** Se a mudança adicionou/alterou uma env var (no `.env` ou no `docker-compose.dizpara-secrets.yml`), use `up -d --no-deps functions` (recria só esse container) no lugar de `restart functions`, e confirme com `docker exec dizpara_supabase-functions-1 printenv NOME` (olhe só o comprimento, nunca imprima o valor). Já causou incidente: `API_EDGE_SECRET` ficou vazia no container e o gateway da API negou tudo (fail-closed) enquanto o boot-health, que espera 401, parecia ok.
4. Confirmar saúde:
   ```bash
   docker inspect dizpara_supabase-functions-1 --format "{{.State.Status}}"
   ```
   Deve voltar `running`.

   Se você RECRIOU o container (`up -d --no-deps functions`, por causa de variável de ambiente nova), rode também `systemctl restart dizpara-egress`: a regra de rede que limita o container de funções a `kong:8000` e `db:5432` ([filtro-egress-vps.md](filtro-egress-vps.md)) é amarrada ao IP do container, que pode mudar quando ele é recriado. Um `restart` simples preserva o IP e não precisa disso.
5. **Boot-health check** (confirma que a function não caiu num erro 500 de boot): chamar o endpoint público sem autenticação e esperar 401/403/400 — nunca 500.
   ```bash
   curl -s -o /dev/null -w "%{http_code}\n" -X POST https://api.dizpara.com/functions/v1/<nome-da-funcao> -H "Content-Type: application/json" -d "{}"
   ```

## 3. Verificar antes de considerar fechado

Sempre validar com **evidência real** antes de assumir que funcionou:
- Migration: rodar a query/RPC de verdade contra o banco e confirmar o resultado esperado.
- Edge Function: `deno check <arquivo>` local antes de subir (pega erro de tipo — Deno, não Node) + boot-health check acima depois de subir.
- Nunca deployar sem rodar localmente `pnpm build` primeiro se a mudança também tocar o frontend (ver `deploy-frontend-easypanel.md` — `tsc --noEmit -p .` sozinho **não** é confiável neste repo).

## ⚠️ Regra mais importante: nunca clicar "Implantar" no serviço `supabase` do Easypanel

O container de Edge Functions só recebe as secrets customizadas (Stripe, Evolution/WhatsApp, OpenAI/Anthropic, SMTP, tokens internos) por causa de um arquivo extra criado manualmente no servidor (`docker-compose.dizpara-secrets.yml`). O Easypanel **não sabe que esse arquivo existe**. Clicar "Implantar" nesse serviço específico pela UI reconstrói o stack SEM esse arquivo — Stripe/WhatsApp/e-mails quebram com "secret não configurada".

**Se isso acontecer:** reaplicar o comando do passo 2.3 acima com os 3 `-f` — mas como o `restart` não relê o compose, aqui use `up -d --no-deps functions` pra recriar o container já com o fix.

**Seguro clicar sem avisar:** "Implantar" no serviço `dizpara-front` (é o botão equivalente ao deploy do frontend — mas `autoDeploy` está desligado, então nada acontece sozinho ao commitar; sempre é preciso disparar manualmente, ver `deploy-frontend-easypanel.md`).

## Armadilhas conhecidas (já causaram problema real)

- **SFTP limitado ao home do `root`**: `sftp.put()` com path absoluto tipo `/etc/easypanel/...` falha com "No such file", mesmo o diretório existindo. Sempre subir com path relativo (cai em `/root/`) e depois mover com `cp`/`mv` via SSH `exec_command` (que não tem essa limitação).
- **`docker exec` com script Python evita digitar a senha SSH repetidamente e permite compor upload+comando numa única automação** — padrão preferido neste projeto sobre chamar `ssh`/`sftp` como binário externo.
- Migrations que criam função com `CREATE OR REPLACE FUNCTION` ou `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` são idempotentes e "aplicam" mesmo durante um teste em transação com `BEGIN`/`ROLLBACK` que rodou por engano fora da transação — sempre confirmar que o comando de teste realmente terminou em `ROLLBACK` no output antes de considerar "só testado".
