# OAuth 2.1 do servidor MCP

Fluxo completo de autorização usado por clientes que **não** guardam um token Bearer colado manualmente (Claude.ai, ChatGPT e qualquer cliente MCP compatível com OAuth). Implementa Dynamic Client Registration (RFC 7591), Protected Resource Metadata (RFC 9728), Authorization Server Metadata (RFC 8414), PKCE S256 obrigatório (OAuth 2.1) e revogação (RFC 7009).

> Para conectar via token Bearer direto (Claude Code, Cursor, n8n), **não precisa de nada disto** — ver [`README.md`](./README.md#como-conectar).

---

## Descoberta (`.well-known`)

```
GET /.well-known/oauth-protected-resource
GET /.well-known/oauth-authorization-server
```

Servidos pela mesma função `mcp-v1`, **sem exigir `Authorization`** (um cliente ainda não autenticado precisa conseguir descobrir o servidor). O documento de authorization server anuncia:

```json
{
  "grant_types_supported": ["authorization_code", "refresh_token"],
  "code_challenge_methods_supported": ["S256"],
  "registration_endpoint": ".../oauth/register",
  "authorization_endpoint": ".../oauth/authorize",
  "token_endpoint": ".../oauth/token",
  "revocation_endpoint": ".../oauth/revoke"
}
```

> `resource` só é preenchido quando `MCP_BASE_URL` está configurada — hoje vazia de propósito (Fase 8 pendente), então um cliente não descobre o servidor antes de `mcp.dizpara.com` existir.

Em qualquer resposta 401 do gateway (`tools/call` sem Bearer válido), o header `WWW-Authenticate` aponta para o resource metadata, permitindo que o cliente inicie a descoberta sozinho.

---

## 1. Registro dinâmico de cliente (DCR)

```
POST /oauth/register
{ "client_name": "Claude", "redirect_uris": ["https://claude.ai/api/mcp/callback"] }
```

- Só clientes **públicos** (`token_endpoint_auth_method: "none"`) — PKCE é obrigatório, não há client secret.
- Devolve `client_id` (não há segredo para vazar).
- **Rate limit por IP**: 5 registros/hora (`REGISTER_IP_RATE_LIMIT_MAX`/`_WINDOW_SECONDS` em `oauth.ts`) — camada adicional ao balde global (`mcp_oauth_register:global`, 20/hora, já na migration 620), confirmado ao vivo (a 4ª tentativa na mesma hora foi bloqueada em produção).

## 2. Autorização (consentimento do usuário)

```
GET /oauth/authorize?client_id=...&redirect_uri=...&code_challenge=...&code_challenge_method=S256&scope=...
```

- `code_challenge_method` **tem** que ser `S256` — qualquer outro valor (incluindo `plain`) é rejeitado com `400 invalid_request`.
- O gateway redireciona o navegador para a tela de consentimento do app (`/mcp/autorizar`), que valida `client_id`/`redirect_uri` contra o registro da Fase 1 (guard de open-redirect) e mostra o `ScopePicker` para o usuário escolher os escopos concedidos.
- Ao aprovar, o app chama a RPC que cria a conexão MCP + emite o `authorization_code` e redireciona de volta ao `redirect_uri` do cliente com `?code=...`.
- **Rate limit por client_id**: 90 tentativas/5min (`AUTHORIZE_RATE_LIMIT_MAX`/`_WINDOW_SECONDS`) — estourar nunca redireciona (só o caminho 100% validado monta um `Response` de redirect), devolve erro JSON puro.
- O `authorization_code` expira em **5 minutos** e é **uso único** (`mcp_oauth_authorization_codes.expires_at`/`used_at`).

## 3. Troca por token

```
POST /oauth/token
grant_type=authorization_code&code=...&code_verifier=...&client_id=...&redirect_uri=...&resource=...
```

ou

```
POST /oauth/token
grant_type=refresh_token&refresh_token=...&client_id=...
```

- PKCE é verificado de forma **autoritativa dentro da RPC** (`redeem_mcp_authorization_code`, migration 620) — a checagem no gateway antes disso é só sintática (confere se o método é literalmente `S256`).
- Sucesso devolve um **access token** = o próprio token de conexão MCP (`dzp_mcp_...`), validado depois por `validate_api_token` exatamente como qualquer outra conexão.
- **Access token: expira em 1 dia.** **Refresh token: expira em 90 dias**, com **rotação obrigatória a cada uso** — o refresh token anterior é invalidado no mesmo instante em que o novo é emitido.
- **Detecção de roubo de token**: cada linhagem de refresh tokens compartilha um `chain_id`. Reusar um refresh token **já rotacionado** (sinal clássico de token roubado/replay) revoga **toda a cadeia** — não só o token mais recente — derrubando a conexão inteira.
- **Rate limit por client_id**: 90 tentativas/5min, mesmo padrão do `/authorize`.

## 4. Revogação

```
POST /oauth/revoke
{ "token": "...", "client_id": "..." }
```

RFC 7009 — revoga a conexão associada (access ou refresh token). Mesmo efeito de revogar a conexão pela tela do app.

---

## Tabelas (migration 620)

| Tabela | Conteúdo | RLS |
|---|---|---|
| `mcp_oauth_clients` | Registros DCR (`client_id`, `redirect_uris`, sempre `token_endpoint_auth_method='none'`) | Ligada, zero policies — só `service_role` |
| `mcp_oauth_authorization_codes` | Codes de 5 min, uso único, `code_hash` (nunca o code em claro) | Ligada, zero policies — só `service_role` |
| `mcp_oauth_refresh_tokens` | Cadeia de rotação (`chain_id`, `rotated_to`), `token_hash` | Ligada, zero policies — só `service_role` |

Todo acesso de `authenticated`/`anon` passa pelas RPCs `SECURITY DEFINER` (`register_mcp_oauth_client`, `create_mcp_authorization_code`, `redeem_mcp_authorization_code`, `redeem_mcp_refresh_token`, `revoke_mcp_oauth_token`) — nunca direto nas tabelas. Limpeza automática via cron (codes/tokens expirados).

## Segurança

- PKCE S256 obrigatório em todo o fluxo — nunca `plain`, nunca opcional.
- Nenhum client secret existe (clientes públicos) — a prova de posse é inteiramente o `code_verifier`/refresh token.
- Nenhum código/token é armazenado em claro — só hash (`code_hash`/`token_hash`), igual aos tokens de API/MCP via Bearer.
- Reuso de authorization code ou de refresh token rotacionado revoga a credencial/cadeia inteira, não apenas rejeita a tentativa.
- Rate limit em 3 camadas independentes: balde global de DCR, balde por IP de DCR, balde por `client_id` de `/authorize` e `/token`.

Ver também [`README.md`](./README.md) (visão geral, tools, cotas) e o plano mestre em [`docs/superpowers/plans/2026-10-18-mcp-server-plan.md`](../superpowers/plans/2026-10-18-mcp-server-plan.md) (Fase 2).
