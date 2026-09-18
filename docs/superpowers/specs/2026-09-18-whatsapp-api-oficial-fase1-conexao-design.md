# WhatsApp API Oficial — Fase 1 (Conexão via Embedded Signup) — Design

## Contexto

Continuação direta da Fase 0 (`docs/superpowers/specs/2026-09-17-whatsapp-api-oficial-design.md`, migrations 515/516, já em produção desde 2026-09-18). O schema já existe: `whatsapp_instances.provider`/`waba_id`/`phone_number_id`/`meta_access_token` (Vault)/`meta_token_vault_id`/`meta_token_expires_at`, com índice único parcial em `phone_number_id`. `docs/ENV.md` já reserva os nomes das Edge Functions futuras: `meta-embedded-signup-callback` (esta fase), `meta-token-refresh` (esta fase), `meta-whatsapp-webhook` (Fase 3).

Esta fase entrega o primeiro código executável da integração: o cliente consegue de fato conectar a própria WABA via OAuth (Embedded Signup) e o sistema mantém essa conexão viva (renovação automática de token). Sem isso, nenhuma fase seguinte (envio, recebimento, templates) tem o que usar.

**Fora de escopo** (reafirmado, já estava fora desde a Fase 0): envio/recebimento de mensagem, templates, gate de plano, UI final polida. Esta fase entrega um botão de teste mínimo em Conexões — o suficiente para provar que o fluxo funciona ponta a ponta — não o card visual completo (isso é Fase 6, `OfficialConnectionCard.tsx`).

## Levantamento de código real (não redescobrir)

- **Padrão de autenticação de usuário comum** (não superadmin): `connect-whatsapp/index.ts` é o modelo a copiar — `auth.getUser(jwt)` → carrega `profiles` (`org_id`, `role`, `permissions`) → exige `role IN ('owner','admin')` **e** `hasPermission(profile, 'can_access_connections')` (`_shared/permissions.ts`) → carrega `organizations` → `requireActiveSubscription()` (`_shared/subscription-guard.ts`) → rate limit via RPC `check_rate_limit`. `_shared/admin-auth.ts` (`requireAdmin`) **não serve aqui** — é exclusivo de superadmin de plataforma (`is_platform_admin()`), gate errado para uma ação de dono de org.
- **Padrão de cron**: migration 498 (`trigger_billing_snapshot`) é o modelo — função `SECURITY DEFINER` lê `cron_secret`/URL do Vault (`vault.decrypted_secrets`), chama `net.http_post` com `Authorization: Bearer <cron_secret>`; `cron.schedule` só depois de buscar e remover qualquer `jobid` antigo pelo nome (nunca `cron.unschedule(text)`). Do lado da função, autenticação é comparação direta `Authorization === 'Bearer ' + CRON_SECRET` (padrão já consistente no projeto, não uma falha a corrigir aqui).
- **Sem precedente de PIN numérico**: o projeto nunca gerou um código curto tipo OTP. O precedente mais próximo é `data-subject-request/index.ts` (`crypto.getRandomValues`, mas gera token hex de 32 bytes, não PIN de 6 dígitos). O PIN do `/register` da Meta será gerado com `crypto.getRandomValues` também, formatado como 6 dígitos.
- **Sem precedente de troca de `code` OAuth por token de terceiro**: esta é a primeira Edge Function do projeto a fazer isso. Sem "primo" direto — usar o padrão genérico de auth (item 1) e o padrão de segredo global de integração externa (env var, não Vault, igual `EVOLUTION_API_KEY`/`META_APP_SECRET` já documentado).
- **Frontend**: `Connections.tsx` tem um helper `callEdge(fn, body)` (usa `supabase.auth.getSession()` + `fetch` com `Authorization: Bearer <access_token>` + `apikey`) reutilizável para chamar a função nova.
- **`META_GRAPH_VERSION`**: `v21.0` é o valor de exemplo já documentado (`docs/ENV.md`), nunca hardcodado no código — sempre `Deno.env.get('META_GRAPH_VERSION')`.

## Fluxo do Embedded Signup (JS SDK) — padrão estável da Meta, confirmar contra a doc ao vivo antes de implementar

