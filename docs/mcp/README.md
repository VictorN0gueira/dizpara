# Servidor MCP do DizPara

Servidor [MCP](https://modelcontextprotocol.io) (Model Context Protocol) remoto para conectar um assistente de IA (Claude Code, Cursor, Claude.ai, ChatGPT, n8n) diretamente aos dados da sua organização — os mesmos dados e a mesma cota da [API pública](../api/README.md), só que como **tools** que um agente de IA pode chamar.

- **Transporte:** Streamable HTTP, JSON-RPC 2.0 (`initialize`, `tools/list`, `tools/call`)
- **Autenticação:** token Bearer direto (Claude Code, Cursor, n8n) **ou** OAuth 2.1 (Claude.ai, ChatGPT — login na hora, sem copiar token)
- **Disponível em:** Starter, Pro e Business (o plano Básico não inclui MCP — ver [Cotas e limites](#cotas-e-limites))
- **Gerenciar no app:** menu **API e Integrações → MCP** — criar/revogar conexões, ligar/desligar, instruções por cliente
- **Manifesto de tools (máquina-legível):** [`tools.json`](./tools.json) — gerado automaticamente a partir da mesma referência tipada que alimenta [`docs/api/openapi.json`](../api/openapi.json), então o que o MCP expõe **nunca diverge** da API REST documentada

> **Princípio de projeto (igual à API pública):** não existe um motor paralelo. Cada tool é a mesma rota da API pública, chamada pelo mesmo handler — a mesma cota, o mesmo limite de plano, a mesma auditoria e o mesmo isolamento por organização. Uma tool que cria um lead gasta a cota mensal de captura exatamente como a tela "Buscar leads"; uma tool que dispara campanha gasta a cota de campanhas WhatsApp.

---

## Como conectar

### Claude Code, Cursor, VS Code, n8n (token direto)

1. No app: **API e Integrações → MCP → Criar conexão**. Escolha os escopos (menor privilégio — a tool nunca pode mais do que você pode na tela) e a validade.
2. Copie o token na hora (**nunca mais é mostrado**) e cole no comando/arquivo que o app já gera pra você:

   ```bash
   claude mcp add --transport http dizpara https://mcp.dizpara.com --header "Authorization: Bearer dzp_mcp_SEU_TOKEN"
   ```

   ```json
   // .cursor/mcp.json (ou mcp.json equivalente do seu cliente)
   { "mcpServers": { "dizpara": { "url": "https://mcp.dizpara.com", "headers": { "Authorization": "Bearer dzp_mcp_SEU_TOKEN" } } } }
   ```

3. O cliente chama `initialize` e `tools/list` sozinho; as tools aparecem com o prefixo `dizpara_`.

> ⚠️ **A URL pública `mcp.dizpara.com` depende de configuração de infraestrutura (Cloudflare) ainda pendente nesta data** — ver [Fase 8](#fase-8-pendente-infraestrutura). A conexão já pode ser criada e gerenciada no app hoje; só a chamada de um cliente **externo** (fora do app) espera essa configuração.

### Claude.ai, ChatGPT (OAuth 2.1, sem copiar token)

Esses clientes descobrem o servidor sozinhos por `.well-known/oauth-authorization-server` e `.well-known/oauth-protected-resource`, registram-se via DCR (RFC 7591) e levam você para uma tela de consentimento dentro do app (`/mcp/autorizar`) pra aprovar os escopos — sem copiar nenhum token. Fluxo completo: [`oauth.md`](./oauth.md).

### n8n via MCP Client (nó dedicado)

Nó **MCP Client** → Server URL `https://mcp.dizpara.com` → Authentication: Header Auth → `Authorization: Bearer dzp_mcp_SEU_TOKEN` (mesmo token de conexão de cima).

---

## Categorias de tool e escopos

Cada tool exige o mesmo escopo que a rota de API equivalente ([lista completa em `docs/api/README.md#escopos`](../api/README.md#escopos)) — uma conexão MCP escolhe os escopos do mesmo seletor usado pelos tokens de API. Categorias (campo `category` em [`tools.json`](./tools.json)):

| Categoria | O que é | Exemplo |
|---|---|---|
| `read` | Consulta, nunca altera nada | `dizpara_leads_list`, `dizpara_me_get` |
| `write` | Cria ou edita um recurso | `dizpara_leads_create`, `dizpara_forms_update` |
| `action` | Dispara um efeito (pausar campanha, mover lead de etapa) | `dizpara_campaigns_pause` |
| `danger` | Destrutivo, exige escopo de exclusão explícito | `dizpara_leads_delete` |
| `admin` | Só owner/admin (tags, webhooks) | `dizpara_webhooks_create` |

Hoje são **56 tools** (1 por rota da API pública, prefixo `dizpara_` trocando `/`/`:` por `_`) — a mesma lista do menu **API e Integrações → Referência**. Distribuição por categoria: 22 `read`, 18 `write`, 9 `admin`, 6 `action`, 1 `danger`. Por classe de rate limit: 29 `write`, 25 `read`, 2 `send` (ver [Rate limits](#rate-limits-e-cota)). Só a tool `dizpara_me_get` não exige nenhum escopo (dados do próprio token).

### Presets de escopo

Mesmos 3 atalhos da tela de criar token de API: **Somente leitura** (todos os escopos `*:read`/`*:submit` que você pode conceder), **Leitura e escrita** (inclui `*:write`, nunca inclui disparo/captura/exclusão) e **Selecionar tudo permitido**. Escopos que consomem cota do plano (`leads:capture`, `leads:write`, `campaigns:send`, `forms:submit`) aparecem marcados na tela, mesmo dentro de um preset.

---

## Rate limits e cota

Cada tool herda a classe de rate limit da rota REST equivalente (mesmas tabelas de `docs/api/README.md`): `read` (consulta), `write` (criação/edição) e `send` (disparo de campanha/captura de lead). O limite é por conexão **e** por organização (balde agregado) — uma conexão MCP abusiva nunca consome o limite de outra conexão/token da mesma org, mas a org tem um teto agregado comum à API e ao MCP.

Toda chamada de tool que gasta cota (`leads:capture`, `campaigns:send`, etc.) consome **a mesma cota mensal** mostrada em `dizpara_me_get` e na tela do app — não existe cota separada para o MCP. Tools de lista em massa de leads (`dizpara_leads_list`, `dizpara_groups_members_list`, etc.) exigem o mesmo escopo `leads:read` **e** a permissão "Exportar leads" do dono da conexão, igual à API REST.

---

## Cotas de conexão (plano)

Conexões MCP contam como um recurso **próprio**, separado dos tokens de API (mesma organização pode ter os dois tipos, cada um com seu limite):

| Plano | Conexões MCP |
|---|---|
| Básico | — (não incluído) |
| Starter | 1 |
| Pro | 3 |
| Business | 10 |

Downgrade de plano **não revoga** conexões existentes: só as **N mais antigas** (até o novo limite) continuam valendo; as demais ficam suspensas (nunca deletadas) até você revogar uma ou fazer upgrade — mesma regra já usada para tokens de API e endpoints de webhook.

---

## Segurança

- **Menor privilégio por conexão**: cada conexão MCP tem os escopos escolhidos na criação, nunca mais do que o dono dela pode fazer na tela — reavaliado a cada chamada (perder a permissão no app invalida a tool na hora).
- **O DizPara guarda só o hash do token** (`dzp_mcp_` + 64 hex) — perdeu? Revogue e crie outro.
- **Revogar vale imediatamente**, com registro no histórico de atividades da organização.
- **Liga/desliga por organização**: qualquer admin pode desligar o MCP da própria org a qualquer momento (API e Integrações → MCP) sem revogar as conexões — ao religar, elas voltam a valer.
- **Rollout controlado**: o MCP também tem um interruptor global da plataforma (fora do controle da organização) — enquanto não estiver liberado pra todo mundo, a tela mostra "em acesso antecipado".
- **Compartilhar dados com um provedor de IA de terceiro é uma decisão sua**: ao conectar Claude.ai/ChatGPT/Cursor, os dados que a tool devolve trafegam para esse provedor — escolha os escopos com essa consciência.

---

## Operação (equipe DizPara)

- Plano mestre completo (11 fases): [`docs/superpowers/plans/2026-10-18-mcp-server-plan.md`](../superpowers/plans/2026-10-18-mcp-server-plan.md). Spec: [`docs/superpowers/specs/2026-10-18-mcp-server-design.md`](../superpowers/specs/2026-10-18-mcp-server-design.md).
- Código: gateway `supabase/functions/mcp-v1/` + `supabase/functions/_shared/mcp/` (`jsonrpc.ts`, `dispatch.ts`, `gateway.ts`, `pkce.ts`, `oauth.ts`, `tools.generated.ts`); manifesto gerado de `src/features/api/lib/mcpTools.ts` (teste `__tests__/mcpTools.test.ts`, regenerar com `UPDATE_MCP_TOOLS=1 pnpm exec vitest run src/features/api/lib/__tests__/mcpTools.test.ts` — isso também atualiza [`tools.json`](./tools.json)).
- Banco: migration 613 (`api_tokens.kind`, limite de conexões MCP, interruptor global/por org) + migrations 620–623 (OAuth 2.1 completo + visão do superadmin).
- Fluxo OAuth 2.1 completo (PKCE, DCR, tela de consentimento, rotação de refresh token): [`oauth.md`](./oauth.md).
- Variáveis de ambiente novas: ver [`docs/ENV.md`](../ENV.md#mcp).
- Painel de superadmin: **Sistema → Integrações** (totais da plataforma) e **Organizações → [org] → Integrações** (tokens/conexões/webhooks daquela org, com ação de revogar/desativar/desligar).
- Deploy: mesmo runbook da API — [`docs/runbooks/deploy-backend-vps.md`](../runbooks/deploy-backend-vps.md) — suba **todo** o `_shared/mcp/` antes do `index.ts`.

### Fase 8 (pendente infraestrutura)

O subdomínio `mcp.dizpara.com` ainda não está configurado no Cloudflare (Transform Rule injetando `apikey` + `x-app-key=MCP_EDGE_SECRET`, mesmo padrão de [`docs/api/cloudflare-setup.md`](../api/cloudflare-setup.md)). Até lá:
- O gateway **já está no ar** e funciona de ponta a ponta (testado com `register`→`authorize`→`token`→`tools/call`→`refresh`→`revoke` reais contra produção) — só não é alcançável por um cliente de terceiro de verdade, porque a chave de borda própria do MCP (`MCP_EDGE_SECRET`) só é injetada por essa regra do Cloudflare.
- `MCP_BASE_URL` fica **vazia de propósito** no ambiente — `.well-known/*` devolve `resource=""`, inofensivo até a Fase 8 existir (nenhum cliente real descobre o servidor antes do subdomínio existir).
- Criar/listar/revogar conexões e ligar/desligar o MCP da organização **já funcionam hoje**, dentro do app.
