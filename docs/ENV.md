# Variáveis de ambiente

Duas superfícies distintas: o **frontend** (Vite, prefixo `VITE_*`, embutidas no bundle público — nunca colocar segredo real aqui) e as **Edge Functions** (Deno, lidas via `Deno.env.get`, ficam só no servidor).

## Frontend (`.env`, ver `.env.example`)

| Variável | Obrigatória | Consumida em | Notas |
|---|---|---|---|
| `VITE_SUPABASE_URL` | Sim | `src/shared/lib/supabase.ts` + dezenas de `fetch` diretos | URL pública da API (`https://api.dizpara.com` em produção — **não** é um domínio `*.supabase.co`, o projeto é self-hosted) |
| `VITE_SUPABASE_ANON_KEY` | Sim | `src/shared/lib/supabase.ts` + `fetch`s diretos | Chave pública `anon` — segura de expor, é o que a RLS existe pra conter |
| `VITE_APP_AUTH_SECRET` | Sim | `src/features/auth/Auth.tsx` | Segredo compartilhado com as Edge Functions `auth-login`/`auth-signup`/`auth-forgot` — camada anti-bot que rejeita chamada direta à API sem passar pelo proxy |
| `VITE_SENTRY_DSN` | Não | `src/shared/lib/sentry.ts` | Sem valor, `initSentry()` retorna cedo e Sentry fica **dormente**. Hoje não está setado nem localmente nem (até onde documentado) no Easypanel |
| `VITE_APP_VERSION` | Não | `src/shared/lib/sentry.ts` | Tag de release no Sentry |
| `VITE_META_APP_ID` | Não* | Botão de teste "Conectar WhatsApp Oficial (beta)" em `Connections.tsx` (Fase 1, Task 3 — mínimo/temporário; o card completo é Fase 6) | Espelho público de `META_APP_ID` — inicializa o SDK JS da Meta no navegador |
| `VITE_META_EMBEDDED_SIGNUP_CONFIG_ID` | Não* | Botão de teste "Conectar WhatsApp Oficial (beta)" em `Connections.tsx` (Fase 1, Task 3 — mínimo/temporário; o card completo é Fase 6) | `1088441526919816` — Configuration ID do Embedded Signup, criado no painel da Meta em 2026-09-17 |
| `VITE_STRIPE_PUBLISHABLE_KEY` | **Não** | — | ⚠️ Config morta: declarada em `.env.example`, `vite-env.d.ts`, Dockerfile e CI, mas **zero leituras em runtime** — o checkout roda inteiramente server-side (Edge Function `create-checkout-session`). Mantida documentada só até ser removida oficialmente de todos os 6 lugares |
| `SENTRY_AUTH_TOKEN` | Não | `vite.config.ts` (build-time, Node) | Upload de source maps pro Sentry — sem ele, `sentryVitePlugin` nem é adicionado ao build |
| `SENTRY_ORG` / `SENTRY_PROJECT` | Não | `vite.config.ts` | Idem, coordenadas do projeto no Sentry |

\* Não obrigatória em build local (fica `undefined`, o botão de teste simplesmente não funciona sem elas); passa a ser obrigatória em produção assim que o botão de teste (Fase 1, Task 3) for publicado.

## Edge Functions (Deno, `Deno.env.get`)

Nenhuma delas vai em `.env.example` — são configuradas direto no ambiente do runtime Deno (Easypanel/Docker), nunca no bundle do frontend. Ver [docs/INSTALACAO.md](./INSTALACAO.md) pra onde configurar.

### Injetadas automaticamente pelo runtime Supabase (não configurar manualmente)

| Variável | Usada em |
|---|---|
| `SUPABASE_URL` | quase todas as functions |
| `SUPABASE_SERVICE_ROLE_KEY` | quase todas as functions |
| `SUPABASE_ANON_KEY` | ~30 functions (auth-*, collect-leads, send-*, etc.) |

### Infra própria da plataforma

