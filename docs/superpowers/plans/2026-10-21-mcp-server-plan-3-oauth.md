# Servidor MCP da DizPara — Plano 3/N: OAuth 2.1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deixar um cliente MCP baseado em navegador (ChatGPT, Claude.ai) descobrir o servidor, registrar-se dinamicamente, levar o usuário por uma tela de consentimento e trocar um `authorization_code` com PKCE por um `access_token` (que é literalmente uma conexão MCP já existente) + `refresh_token` rotativo — sem nenhum motor de autenticação paralelo ao que o Plano 2/N já construiu.

**Architecture:** Três tabelas novas (`mcp_oauth_clients`, `mcp_oauth_authorization_codes`, `mcp_oauth_refresh_tokens`) + RPCs `SECURITY DEFINER`. `_shared/mcp/gateway.ts` ganha um desvio por PATH logo após `verifyEdgeKey`/`assertAllowedOrigin` (ainda exigindo a chave de borda, nunca Bearer) que intercepta `/.well-known/*` e `/oauth/*` ANTES do pipeline JSON-RPC. A criação/revogação da conexão MCP em si (`create_mcp_connection`/`revoke_api_token`, ambas já existentes, migration 613/567) continua rodando com a sessão do PRÓPRIO usuário — isso só é possível a partir do **frontend** (uma tela nova, `/mcp/autorizar`, reaproveitando o `ScopePicker` já existente), nunca do service_role da Edge Function, porque as duas RPCs exigem `auth.uid()` não-nulo. O backend (service_role) só lida com a mecânica do protocolo: registrar client (DCR), gerar/validar o `authorization_code` com PKCE, trocar por token, rotacionar refresh token.

**Tech Stack:** Deno (Edge Functions, PKCE S256 implementado à mão com `crypto.subtle.digest`), PostgreSQL/PL/pgSQL, React (tela de consentimento).

**Spec:** `docs/superpowers/specs/2026-10-18-mcp-server-design.md` (Fase 2) + a especificação primária do MCP, lida diretamente em `https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization` nesta pesquisa (2026-10-21) — citada verbatim abaixo onde relevante. Planos 1/N (banco) e 2/N (gateway JSON-RPC) já estão em produção; este plano assume `_shared/mcp/gateway.ts`, `_shared/mcp/tools.generated.ts`, `mcp_enabled_for`, `create_mcp_connection`, `revoke_api_token`, `api_profile_can_scope`, `list_grantable_api_scopes` exatamente como existem hoje (HEAD `592ef4a7`).

## Global Constraints