As páginas de documentação interativa da Meta não exportam o snippet de JS em texto simples (fica em abas de código), mas o formato abaixo é o padrão estável e amplamente documentado (usado por toda integração BSP conhecida — Twilio, 360dialog, Zoko, Chatwoot). **O implementador deve abrir `https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/implementation` no navegador (não só fetch) e confirmar os nomes exatos de campo antes de codar** — o formato abaixo é a base, não uma cópia literal verificada linha a linha.

1. Frontend carrega o SDK do Facebook (`https://connect.facebook.net/en_US/sdk.js`) e chama `FB.init({ appId: VITE_META_APP_ID, version: 'v21.0' })`.
2. Botão "Conectar WhatsApp Oficial" chama:
   ```js
   FB.login(function (response) {
     if (response.authResponse?.code) {
       // enviar response.authResponse.code pro backend
     }
   }, {
     config_id: import.meta.env.VITE_META_EMBEDDED_SIGNUP_CONFIG_ID,
     response_type: 'code',
     override_default_response_type: true,
     extras: { setup: {}, featureType: '', sessionInfoVersion: '3' },
   })
   ```
3. Em paralelo, um `window.addEventListener('message', ...)` filtrado por origem (`facebook.com`) escuta eventos `WA_EMBEDDED_SIGNUP` — é de onde vêm `phone_number_id`/`waba_id`/`current_step`/erro, **não** do `authResponse` do `FB.login`. O frontend precisa capturar os dois (o `code` do callback E o `phone_number_id`/`waba_id` do postMessage) e mandar tudo junto pro backend.
4. Backend troca `code` por token: `GET https://graph.facebook.com/{META_GRAPH_VERSION}/oauth/access_token?client_id={META_APP_ID}&client_secret={META_APP_SECRET}&code={code}` → `{ access_token, token_type, expires_in }`.
5. Backend registra o número: `POST /{phone_number_id}/register` com `{ messaging_product: "whatsapp", pin: "<6 dígitos gerados>" }`. Se a resposta indicar que o número já está registrado (erro específico de "already registered"), tratar como sucesso — não é uma falha real.
6. Backend assina o app no webhook da WABA: `POST /{waba_id}/subscribed_apps`.
7. Backend busca o número de exibição: `GET /{phone_number_id}?fields=display_phone_number,quality_rating`.
8. Backend grava/atualiza `whatsapp_instances`.

## Design da Edge Function `meta-embedded-signup-callback`

**Autenticação**: JWT de usuário comum, seguindo `connect-whatsapp/index.ts` exatamente (auth.getUser → profiles.role IN owner/admin → hasPermission `can_access_connections` → organizations → `requireActiveSubscription` → rate limit `check_rate_limit('wa_meta_connect:{org_id}', N, janela)`, reaproveitando a RPC já existente com uma chave nova).

**Entrada** (body): `{ code, phone_number_id, waba_id }` — os três vêm do frontend (code do `FB.login`, os outros dois do postMessage).

**Passos** (dentro de um único handler, cada passo aborta cedo com mensagem específica se falhar — nunca um erro genérico "algo deu errado"):
1. Trocar `code` por `access_token` (passo 4 acima). Falha aqui → 400 "Não foi possível confirmar a conexão com a Meta, tente novamente."
2. **Checar conflito ANTES de gravar**: `SELECT id, org_id FROM whatsapp_instances WHERE phone_number_id = $1`. Se existir e for de OUTRA org → 409 "Este número já está conectado a outra conta." (mesmo espírito de `blockIfDuplicatePhone`, já usado pra Evolution). Se existir e for da MESMA org → é reconexão, atualizar a linha existente em vez de inserir.
3. Gerar PIN de 6 dígitos (`crypto.getRandomValues`), registrar o número (passo 5). Erro real (não "already registered") → 502 com mensagem específica, e **não** gravar nada em `whatsapp_instances` ainda (falhar antes de persistir, não depois).
4. Assinar webhook (passo 6). Falha aqui é menos crítica (pode-se reassinar depois) — logar mas não abortar o fluxo todo; a instância fica salva mesmo assim, e uma tentativa de reassinatura pode acontecer no cron de renovação de token (Fase seguinte) ou manualmente.
5. Buscar `display_phone_number`/`quality_rating` (passo 7).
6. `UPSERT` em `whatsapp_instances`: `provider='meta_official'`, `waba_id`, `phone_number_id`, `display_phone_number`, `quality_rating`, `meta_access_token` (dispara o trigger de Vault da Fase 0), `meta_token_expires_at = now() + interval '60 days'`, `org_id`, `instance_name` gerado como `meta-{phone_number_id}` (garante unicidade sem pedir nome ao usuário — diferente da Evolution, que exige nome escolhido).
7. Responder `{ instance_id, display_phone_number, quality_rating }`.