| Variável | Usada em | Notas |
|---|---|---|
| `INTERNAL_FUNCTION_TOKEN` | ~23 functions (crons, `advance-sequence`, `stripe-webhook`, etc.) | Autenticação servidor-a-servidor entre cron/Edge Function chamadora e a função alvo |
| `PUBLIC_API_URL` | `capture-landing-lead`, `send-email`, `weekly-report`, `connect-whatsapp`, etc. | Domínio branded (`api.dizpara.com`) usado em URLs geradas (webhook, links de e-mail) pra não expor o domínio de infra self-hosted |
| `APP_AUTH_SECRET` | `auth-login`, `auth-signup`, `auth-forgot` | Ver `VITE_APP_AUTH_SECRET` acima — o par cliente/servidor do mesmo segredo |
| `API_EDGE_SECRET` | `api-v1` | Chave de borda da API pública: o Cloudflare injeta no header `x-app-key` e o gateway nega tudo sem ela (fail-closed). **Segredo próprio, nunca o `APP_AUTH_SECRET`** (esse viaja no bundle do frontend). Ver [docs/api/cloudflare-setup.md](api/cloudflare-setup.md). Precisa estar em `docker-compose.dizpara-secrets.yml` (`API_EDGE_SECRET: ${API_EDGE_SECRET:-}`) e no `.env` do compose |
| `MCP_EDGE_SECRET` | `mcp-v1` (`_shared/mcp/gateway.ts`) | Chave de borda do [servidor MCP](mcp/README.md) — **mesmo papel que `API_EDGE_SECRET`, mas um segredo próprio e distinto** (nunca reusar entre os dois). Já configurada no container desde a Fase 3 do plano do MCP; a regra de Cloudflare que a injeta (`mcp.dizpara.com`) ainda não existe (Fase 8, pendente) |
| `MCP_BASE_URL` | `mcp-v1` (`index.ts`, propagada a `_shared/mcp/gateway.ts`) | URL pública do servidor MCP (`https://mcp.dizpara.com`), usada para montar os documentos `.well-known/oauth-*` (campo `resource`). **Vazia de propósito** até a Fase 8 existir — com ela vazia, `.well-known` devolve `resource=""`, inofensivo (nenhum cliente real descobre o servidor antes do subdomínio existir) |
| `BSUID_SUPPORT` | `meta-whatsapp-webhook`, `send-whatsapp`, `trigger-processor`, `flow-processor` | **Interruptor do suporte a BSUID da Meta** (contato que ocultou o telefone). **Só o valor exato `on` liga; ausente, vazio ou qualquer outro = DESLIGADO** (padrão: o sistema funciona exatamente como antes). Desligado: nenhuma consulta nova, nenhuma coluna nova gravada. **Pré-condição para ligar:** migrations 602 e 603 aplicadas (sem a 602, todo inbound com `from_user_id` tentaria gravar `contact_bsuid` e a mensagem se perderia). Precisa estar em `docker-compose.dizpara-secrets.yml` (`BSUID_SUPPORT: ${BSUID_SUPPORT:-}`) e no `.env` do compose, e o container de functions precisa ser **recriado** (`up -d --no-deps functions`): `restart` não relê env. Ver [docs/ARQUITETURA.md](ARQUITETURA.md) e o plano `superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md`. |
| `BSUID_CAPTURE_STATUSES` | `meta-whatsapp-webhook` | **2º interruptor**, só da captura de pares BSUID ↔ lead pelos status `delivered`/`read` (o caminho de MAIOR volume do webhook). Só vale com `BSUID_SUPPORT=on` e só o valor exato `on` liga. Ligar por **último**, depois de medir o custo do suporte básico. |
| `BUSINESS_SITE_ENRICH` e `BUSINESS_SITE_ENRICH_ORGS` | — (aposentadas) | **Aposentadas na Fase 3 do enriquecimento de leads pelo site (migration 607): nada mais as lê.** O interruptor vive agora **no banco** (`site_enrich_config`; `site_enrich_set_config(enabled, effective_at, early_org_ids, open_now)`): desligado por padrão, abre sozinho para todas as organizações na vigência do texto legal (`effective_at`) e antes disso só para as organizações antecipadas (a do dono). Sem variável de ambiente e sem recriar o container. Se ainda estiverem no `docker-compose.dizpara-secrets.yml`/`.env` do servidor, podem sair. Ver [docs/runbooks/enriquecimento-site-lead.md](runbooks/enriquecimento-site-lead.md). |
| `CRON_SECRET` | `generate-blog-post`, `run-radar-scans`, `run-scheduled-searches` | Autentica a chamada HTTP feita pelo `pg_cron`/`pg_net` |
| `SITE_URL` | `invite-member` | Base pra montar o link de convite |
| `APP_URL` | `create-checkout-session`, `create-portal-session`, `mcp-v1` (`_shared/mcp/oauth.ts`) | URLs de retorno do Stripe Checkout/Portal; em `oauth.ts`, base do redirect de `/oauth/authorize` pra tela de consentimento `/mcp/autorizar` (fallback `https://dizpara.com` — **nunca `app.dizpara.com`**, que não existe/não resolve por DNS, ver `docs/runbooks/deploy-frontend-easypanel.md`) |