- **Padrão de conformidade (spec primária, "Standards Compliance"):** OAuth 2.1 (`draft-ietf-oauth-v2-1-13`), RFC 8414 (Authorization Server Metadata), RFC 7591 (Dynamic Client Registration — `SHOULD`, não `MUST`, mas o pedido do dono exige implementá-lo), RFC 9728 (Protected Resource Metadata — `MUST`).
- **PKCE é obrigatório, sempre S256** (spec primária, "Authorization Code Protection"): todo `/oauth/authorize` sem `code_challenge`+`code_challenge_method=S256` válidos é rejeitado antes de qualquer redirecionamento; todo `/oauth/token` com `code_verifier` que não bate com o `code_challenge` armazenado (`BASE64URL(SHA256(code_verifier)) === code_challenge`) é rejeitado com `invalid_grant`.
- **Parâmetro `resource` (RFC 8707) é obrigatório em `/oauth/authorize` E `/oauth/token`** (spec primária, "Resource Parameter Implementation") — identifica a URI canônica do servidor MCP (`https://mcp.dizpara.com` quando a Fase 8 existir; até lá, aceitar também a URL real da Edge Function usada em teste). Armazenado junto do código; o valor deve bater entre `/authorize` e `/token` para o mesmo código, senão `invalid_grant`.
- **Redirect URI: correspondência EXATA, nunca por prefixo** (spec primária, "Open Redirection"): `redirect_uris` são registrados no DCR; `/oauth/authorize` só redireciona se o `redirect_uri` da requisição for IDÊNTICO a um dos registrados — qualquer outro valor nunca gera um redirect (mostra um erro renderizado pelo próprio backend, nunca `Response.redirect` para uma URI não validada). `redirect_uris` só aceita `https://` ou `http://localhost`/`http://127.0.0.1` (mesma regra da spec).
- **Clients são sempre públicos (sem segredo):** `token_endpoint_auth_method='none'` — PKCE é a única prova de posse. Nunca implementar `client_secret`.
- **Access token = conexão MCP de verdade:** o valor retornado em `access_token` é literalmente o token em texto plano de uma linha de `api_tokens` (`kind='mcp'`), criada por `create_mcp_connection` — nunca um JWT nem um token de formato diferente. `validate_api_token`/o gateway MCP do Plano 2/N continuam sendo a ÚNICA forma de validar esse token; este plano não toca `_shared/mcp/dispatch.ts` nem `_shared/mcp/jsonrpc.ts`.
- **Lifetime:** access token expira em **1 dia** (`p_expires_in_days=1` ao chamar `create_mcp_connection`) — "curto" o bastante pra seguir a recomendação da spec ("Authorization servers SHOULD issue short-lived access tokens") sem exigir refresh a cada poucos minutos. Refresh token expira em **90 dias** e é obrigatoriamente ROTATIVO (spec primária, "Token Theft": "For public clients, authorization servers MUST rotate refresh tokens") — cada uso invalida o anterior e emite um novo; cada refresh bem-sucedido também cria uma conexão MCP NOVA (mesmo nome/escopos, novo token/hash, novo prazo de 1 dia) e revoga a anterior, para o access token nunca ultrapassar seu próprio prazo de 1 dia.
- **`auth.uid()` não resolve pra service_role (achado desta pesquisa, confirmado em `create_mcp_connection`/`revoke_api_token`, migrations 613/567):** TODA RPC que chama essas duas funções, ou que precisa saber "de quem é esta conexão", roda com a sessão do PRÓPRIO usuário (chamada do FRONTEND via `supabase.rpc(...)`, nunca do service_role da Edge Function). As RPCs novas deste plano que o BACKEND (service_role, sem contexto de usuário) chama durante a troca de token nunca dependem de `auth.uid()` — autenticam por posse criptográfica do código/PKCE/refresh token, não por sessão.
- **O token em texto plano só existe UMA vez (retorno de `create_mcp_connection`) e nunca pode ser relido** — por isso `mcp_oauth_authorization_codes` guarda o valor em texto plano temporariamente (coluna `pending_token`), mas só por até 5 minutos, uso único, e só legível por `service_role` (nunca por `authenticated`/`anon`). Consumido e apagado (`pending_token = NULL`) no exato instante da troca bem-sucedida em `/oauth/token`.
- **Roteamento por path dentro da MESMA Edge Function `mcp-v1`** (achado desta pesquisa: este projeto roteia 56 rotas REST numa única função `api-v1`; seguir o mesmo padrão, não criar uma segunda Edge Function): o desvio por path entra em `_shared/mcp/gateway.ts`'s `handle()` logo DEPOIS de `verifyEdgeKey`+`assertAllowedOrigin` (a chave de borda continua obrigatória pra QUALQUER path, incluindo OAuth — é proteção de origem, não específica de Bearer) e ANTES do `method !== 'POST' -> 405` e de qualquer exigência de Bearer. Rotas OAuth/`.well-known` fazem sua PRÓPRIA validação de método/corpo — não passam pelo parsing JSON-RPC.
- **Redirecionamento (padrão já usado em `track/index.ts`):** `Response.redirect(url, 302)`, SEMPRE depois de validar a URL de destino — para `/oauth/authorize`, validação por correspondência EXATA contra `redirect_uris` do client (nunca por protocolo apenas, diferente do precedente mais simples de `track/index.ts`).
- **DCR é aberto (sem autenticação) por design** (spec primária + RFC 7591): `/oauth/register` não exige Bearer nem login — é assim que um cliente de IA desconhecido se apresenta pela primeira vez. Protegido só por rate limit (`check_rate_limit`, mesmo padrão já usado em outras Edge Functions públicas deste projeto) pra não virar vetor de spam de linhas.
- **Permissão de conceder consentimento = a MESMA de gerenciar conexões MCP hoje** (achado desta pesquisa: `create_mcp_connection` já exige `can_manage_api_tokens`; `list_grantable_api_scopes()` já devolve array vazio pra quem não tem essa permissão) — nenhuma autoridade nova é criada. Um usuário logado SEM essa permissão chega na tela de consentimento, mas `list_grantable_api_scopes()` devolve vazio e `create_mcp_connection` rejeitaria a aprovação; a tela precisa mostrar um erro claro ANTES de deixar a pessoa tentar aprovar, não um formulário vazio confuso.
- **Rota de frontend sem `PermissionRoute`** (achado desta pesquisa, mesmo padrão de `/conta` em `src/app/App.tsx:312-314`): `/mcp/autorizar` fica dentro do bloco `<PrivateRoute>` (exige login, qualquer papel) mas SEM `PermissionRoute` — a checagem de permissão real acontece dentro da própria tela (via `list_grantable_api_scopes()`/o erro de `create_mcp_connection`), não no roteamento.
- **Definition of Done:** nenhuma task fecha com achado MAJOR/MINOR de revisor em aberto (CLAUDE.md); fechamento confirmado por nova rodada do revisor ou teste, nunca por releitura do próprio código.
- **Fora de escopo nesta entrega:** a Fase 8 (`mcp.dizpara.com`, Cloudflare) continua pendente do dono — os testes ao vivo deste plano usam a mesma conexão direta-à-origem (contornando Cloudflare) já usada no teste do Plano 2/N. Introspecção de token (RFC 7662) e client secrets confidenciais ficam fora — só o fluxo público+PKCE.

## Review Focus

