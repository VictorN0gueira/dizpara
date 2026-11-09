# Deploy do frontend — Easypanel

> A URL de deploy real (com o token do serviço embutido) está em `Acessos/Easypanel.md`. Este arquivo nunca terá esse valor — só o processo.

## Visão geral

O frontend (`dizpara-front`, tipo `app` no Easypanel) puxa direto do GitHub (branch `main`) e o deploy é **automático**: o push na `main` inicia o build e o container novo sobe em cerca de 3 a 4 minutos. O dono confirmou isso em 08/11/2026, e em 09/11/2026 um push publicou o front sozinho, sem nenhum disparo manual. **Não dispare o webhook (`deploymentUrl`) à mão.** O backend Supabase (migrations e Edge Functions) continua manual: ver `deploy-backend-vps.md`.

## Passo a passo

1. **Sempre validar antes de disparar o deploy.** Rodar localmente, na raiz do repo:
   ```bash
   pnpm build
   ```
   Isso roda `tsc -b && vite build` — o **mesmo comando exato** que o Easypanel roda no servidor. Se passar limpo aqui, o build remoto passa também.

   ⚠️ **Não usar `npx tsc --noEmit -p .` como substituto** — neste repo o `tsconfig.json` raiz é um "solution file" (`"files": []` + `"references"`), e sem a flag `-b` o tsc não verifica nenhum arquivo de verdade. Já causou um deploy quebrado (ver `feedback_tsc_solution_file_noop` na memória do Claude) porque essa checagem voltava "limpa" mesmo com erro de tipo real no código.

2. **Comitar e dar push** pra `main`:
   ```bash
   git add <arquivos>
   git commit -m "..."
   git push origin main
   ```

3. **Esperar o deploy automático.** O push do passo 2 já iniciou o build, e não há nada a disparar. A `deploymentUrl` do serviço (valor real em `Acessos/Easypanel.md`) existe, mas não deve ser chamada à mão.

4. **Confirmar que o deploy terminou** — via SSH, checar se surgiu um container NOVO (nome/ID e `CreatedAt` diferentes do anterior):
   ```bash
   docker ps --format "{{.Names}} {{.Status}} {{.CreatedAt}}" | grep dizpara-front
   ```
   O build típico leva de 1 a 5 minutos. Se depois de ~8 minutos o container ainda for o mesmo, o build falhou — ver "Diagnosticar build falhado" abaixo.

5. **Smoke test real**: abrir o site (`https://dizpara.com` — `app.dizpara.com` não existe/não resolve por DNS, achado ao vivo no deploy do Bloco 10 da Fase 3, 2026-09-26) e confirmar que carrega, sem depender só do container estar "Up". Para confirmar que uma mudança específica está no ar, baixe o chunk da página afetada e procure uma string literal nova do código: o hash do `index-*.js` muda a cada build e não prova nada.

## Diagnosticar um build falhado

Se o container não mudar uns 8 minutos depois do push:

1. Checar se o **container do próprio Easypanel** crashou (bug conhecido: quando o `docker buildx build` falha, o processo Node do Easypanel morre sem `catch` e reinicia sozinho):
   ```bash
   docker ps -a --format "{{.Names}} {{.Status}}" | grep easypanel
   ```
   Se houver um `easypanel.N.<id-antigo> Exited (1)` recente, o build real falhou.
2. Rodar o build manualmente no servidor pra ver o erro de verdade (o log do Easypanel geralmente só mostra o comando que falhou, não a causa raiz):
   ```bash
   cd /etc/easypanel/projects/dizpara/dizpara-front/code/
   docker buildx build --network host -f Dockerfile -t dizpara-front-test \
     --build-arg VITE_SUPABASE_URL=https://api.dizpara.com \
     --build-arg VITE_SUPABASE_ANON_KEY=dummy \
     --build-arg VITE_STRIPE_PUBLISHABLE_KEY=dummy \
     --build-arg VITE_APP_AUTH_SECRET=dummy \
     . 2>&1 | tail -80
   ```
   Usar `dummy` nos build-args de secret é suficiente pra reproduzir erros de `tsc`/`vite build` — eles não dependem do valor real das chaves.
3. Corrigir o erro real (geralmente é um erro de TypeScript que `pnpm build` local já teria pego se rodado — ver passo 1), commitar e dar push (o deploy é automático).

## Rollback rápido

Não existe rollback automático. Se um deploy quebrado foi confirmado em produção: corrigir o código, commitar e repetir o processo — o build seguinte substitui o container ruim. Para reverter pro commit anterior sem esperar corrigir: `git revert` do commit problemático, push, e esperar o deploy automático.