### Integrações externas

| Variável | Usada em |
|---|---|
| `EVOLUTION_API_URL` / `EVOLUTION_API_KEY` | Todas as ~12 functions de WhatsApp (`connect-whatsapp`, `send-whatsapp`, `whatsapp-webhook`, etc.) + `_shared/evolution.ts` |
| `META_APP_ID` | `meta-embedded-signup-callback` (Fase 1) — não é segredo (o SDK JS da Meta expõe isso no navegador de qualquer forma); espelhado no frontend como `VITE_META_APP_ID` |
| `META_APP_SECRET` | `meta-embedded-signup-callback`, `meta-whatsapp-webhook`, `meta-token-refresh` (Fase 1/2/3) — **segredo real**: troca `code` por token do Embedded Signup e valida a assinatura HMAC do webhook; nunca no frontend |
| `META_WEBHOOK_VERIFY_TOKEN` | `meta-whatsapp-webhook` (Fase 3, handshake `GET` de verificação) e `meta-embedded-signup-callback` (Bloco A, registra o mesmo valor como `verify_token` no `override_callback_uri` na hora da conexão) — segredo escolhido por nós, mesmo valor nos dois lugares |
| `META_GRAPH_VERSION` | Todo código que chama a Graph API (Fase 2+) — ex. `v21.0`; não é segredo, só fixa a versão da API pra evitar quebra por mudança de default |
| `STRIPE_SECRET_KEY` | 8 functions de billing |
| `STRIPE_WEBHOOK_SECRET` | `stripe-webhook` — valida a assinatura do evento recebido |
| `OPENAI_API_KEY` | 7 functions (`collect-leads`, `generate-blog-post`, `whatsapp-webhook`, etc.) |
| `ANTHROPIC_API_KEY` | `generate-message` |
| `GOOGLE_MAPS_API_KEY` | `collect-leads`, `resolve-lead-photos` |
| `SUPABASE_PUBLIC_URL` | `collect-leads`, `resolve-lead-photos`, `send-whatsapp`, `trigger-processor`, `flow-processor` (origem do nosso Storage, de onde a mídia segue direto à Evolution sem baixar; sem ela, só mídia de até 10 MB passa) |

### SMTP — 4 conjuntos independentes, propositalmente separados

Cada um serve um remetente/contexto diferente — misturar credenciais faria e-mail de aviso interno sair com o remetente do produto, ou vice-versa.

| Conjunto | Variáveis | Usado em |
|---|---|---|
| Genérico (config do usuário) | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM_EMAIL` | `invite-member`, `send-radar-digest`, `subscribe-blog` |
| Transacional da plataforma | `TRANSACTIONAL_SMTP_HOST/PORT/USER/PASSWORD` + 2 outras | `invite-member`, `send-transactional-email`, `weekly-report`, `send-radar-digest` |
| Landing/campanha da plataforma | `LANDING_SMTP_*` (5 vars) + `LANDING_FROM_EMAIL` | `capture-landing-lead`, `send-platform-campaign` |
| Blog | `BLOG_SMTP_*` (5 vars) + `BLOG_FROM_EMAIL` | `subscribe-blog` |

### Observabilidade

| Variável | Usada em |
|---|---|
| `SENTRY_DSN` | `_shared/sentry-report.ts` |

## Config morta / a investigar

- **`APP_ENCRYPTION_KEY`** — documentada historicamente, **zero referências** em `Deno.env.get` ou em `supabase/migrations/`. Ou está morta (remover da doc), ou vive como GUC do Postgres fora do controle de versão — confirmar antes de apagar a menção.

## Local vs `.env.example`

Rode um diff entre seu `.env` e `.env.example` de vez em quando — é fácil o local ficar pra trás (faltando `VITE_SENTRY_DSN`/`VITE_APP_VERSION`, por exemplo) sem que nada quebre visivelmente, já que ambas são opcionais.