**Sem QR code, sem polling** — diferente do fluxo Evolution, a conexão já nasce `status='connected'` (o Embedded Signup só termina com sucesso se o número já estiver ativo do lado da Meta).

## Design do cron `meta-token-refresh`

**RPC `trigger_meta_token_refresh()`**, migration nova, mesmo formato exato de `trigger_billing_snapshot()` (498): lê `cron_secret`/URL do Vault, `net.http_post` pra `/functions/v1/meta-token-refresh`. Agendado diariamente (horário a definir no plano — sugestão: mesma janela de baixo tráfego já usada por outros crons diários, evitando colisão).

**Edge Function `meta-token-refresh`**: autenticação `Bearer CRON_SECRET` (padrão idêntico a `billing-snapshot/index.ts`). Lógica:
1. `SELECT id, meta_token_vault_id FROM whatsapp_instances WHERE provider = 'meta_official' AND meta_token_expires_at < now() + interval '10 days'`.
2. Para cada linha: ler o token atual via `get_meta_token(id)` (RPC já existe, só `service_role` pode chamar — esta função É `service_role`), chamar `GET /oauth/access_token?grant_type=fb_exchange_token&client_id={META_APP_ID}&client_secret={META_APP_SECRET}&fb_exchange_token={token_atual}`, gravar o novo token (dispara o trigger de Vault de novo, mesma coluna `meta_access_token`) e `meta_token_expires_at = now() + interval '60 days'`.
3. Se a renovação falhar pra uma instância específica, logar e continuar pras outras (uma falha isolada não pode travar o cron inteiro) — mesmo espírito de resiliência que os outros crons do projeto já têm.

## Frontend — botão de teste mínimo (não é a Fase 6 ainda)

Dentro de `Connections.tsx`, um botão simples "Conectar WhatsApp Oficial (beta)" que carrega o SDK, dispara `FB.login`, escuta o postMessage, e chama `callEdge('meta-embedded-signup-callback', { code, phone_number_id, waba_id })`. Sem card dedicado, sem badge de provedor na lista — só o suficiente pra provar o fluxo. A Fase 6 substitui isso pelo componente completo (`OfficialConnectionCard.tsx`, `ProviderBadge.tsx`).

## Segurança

- `META_APP_SECRET` nunca aparece no frontend nem em log — só `Deno.env.get` dentro da Edge Function.
- `code` do OAuth é de uso único e expira em ~30s — não persistir em lugar nenhum, usar e descartar.
- Conflito de `phone_number_id` cross-org tratado explicitamente (não deixar o índice único estourar como erro 500 cru).
- `get_meta_token` já é `service_role`-only (Fase 0) — o cron chama exatamente como uma Edge Function `service_role` legitimamente pode.

## Verificação

1. `pnpm build` limpo; `deno check` sem erro novo.
2. Migration do cron: dry-run `BEGIN;`/`ROLLBACK;` antes de aplicar.
3. `has_function_privilege` das 3 roles pra `trigger_meta_token_refresh()`.
4. `_shared/` da nova função comparado por conteúdo com o servidor antes do deploy (CLAUDE.md: `_shared/` não acompanha deploy do `index.ts` sozinho).
5. Teste ponta a ponta real: conectar uma WABA de teste de verdade via Embedded Signup (não simulação), confirmar `whatsapp_instances` gravado com `provider='meta_official'`, token no Vault, `get_meta_token` devolvendo o valor certo.
6. Confirmar `cron.job` com exatamente 1 linha pro job novo (nunca duplicado — CLAUDE.md).
7. Deploy de frontend verificado por conteúdo (string nova no chunk, nunca hash do bundle principal).
