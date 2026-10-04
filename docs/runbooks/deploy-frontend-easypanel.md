# Deploy do frontend — Easypanel

> A URL de deploy real (com o token do serviço embutido) está em `Acessos/Easypanel.md`. Este arquivo nunca terá esse valor — só o processo.

## Visão geral

O frontend (`dizpara-front`, tipo `app` no Easypanel) puxa direto do GitHub (branch `main`), mas `autoDeploy` está **desligado** — nada acontece sozinho ao commitar/mesclar. É sempre preciso disparar o build manualmente.

**Configuração do serviço no Easypanel** (abas Fonte e Construção): repositório `VictorN0gueira/dizpara`, ramo `main`, **Caminho de Build = `/frontend`**, Construção = Dockerfile, Arquivo = `Dockerfile`. O `Dockerfile`, o `nginx.conf` e o `.dockerignore` moram em `frontend/`, e o contexto do `docker build` é essa pasta (por isso `Acessos/`, `docs/` e `supabase/` nem entram no build). Antes da reorganização para `frontend/`, o Caminho de Build era `/`.

> ⚠️ Na primeira vez com a nova estrutura, confirme que o campo "Arquivo" é resolvido a partir do Caminho de Build (é o esperado) e apague este aviso depois do primeiro deploy bem-sucedido.

## Passo a passo

1. **Sempre validar antes de disparar o deploy.** Rodar localmente, dentro de `frontend/`:
   ```bash
   cd frontend
   pnpm build
   ```
   Isso roda `tsc -b && vite build` — o **mesmo comando exato** que o Easypanel roda no servidor. Se passar limpo aqui, o build remoto passa também.

   ⚠️ **Não usar `npx tsc --noEmit -p .` como substituto** — neste repo o `frontend/tsconfig.json` é um "solution file" (`"files": []` + `"references"`), e sem a flag `-b` o tsc não verifica nenhum arquivo de verdade. Já causou um deploy quebrado (ver `feedback_tsc_solution_file_noop` na memória do Claude) porque essa checagem voltava "limpa" mesmo com erro de tipo real no código.

2. **Comitar e dar push** pra `main`:
   ```bash
   git add <arquivos>
   git commit -m "..."
   git push origin main
   ```

3. **Disparar o build** — GET/POST simples na `deploymentUrl` do serviço (formato `http://<ip-do-servidor>:3000/api/deploy/<token-do-serviço>`, valor real em `Acessos/Easypanel.md`):
   ```bash
   curl -s "http://<ip>:3000/api/deploy/<token>"
   ```
   Resposta esperada: `"Deploying..."` com HTTP 200. O build roda no servidor a partir do commit mais recente da branch.

4. **Confirmar que o deploy terminou** — via SSH, checar se surgiu um container NOVO (nome/ID e `CreatedAt` diferentes do anterior):
   ```bash
   docker ps --format "{{.Names}} {{.Status}} {{.CreatedAt}}" | grep dizpara-front
   ```
   O build típico leva de 1 a 5 minutos. Se depois de ~8 minutos o container ainda for o mesmo, o build falhou — ver "Diagnosticar build falhado" abaixo.

5. **Smoke test real**: abrir o site (`https://dizpara.com` — `app.dizpara.com` não existe/não resolve por DNS, achado ao vivo no deploy do Bloco 10 da Fase 3, 2026-09-26) e confirmar que carrega, sem depender só do container estar "Up".

## Diagnosticar um build falhado

Se o container não mudar depois de disparar o deploy:

1. Checar se o **container do próprio Easypanel** crashou (bug conhecido: quando o `docker buildx build` falha, o processo Node do Easypanel morre sem `catch` e reinicia sozinho):
   ```bash
   docker ps -a --format "{{.Names}} {{.Status}}" | grep easypanel
   ```
   Se houver um `easypanel.N.<id-antigo> Exited (1)` recente, o build real falhou.
2. Rodar o build manualmente no servidor pra ver o erro de verdade (o log do Easypanel geralmente só mostra o comando que falhou, não a causa raiz):
   ```bash
   # Com Caminho de Build = /frontend, o contexto do build é a subpasta frontend/ do clone.
   # (Confirmar o caminho real no servidor no primeiro deploy: este trecho ainda não foi
   # exercitado com a nova estrutura.)
   cd /etc/easypanel/projects/dizpara/dizpara-front/code/frontend/
   docker buildx build --network host -f Dockerfile -t dizpara-front-test \
     --build-arg VITE_SUPABASE_URL=https://api.dizpara.com \
     --build-arg VITE_SUPABASE_ANON_KEY=dummy \
     --build-arg VITE_STRIPE_PUBLISHABLE_KEY=dummy \
     --build-arg VITE_APP_AUTH_SECRET=dummy \
     . 2>&1 | tail -80
   ```
   Usar `dummy` nos build-args de secret é suficiente pra reproduzir erros de `tsc`/`vite build` — eles não dependem do valor real das chaves.
3. Corrigir o erro real (geralmente é um erro de TypeScript que `pnpm build` local já teria pego se rodado — ver passo 1), commitar, dar push e repetir o deploy.

## Rollback rápido

Não existe rollback automático. Se um deploy quebrado foi confirmado em produção: corrigir o código, commitar e repetir o processo — o build seguinte substitui o container ruim. Se o problema for a própria estrutura `frontend/` (o build falha por não achar `package.json`), volte o Caminho de Build para `/` e dispare o deploy de um commit anterior à reorganização. Para reverter pro commit anterior sem esperar corrigir: `git revert` do commit problemático, push, e disparar o deploy de novo.
