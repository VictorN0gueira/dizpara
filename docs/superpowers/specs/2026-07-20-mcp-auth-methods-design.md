# Ferramenta MCP — Múltiplos Métodos de Autenticação — Design

## Contexto

A ferramenta MCP, já em produção, só suporta dois modos de autenticação com o servidor remoto: nenhum, ou `Authorization: Bearer <token>`. O usuário quer o mesmo leque de opções de um sistema de referência: **Sem autenticação, Bearer token, Basic, Headers customizados e OAuth** (4 métodos de credencial, além de "nenhum").

## Escopo do OAuth (validado com o usuário)

Só o fluxo **Client Credentials** (servidor-a-servidor: `client_id` + `client_secret` + `token_url` → troca por um access token, sem interação de navegador/consentimento do usuário). É o único fluxo OAuth que faz sentido numa Edge Function sem UI de login. Authorization Code (com redirecionamento/consentimento) fica fora de escopo.

## Arquitetura

### Banco de dados (nova migration)

`mcp_servers` ganha:
- `auth_type text NOT NULL DEFAULT 'none' CHECK (auth_type IN ('none','bearer','basic','custom_headers','oauth_client_credentials'))`.
- `vault_secret_id uuid` (já existe) — passa a guardar o segredo específico de cada tipo:
  - `bearer`: o token, como já funciona hoje.
  - `basic`: a string `"usuário:senha"` (codificada em base64 na hora da chamada, não no armazenamento).
  - `custom_headers`: um JSON serializado `[{"name": "...", "value": "..."}, ...]`.
  - `oauth_client_credentials`: um JSON serializado `{"client_secret": "..."}`.
- `oauth_token_url text`, `oauth_client_id text`, `oauth_scope text` (nullable, só usados quando `auth_type = 'oauth_client_credentials'`) — não são segredo, ficam em colunas normais.

### Backend (`_shared/mcpClient.ts`)

Uma função `buildAuthHeaders(server, decryptedSecret)` centraliza a montagem dos headers de requisição conforme `auth_type`:
- `none`: nenhum header extra.
- `bearer`: `Authorization: Bearer <secret>` (comportamento já existente, sem mudança).
- `basic`: `Authorization: Basic <base64(secret)>`.
- `custom_headers`: aplica cada par `{name, value}` do JSON decifrado como header literal.
- `oauth_client_credentials`: antes da chamada MCP, faz um POST pro `oauth_token_url` com `grant_type=client_credentials`, `client_id`, `client_secret` (decifrado do Vault) e `scope` (se houver), recebe um access token, usa `Authorization: Bearer <access_token>`. **Sem cache de token entre chamadas** — cada chamada busca um token novo, mesmo princípio já usado pro handshake MCP (sem estado entre requisições).

`save-mcp-server` valida os campos obrigatórios de cada `auth_type` antes de gravar (ex: `basic` exige usuário+senha, `oauth_client_credentials` exige os 3 campos de OAuth).

### Frontend

O formulário "+ Adicionar servidor" (em `McpToolConfigPanel.tsx`) ganha um seletor de 5 opções (Sem autenticação / Bearer token / Basic / Headers custom / OAuth), no mesmo estilo do print de referência do usuário. Cada opção mostra só os campos relevantes:
- **Sem autenticação**: nenhum campo, mensagem "Endpoint público — não envia credencial."
- **Bearer token**: 1 campo (token).
- **Basic**: 2 campos (usuário, senha).
- **Headers custom**: lista dinâmica de pares nome/valor, com botão "+ Adicionar header".
- **OAuth**: 4 campos (Client ID, Client Secret, Token URL, Scope — opcional).

## Segurança

- Todo segredo (token, senha, headers customizados, client secret) vai pro Vault, nunca em texto puro na tabela — mesmo padrão já estabelecido.
- Para OAuth, o `client_secret` é sensível e vai pro Vault; `client_id`/`token_url`/`scope` não são segredo e ficam em colunas normais (mesmo racional de `ai_agent_credentials` guardar `provider`/`name` em texto puro, só a chave em si no Vault).
- `save-mcp-server` continua restrita a `owner`/`admin`.

## Testes

- `buildAuthHeaders`: função pura, testável isoladamente pra cada um dos 5 `auth_type` sem precisar de rede — casos: `none` sem headers, `bearer` monta o header certo, `basic` codifica em base64 corretamente, `custom_headers` aplica múltiplos pares, `oauth_client_credentials` (só a parte de montar o header final a partir de um access token já obtido — a troca de token em si não é testável sem rede real).
- Validação de campos obrigatórios por `auth_type` em `save-mcp-server`: função pura, testável — casos: `basic` sem senha rejeitado, `oauth_client_credentials` sem `token_url` rejeitado, etc.
- Teste manual pós-deploy: cadastrar um servidor de teste com cada um dos 5 métodos (usando um servidor MCP de teste que aceite cada tipo, ou mocks reais quando disponíveis), confirmar handshake bem-sucedido em cada caso.

## Deploy

Mesmo procedimento manual via SSH (migration + `_shared/mcpClient.ts` + `save-mcp-server` atualizados) + frontend via git push + Easypanel.

## Escopo explicitamente fora deste projeto

- OAuth Authorization Code (fluxo com navegador/consentimento) — só Client Credentials.
- Cache/refresh de access token OAuth entre chamadas — busca um token novo a cada chamada, sempre.
- Editar a autenticação de um servidor já cadastrado — v1 só permite cadastrar novo; trocar o método exige apagar e recriar (mesmo padrão simplificado já usado pelas credenciais de IA).