1. **`code_verifier` que não bate com `code_challenge` armazenado:** `/oauth/token` DEVE recusar com `invalid_grant` — um atacante que intercepta o `authorization_code` (ex.: via um link compartilhado, um proxy malicioso) não consegue trocá-lo sem o verifier original, mesmo tendo o código em mãos.
2. **`redirect_uri` no `/oauth/token` diferente do usado em `/oauth/authorize` pro MESMO código:** DEVE recusar — previne um client malicioso registrado com múltiplos `redirect_uris` de redirecionar a autorização pra um destino e trocar o código usando outro.
3. **Reuso do MESMO `authorization_code` duas vezes:** a segunda tentativa DEVE falhar E revogar a conexão MCP que a primeira troca já havia liberado (OAuth 2.1 trata reuso de código como sinal de vazamento — a spec recomenda invalidar os tokens já emitidos a partir dele).
4. **Refresh token usado duas vezes (replay) depois de já ter rotacionado:** a segunda tentativa de usar um refresh token JÁ TROCADO por um novo deve falhar — e, pelo mesmo motivo do item 3 (sinal de token roubado), deve revogar toda a cadeia de conexões derivadas dele, não só recusar silenciosamente.
5. **Usuário sem a permissão `can_manage_api_tokens` chegando em `/mcp/autorizar`:** a tela precisa mostrar uma mensagem clara de "você não tem permissão para autorizar aplicativos" ANTES de deixar a pessoa escolher escopos de um `ScopePicker` que, por baixo, não vai conseguir conceder nada — nunca um formulário que parece funcional mas falha silenciosamente ao clicar em "Aprovar".

---

### Task 1: Migration — tabelas OAuth + PKCE util + RPCs de registro e emissão de código

**Files:**
- Create: `supabase/migrations/620_mcp_oauth.sql`
- Test: `supabase/tests/mcp_oauth_test.sql`

**Interfaces:**
- Consumes: `api_tokens` (schema existente), `create_mcp_connection(p_name,p_scopes,p_expires_in_days)` (migration 613, chamada pelo FRONTEND, não por esta migration), `check_rate_limit(p_key,p_max,p_window_seconds)` (já existente), `my_org_id()`/`auth.uid()` padrão já estabelecido.
- Produces:
  - `mcp_oauth_clients(client_id text PK, client_name text, redirect_uris text[], token_endpoint_auth_method text DEFAULT 'none', created_at timestamptz DEFAULT now())`
  - `mcp_oauth_authorization_codes(code_hash text PK, client_id text REFERENCES mcp_oauth_clients, redirect_uri text, code_challenge text, scopes text[], connection_id uuid, pending_token text, resource text, created_at timestamptz DEFAULT now(), expires_at timestamptz, used_at timestamptz)`
  - `mcp_oauth_refresh_tokens(token_hash text PK, client_id text REFERENCES mcp_oauth_clients, connection_id uuid, created_at timestamptz DEFAULT now(), expires_at timestamptz, revoked_at timestamptz, rotated_to text)`
  - `public.register_mcp_oauth_client(p_client_name text, p_redirect_uris text[]) RETURNS jsonb` — DCR, sem auth exigida.
  - `public.create_mcp_authorization_code(p_connection_id uuid, p_plaintext_token text, p_client_id text, p_redirect_uri text, p_code_challenge text, p_resource text) RETURNS text` — exige `auth.uid()`, chamada pelo FRONTEND depois de `create_mcp_connection` já ter criado a conexão.

- [ ] **Step 1: Escrever os testes que falham** (via `BEGIN;`/`ROLLBACK;`, mirror do padrão de `mcp_connections_test.sql` do Plano 1/N — orgs/usuários efêmeros via `auth.users` INSERT com `_direct_creation`)

```sql
-- R1: register_mcp_oauth_client sem nenhuma autenticacao (anon/sem JWT) funciona e devolve client_id+client_name+redirect_uris+token_endpoint_auth_method='none'
-- R2: redirect_uris com protocolo invalido (ex. "javascript:alert(1)", "http://evil.com") -> RAISE EXCEPTION, nenhum client criado
-- R3: redirect_uris aceita https:// e http://localhost / http://127.0.0.1, rejeita http:// de qualquer outro host
-- R4: client_id gerado e unico e imprevisivel (ex.: 'mcp_client_' || 32 hex de gen_random_bytes)
-- R5: rate limit do DCR: a Nª+1 chamada de register_mcp_oauth_client na mesma janela (mesmo IP/chave) -> RAISE EXCEPTION (defina o teto, ex. 20/hora por chave fixa de teste)
-- C1: create_mcp_authorization_code sem auth.uid() (chamada fora de sessao authenticated) -> RAISE EXCEPTION insufficient_privilege
-- C2: create_mcp_authorization_code com connection_id que NAO pertence ao usuario chamador -> RAISE EXCEPTION (nao revela se a conexao existe)
-- C3: create_mcp_authorization_code com client_id ou redirect_uri que nao corresponde a um client/redirect_uri registrado -> RAISE EXCEPTION
-- C4: create_mcp_authorization_code com sucesso -> devolve um code (string), e SELECT direto na tabela confirma code_hash (NAO o code em texto puro), pending_token = o texto plano passado, expires_at <= now() + interval '5 minutes', used_at IS NULL
-- C5: dono do connection_id (owner/admin da mesma org) tambem pode gerar o codigo para uma conexao criada por outro membro da equipe (mesma regra de create_mcp_connection) -- teste com 2 usuarios da mesma org
```

- [ ] **Step 2: Rodar e confirmar falha**

Run (via `dizpara_ssh.py dry_run --user supabase_admin`, ou equivalente direto contra o banco de dev/produção em transação descartável): `BEGIN; \i mcp_oauth_test.sql \g ROLLBACK;` (funções/tabelas não existem).

- [ ] **Step 3: Implementar `mcp_oauth_clients`/`mcp_oauth_authorization_codes`/`mcp_oauth_refresh_tokens`**

