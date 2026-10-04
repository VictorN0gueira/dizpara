## O que muda e por quê

<!-- Causa raiz / motivação, não só "o que" — no mesmo espírito dos commits do projeto. -->

## Migrations

- [ ] Não se aplica (PR não toca em `supabase/migrations/`)
- [ ] Nova migration numerada sequencialmente a partir da última existente
- [ ] Testada em transação `BEGIN;` / `ROLLBACK;` contra produção antes do merge (ver `docs/runbooks/deploy-backend-vps.md`)

## Deploy

- [ ] Não se aplica (sem mudança em backend/Edge Functions)
- [ ] Deploy de backend feito por SSH após o merge (`docs/runbooks/deploy-backend-vps.md`)
- [ ] Deploy de frontend disparado no Easypanel após o merge (`docs/runbooks/deploy-frontend-easypanel.md`) — lembrar que `autoDeploy` está desligado, o build não sobe sozinho

## Verificação

- [ ] `pnpm build` local (dentro de `frontend/`) sem erro (o mesmo comando que o CI/Easypanel rodam — `npx tsc --noEmit` **não** substitui isso, é no-op neste repo)
- [ ] Testado ao vivo em produção após o deploy (não só CI verde)
- [ ] Sem regressão visível no Sentry / console do navegador

## Impacto em produção

<!-- Zero risco (docs/config/testes) ou toca código que roda em produção? Se toca, o que foi verificado ao vivo? -->