Todas as 3 tabelas: `REVOKE ALL ... FROM PUBLIC, anon, authenticated` + sem nenhum `GRANT` a `authenticated`/`anon` (só `service_role` toca essas tabelas diretamente — todo acesso passa pelas RPCs). RLS habilitada sem nenhuma policy (nega tudo por padrão, igual ao padrão de `mcp_oauth_clients` do catálogo de tools no Plano 2/N).

- [ ] **Step 4: Implementar `register_mcp_oauth_client`**

`SECURITY DEFINER`, `GRANT EXECUTE ... TO anon, authenticated, service_role` (precisa ser chamável por um client sem nenhuma sessão — é DCR). Valida cada `redirect_uri` com uma função auxiliar `_mcp_oauth_valid_redirect_uri(uri text) RETURNS boolean` (https, ou http+localhost/127.0.0.1, sem fragmento). Chama `check_rate_limit('mcp_oauth_register:' || <algo fixo, ex. 'global'>, 20, 3600)` antes de inserir (fail-closed: erro no rate limit = recusa). `client_id := 'mcp_client_' || encode(gen_random_bytes(16),'hex')`.

- [ ] **Step 5: Implementar `create_mcp_authorization_code`**

`SECURITY DEFINER`, `GRANT EXECUTE ... TO authenticated` (nunca `anon`/`service_role` — só uma sessão de usuário real chama isso). Valida `auth.uid()`, carrega `org_id` do perfil, confirma que `p_connection_id` existe em `api_tokens` com `org_id` = org do usuário E `kind='mcp'` (sem exigir `created_by = auth.uid()` — qualquer membro com `can_manage_api_tokens` pode gerar o código pra uma conexão da própria org, mesma regra de `revoke_api_token`). Valida `p_client_id`+`p_redirect_uri` contra `mcp_oauth_clients` (`redirect_uri = ANY(redirect_uris)`, correspondência exata). Gera `v_code := encode(gen_random_bytes(32),'hex')`, grava `code_hash := encode(sha256(convert_to(v_code,'UTF8')),'hex')`, `expires_at := now() + interval '5 minutes'`. Retorna `v_code` (texto plano, só essa vez).

- [ ] **Step 6: Rodar e confirmar sucesso**

Run: mesmo comando do Step 2.
Expected: PASS, R1-R5 e C1-C5.

- [ ] **Step 7: Commit**

```bash
git add supabase/migrations/620_mcp_oauth.sql supabase/tests/mcp_oauth_test.sql
git commit -m "feat(mcp): tabelas OAuth (clients/codes/refresh) + DCR + emissao de authorization_code"
```

---

### Task 2: RPCs de troca de token (redeem code, refresh, revoke) — a parte mais sensível do plano

**Files:**
- Modify: `supabase/migrations/620_mcp_oauth.sql` (mesma migration da Task 1 — ainda não aplicada em produção neste ponto do plano; adiciona as RPCs que faltam)
- Modify: `supabase/tests/mcp_oauth_test.sql`

**Interfaces:**
- Consumes: as 3 tabelas da Task 1; `revoke_api_token(p_token_id uuid)` (migration 567) — **ATENÇÃO:** essa função também exige `auth.uid()`, então as RPCs desta task que revogam uma conexão a partir do service_role (fluxo de troca de token, sem sessão de usuário) NÃO podem chamá-la — precisam fazer o `UPDATE api_tokens SET revoked_at=now()` diretamente, com a MESMA lógica de negócio (nunca sobrescrever um `revoked_at` já setado).
- Produces:
  - `public.redeem_mcp_authorization_code(p_code text, p_code_verifier text, p_client_id text, p_redirect_uri text, p_resource text) RETURNS jsonb` — `service_role` only. Devolve `{access_token, token_type:'bearer', expires_in, refresh_token, scope}` ou lança exceção com um `ERRCODE` que o Edge Function mapeia pro `error` OAuth certo (`invalid_grant`, etc. — ver Task 3).
  - `public.redeem_mcp_refresh_token(p_refresh_token text, p_client_id text) RETURNS jsonb` — `service_role` only, mesmo shape de retorno.
  - `public.revoke_mcp_oauth_token(p_token text, p_token_type_hint text) RETURNS void` — `service_role` only (RFC 7009-style: aceita um access_token OU refresh_token em texto puro, revoga o que encontrar; nunca erro se não achar nada — RFC 7009 exige 200 mesmo pra token desconhecido).

- [ ] **Step 1: Escrever os testes que falham**

```sql
-- X1: redeem_mcp_authorization_code com code_verifier correto (BASE64URL(SHA256(verifier)) == code_challenge armazenado) -> devolve access_token igual ao pending_token original, refresh_token novo, e a linha do codigo fica com used_at preenchido
-- X2: redeem com code_verifier ERRADO -> RAISE EXCEPTION (ERRCODE distinto para 'invalid_grant'), used_at continua NULL, a conexao NAO e revogada (ainda e um retry valido)
-- X3: redeem com redirect_uri diferente do usado em create_mcp_authorization_code -> RAISE EXCEPTION, mesma mensagem generica de X2 (nao revela qual campo bateu errado)
-- X3b: redeem com client_id diferente do client que gerou o codigo (ex.: outro client tentando resgatar um codigo que nao e dele) -> RAISE EXCEPTION, mesma mensagem generica (mesma classe de risco do Review Focus #2, so que pelo client em vez do redirect_uri)
-- X4: redeem com resource diferente do usado em create_mcp_authorization_code -> RAISE EXCEPTION
-- X5: redeem de um codigo ja expirado (expires_at no passado) -> RAISE EXCEPTION
-- X6 (Review Focus #3): redeem do MESMO codigo DUAS vezes -> a 2a falha, E a conexao MCP (api_tokens.id = connection_id) fica com revoked_at preenchido depois da 2a tentativa (reuso = sinal de vazamento)
-- X7: apos X1 ter sucesso, pending_token da linha fica NULL (o texto plano nao sobrevive a troca)
-- Y1: redeem_mcp_refresh_token com um refresh token valido -> devolve um access_token NOVO (uma nova linha em api_tokens, kind='mcp', mesmo nome/escopos da conexao original) e revoga a conexao ANTERIOR; o refresh token usado fica revoked_at preenchido e rotated_to aponta pro hash do novo
-- Y2 (Review Focus #4): usar um refresh token que JA foi trocado (rotated_to preenchido) -> RAISE EXCEPTION, E todas as conexoes da cadeia (original + as geradas por rotacoes anteriores ainda ativas) ficam revogadas
-- Y3: refresh token expirado (expires_at no passado) -> RAISE EXCEPTION, sem revogar nada (expiracao normal nao e sinal de vazamento)
-- Y4: client_id no refresh nao bate com o client_id original do refresh token -> RAISE EXCEPTION
-- Z1: revoke_mcp_oauth_token com um access_token real (dzp_mcp_...) -> a conexao correspondente fica revoked_at preenchido
-- Z2: revoke_mcp_oauth_token com um refresh_token real -> a linha correspondente fica revoked_at preenchido (a conexao associada NAO precisa ser revogada so por isso -- revogar o refresh nao revoga o access token ja emitido, mesma semantica OAuth padrao)
-- Z3: revoke_mcp_oauth_token com um token desconhecido/invalido -> RETURNS void sem erro (RFC 7009)
```

- [ ] **Step 2: Rodar e confirmar falha**

- [ ] **Step 3: Implementar `redeem_mcp_authorization_code`**

`SECURITY DEFINER`, `GRANT EXECUTE ... TO service_role` apenas (NUNCA `authenticated`/`anon` — chamada só pelo Edge Function com a service role key). Lookup por `code_hash := encode(sha256(convert_to(p_code,'UTF8')),'hex')`, `FOR UPDATE` na linha (evita corrida de redeem duplo simultâneo). Valida nessa ordem: existe e não expirou; `client_id`/`redirect_uri`/`resource` batem (os três contra os valores gravados por `create_mcp_authorization_code`); `used_at IS NULL`; PKCE: `encode(digest(convert_to(p_code_verifier,'UTF8'),'sha256'),'base64')` convertido pra base64url (sem `+`/`/`/padding) `=== code_challenge`. Em QUALQUER falha de PKCE/redirect/resource com o código AINDA não usado → erro simples, sem tocar `used_at`. Em sucesso: marca `used_at = now()`, zera `pending_token`, insere a linha em `mcp_oauth_refresh_tokens`, retorna o jsonb. Reuso (código com `used_at` já preenchido, Review Focus #3): **revoga** `api_tokens` do `connection_id` guardado antes de lançar a exceção.

- [ ] **Step 4: Implementar `redeem_mcp_refresh_token`**

`SECURITY DEFINER`, `GRANT EXECUTE ... TO service_role` apenas. Lookup por hash, `FOR UPDATE`. Se `rotated_to IS NOT NULL` (já usado antes — Review Focus #4): percorre a cadeia (`rotated_to` encadeado, ou mantenha um `root_connection_id`/array simples — decida a estrutura mais simples que permita achar TODAS as conexões derivadas da mesma árvore e revogá-las todas) e revoga cada `api_tokens` associado antes de lançar a exceção. Em sucesso: lê nome/escopos da conexão atual (`api_tokens` do `connection_id` armazenado), chama a MESMA lógica de criação de `create_mcp_connection` só que SEM a checagem de `auth.uid()` (extraia a lógica de criação de token em uma função auxiliar `_mcp_create_connection_row(p_org_id, p_created_by, p_name, p_scopes, p_expires_in_days) RETURNS jsonb` compartilhada entre `create_mcp_connection` — que chama essa auxiliar depois de validar `auth.uid()` — e `redeem_mcp_refresh_token` — que a chama direto, já que a prova de posse é o refresh token, não uma sessão), revoga a conexão anterior, insere um novo refresh token com `rotated_to` apontando pro anterior.

- [ ] **Step 5: Implementar `revoke_mcp_oauth_token`**

`SECURITY DEFINER`, `GRANT EXECUTE ... TO service_role`. Tenta achar por hash nas duas tabelas (access token: hash do `api_tokens.token_hash`; refresh: `mcp_oauth_refresh_tokens.token_hash`) — revoga o que achar, nunca lança erro se não achar nada.

- [ ] **Step 6: Rodar e confirmar sucesso**

- [ ] **Step 7: Commit**

```bash
git add supabase/migrations/620_mcp_oauth.sql supabase/tests/mcp_oauth_test.sql
git commit -m "feat(mcp): troca de authorization_code por token, rotacao de refresh token, revoke"
```

---

### Task 3: Endpoints OAuth no gateway (`_shared/mcp/oauth.ts` + desvio em `gateway.ts`)

**Files:**
- Create: `supabase/functions/_shared/mcp/oauth.ts`
- Create: `supabase/functions/_shared/mcp/pkce.ts`
- Create: `supabase/functions/_shared/mcp/oauth.test.ts`
- Create: `supabase/functions/_shared/mcp/pkce.test.ts`
- Modify: `supabase/functions/_shared/mcp/gateway.ts`
- Modify: `supabase/functions/_shared/mcp/gateway.test.ts`

**Interfaces:**
- Consumes: as RPCs das Tasks 1-2 (`register_mcp_oauth_client`, `redeem_mcp_authorization_code`, `redeem_mcp_refresh_token`, `revoke_mcp_oauth_token`); `verifyEdgeKey`/`assertAllowedOrigin` (já existentes em `gateway.ts`); `buildErrorResponse`-style helpers (reaproveitar o PADRÃO, não necessariamente a função — OAuth tem seu próprio formato de erro, ver abaixo).
- Produces:
  - `pkce.ts`: `export async function verifyPkce(verifier: string, challenge: string): Promise<boolean>` (SHA-256 + base64url, sem padding); `export function isValidCodeChallengeMethod(method: string): method is 'S256'`.
  - `oauth.ts`: `export function isOAuthPath(pathname: string): boolean`; `export async function handleOAuthRoute(sb: SupabaseLike, req: Request, url: URL, mcpBaseUrl: string): Promise<Response>` — despacha pelos 6 paths abaixo.
  - `gateway.ts`: `McpGatewayDeps` ganha um campo novo `mcpBaseUrl: string` (a URI canônica do servidor, pro `resource`/metadata — vem de `Deno.env.get('MCP_BASE_URL')` em `mcp-v1/index.ts`); `handle()` chama `isOAuthPath(url.pathname)` logo após `assertAllowedOrigin`, ANTES do `method !== 'POST'`.

- [ ] **Step 1: Escrever os testes que falham**

```ts
// pkce.test.ts
Deno.test('verifyPkce: verifier correto bate com o challenge S256 (vetor de teste da RFC 7636 Apendice B)')
Deno.test('verifyPkce: verifier errado nao bate')
Deno.test('isValidCodeChallengeMethod: so aceita literalmente "S256", rejeita "plain" e qualquer outro valor')

// oauth.test.ts (fakeSb no mesmo estilo de gateway.test.ts)
Deno.test('isOAuthPath: reconhece /.well-known/oauth-protected-resource, /.well-known/oauth-authorization-server, /oauth/register, /oauth/authorize, /oauth/token, /oauth/revoke (com ou sem prefixo /functions/v1/mcp-v1)')
Deno.test('isOAuthPath: NAO reconhece a raiz "/" (o path do JSON-RPC principal)')
Deno.test('GET /.well-known/oauth-protected-resource -> 200 JSON com resource igual a mcpBaseUrl e authorization_servers=[mcpBaseUrl]')
Deno.test('GET /.well-known/oauth-authorization-server -> 200 JSON com issuer, authorization_endpoint, token_endpoint, revocation_endpoint, registration_endpoint, code_challenge_methods_supported=["S256"], grant_types_supported inclui authorization_code e refresh_token, token_endpoint_auth_methods_supported=["none"]')
Deno.test('POST /oauth/register com redirect_uris validos -> 201 JSON {client_id, client_name, redirect_uris, token_endpoint_auth_method:"none"}')
Deno.test('POST /oauth/register com redirect_uri invalido -> 400 {error:"invalid_client_metadata"}')
Deno.test('GET /oauth/authorize com client_id/redirect_uri/code_challenge/code_challenge_method=S256/resource validos, SEM Bearer -> redireciona (302) para <frontend>/mcp/autorizar com os mesmos params na query')
Deno.test('GET /oauth/authorize com redirect_uri que NAO bate com o client registrado -> NUNCA redireciona (resposta de erro renderizada, nao 302), Review Focus implicito de Open Redirect')
Deno.test('GET /oauth/authorize com code_challenge_method != S256 ou ausente -> erro, nao redireciona')
Deno.test('POST /oauth/token grant_type=authorization_code com code/code_verifier/client_id/redirect_uri corretos -> 200 {access_token, token_type:"bearer", expires_in, refresh_token, scope}')
Deno.test('POST /oauth/token com code_verifier errado -> 400 {error:"invalid_grant"} (Review Focus #1)')
Deno.test('POST /oauth/token com redirect_uri diferente do authorize original -> 400 {error:"invalid_grant"} (Review Focus #2)')
Deno.test('POST /oauth/token grant_type=refresh_token com refresh_token valido -> 200 novo access_token+refresh_token')
Deno.test('POST /oauth/token grant_type=refresh_token com refresh_token ja rotacionado -> 400 {error:"invalid_grant"} (Review Focus #4)')
Deno.test('POST /oauth/token grant_type nao suportado -> 400 {error:"unsupported_grant_type"}')
Deno.test('POST /oauth/revoke com um token valido -> 200 vazio')
Deno.test('qualquer rota /oauth/* ou /.well-known/* NUNCA passa por extractBearerToken/authenticateToken -- confirmar que nenhuma chamada a validate_api_token acontece pro fakeSb nesses testes')
Deno.test('qualquer rota /oauth/* ainda exige x-app-key -- sem a chave de borda, 401 ANTES de chegar no despacho OAuth')
```

- [ ] **Step 2: Rodar e confirmar falha**

- [ ] **Step 3: Implementar `pkce.ts`**

`verifyPkce`: `const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))`, depois base64url-encode SEM padding (`btoa` + replace `+`/`/`/strip `=`, igual ao padrão `b64urlEncode` já usado em `_shared/api/http.ts` — reaproveitar essa função se for exportada, ou replicar o mesmo algoritmo).

- [ ] **Step 4: Implementar `oauth.ts`**

Formato de erro OAuth padrão (RFC 6749 §5.2, usado por `/oauth/token` e `/oauth/register`): `{ error: string, error_description?: string }`, `Content-Type: application/json`, nunca o envelope `{data,error,meta}` do REST nem o envelope JSON-RPC — é um formato próprio de terceiro padrão (OAuth), documentar isso explicitamente no cabeçalho do arquivo pra não confundir com os outros dois já existentes no projeto. `/oauth/authorize`'s erro (quando NÃO pode redirecionar com segurança) é uma página HTML simples ou JSON 400 — escolha JSON 400 por simplicidade (não há UI própria do backend). `/.well-known/oauth-protected-resource` e `/.well-known/oauth-authorization-server` só fazem GET, sem auth nenhuma.

- [ ] **Step 5: Modificar `gateway.ts`**

Inserir a checagem `isOAuthPath` entre `assertAllowedOrigin(req)` e o `if (req.method !== 'POST')`. Passar `sb`, `req`, `url`, `deps.mcpBaseUrl` pra `handleOAuthRoute`.

- [ ] **Step 6: Rodar e confirmar sucesso**

- [ ] **Step 7: Commit**

```bash
git add supabase/functions/_shared/mcp/oauth.ts supabase/functions/_shared/mcp/pkce.ts supabase/functions/_shared/mcp/oauth.test.ts supabase/functions/_shared/mcp/pkce.test.ts supabase/functions/_shared/mcp/gateway.ts supabase/functions/_shared/mcp/gateway.test.ts
git commit -m "feat(mcp): endpoints OAuth 2.1 (DCR, authorize, token, revoke, well-known) no gateway mcp-v1"
```

---

### Task 4: `mcp-v1/index.ts` ganha `mcpBaseUrl`

**Files:**
- Modify: `supabase/functions/mcp-v1/index.ts`

**Interfaces:**
- Consumes: `McpGatewayDeps.mcpBaseUrl` (Task 3).
- Produces: nada novo — só passa `Deno.env.get('MCP_BASE_URL') ?? ''` pro `createMcpGateway`.

- [ ] **Step 1: Modificar `mcp-v1/index.ts`** adicionando `mcpBaseUrl: Deno.env.get('MCP_BASE_URL') ?? ''` à chamada de `createMcpGateway`.
- [ ] **Step 2: `deno check supabase/functions/mcp-v1/index.ts`** — 0 erros.
- [ ] **Step 3: Commit**

```bash
git add supabase/functions/mcp-v1/index.ts
git commit -m "feat(mcp): injeta MCP_BASE_URL no gateway para os endpoints OAuth"
```

---

### Task 5: Tela de consentimento (`/mcp/autorizar`)

**Files:**
- Create: `src/features/api/components/mcp/McpConsentPage.tsx`
- Create: `src/features/api/components/mcp/__tests__/McpConsentPage.test.tsx`
- Modify: `src/app/App.tsx` (registra a rota)
- Modify: `src/features/api/lib/apiRpc.ts` (ou arquivo equivalente de camada RPC já usado pra `create_mcp_connection`/`list_grantable_api_scopes`, se existir um wrapper lá — senão chama `supabase.rpc` direto no componente, seguindo o padrão já usado por outras telas desta mesma feature)

**Interfaces:**
- Consumes: `ScopePicker` (`src/features/api/components/tokens/ScopePicker.tsx`, props `{value, onChange, grantable, disabled}`), `list_grantable_api_scopes()`, `create_mcp_connection(p_name,p_scopes,p_expires_in_days)`, `create_mcp_authorization_code(p_connection_id,p_plaintext_token,p_client_id,p_redirect_uri,p_code_challenge,p_resource)` (Task 1).
- Produces: a rota `/mcp/autorizar`, lendo `client_id`/`redirect_uri`/`scope`/`state`/`code_challenge`/`code_challenge_method`/`resource` da query string.

- [ ] **Step 1: Escrever o teste que falha**

```tsx
it('usuario sem can_manage_api_tokens ve mensagem de permissao, nunca o ScopePicker') // Review Focus #5
it('usuario com permissao ve o nome do client e os escopos pedidos pre-selecionados (dentro do que é grantable)')
it('aprovar chama create_mcp_connection depois create_mcp_authorization_code, depois redireciona o navegador para redirect_uri com code e state')
it('negar (botao "Cancelar") redireciona para redirect_uri com error=access_denied e o state original, sem chamar nenhuma RPC de criacao')
it('client_id/redirect_uri ausentes ou malformados na query -> mensagem de erro, nenhum formulario')
```

- [ ] **Step 2: Rodar e confirmar falha**

- [ ] **Step 3: Implementar `McpConsentPage`**

Lê a query string; se faltar algo essencial, mostra erro. Chama `list_grantable_api_scopes()`; se vazio, mostra "você não tem permissão para autorizar aplicativos — peça ao proprietário da conta" (Review Focus #5) e para aí, sem renderizar o `ScopePicker`. Senão, mostra nome do app (se não houver `client_name` disponível ainda — a tela pode buscar os dados do client via uma leitura pública simples, ou aceitar só o `client_id` cru na UI se não houver RPC de leitura pública; **decisão**: não criar uma RPC nova só pra isso — mostrar o `client_id` como identificador quando não houver nome amigável disponível é aceitável pra esta entrega). `ScopePicker` com `value` pré-selecionado = interseção entre o `scope` pedido na query e o `grantable`. Em "Aprovar": chama `create_mcp_connection('Conectado via <client_id ou nome>', escolhidos, 1)` → pega `{id, token}` → chama `create_mcp_authorization_code(id, token, client_id, redirect_uri, code_challenge, resource)` → `window.location.href = redirect_uri + '?code=' + code + '&state=' + state`. Em "Cancelar": `window.location.href = redirect_uri + '?error=access_denied' + (state ? '&state='+state : '')` sem tocar nenhuma RPC.

- [ ] **Step 4: Registrar a rota em `App.tsx`**

Dentro do bloco `<PrivateRoute>`, sem `PermissionRoute`, mesmo padrão comentado de `/conta` (`App.tsx:312-314`).

- [ ] **Step 5: Rodar e confirmar sucesso**

- [ ] **Step 6: Commit**

```bash
git add src/features/api/components/mcp/McpConsentPage.tsx src/features/api/components/mcp/__tests__/McpConsentPage.test.tsx src/app/App.tsx
git commit -m "feat(mcp): tela de consentimento OAuth /mcp/autorizar reaproveitando o ScopePicker"
```

---

### Task 6: Fim a fim — fluxo OAuth completo contra o gateway real

**Files:**
- Modify: `supabase/functions/_shared/mcp/oauth.test.ts` (extensão)

**Interfaces:**
- Consumes: tudo das Tasks 1-4.
- Produces: nada novo de produção — só prova, com `fakeSb` realista (mesmo padrão de `gateway.test.ts`), o fluxo completo: registrar client → gerar code (simulando o que o frontend faria, chamando a RPC diretamente) → trocar code por token → usar o access_token resultante num `tools/call` real contra o MESMO gateway (prova que o token emitido por OAuth é indistinguível de um criado pela tela de "API e Integrações") → refresh → token antigo não funciona mais depois do refresh (já que a conexão anterior foi revogada).

- [ ] **Step 1: Escrever os testes que falham**

```ts
Deno.test('fluxo completo: register -> authorize(redirect) -> token(code) -> tools/call com o access_token emitido funciona igual a uma conexao criada pela tela')
Deno.test('apos refresh bem-sucedido, o access_token ANTERIOR nao funciona mais em tools/call (conexao revogada)')
Deno.test('apos reuso de authorization_code (Review Focus #3), o access_token da 1a troca TAMBEM para de funcionar em tools/call')
```

- [ ] **Step 2: Rodar e confirmar falha**
- [ ] **Step 3: Ajustar o que for necessário pra fechar a lacuna (se houver)**
- [ ] **Step 4: Rodar e confirmar sucesso**
- [ ] **Step 5: Rodar a suíte Deno inteira (regressão)**

Run: `deno test --allow-env --allow-read --allow-write supabase/functions/`
Expected: PASS, nenhuma regressão em `_shared/api/*` nem no restante de `_shared/mcp/*`.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/mcp/oauth.test.ts
git commit -m "test(mcp): fluxo OAuth completo fim a fim contra o gateway real, incl. revogacao por reuso/refresh"
```

---

## Definition of Done

- Todas as 6 tasks com testes passando (Deno: `pkce.test.ts`, `oauth.test.ts`, `gateway.test.ts` estendido; Vitest: `McpConsentPage.test.tsx`; SQL: `mcp_oauth_test.sql` via dry-run `BEGIN/ROLLBACK` contra produção).
- `deno check` limpo em todo `_shared/mcp/*.ts` e `mcp-v1/index.ts`.
- Revisão de segurança (`security-reviewer`) focada nos 5 itens de Review Focus (todos envolvem roubo/reuso de credencial) — todo achado MAJOR/MINOR corrigido e reconfirmado por nova rodada.
- Revisão de banco (`database-reviewer`) na migration 620 inteira — atenção especial a `pending_token` (texto plano temporário) e às duas cadeias de revogação em cascata (reuso de code, replay de refresh).
- Revisão de código (`code-reviewer`) + `react-reviewer` (tela de consentimento).
- Deploy real (fora deste plano, mesmo padrão rigoroso do Plano 1/N e 2/N): migration 620 aplicada por dry-run antes; `_shared/mcp/{pkce,oauth}.ts` + `gateway.ts` atualizado + `mcp-v1/index.ts` deployados nessa ordem; `MCP_BASE_URL` configurado no ambiente; boot-health-check; teste ao vivo real do fluxo completo (registrar client de teste → autorizar com a conta do dono → trocar código → `tools/call` → refresh → revoke), limpando os artefatos de teste ao final.
