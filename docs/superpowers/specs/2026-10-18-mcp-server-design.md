# Design — Servidor MCP da DizPara

**Data:** 2026-10-18
**Status:** aprovado (plan mode, ExitPlanMode), pronto para plano de implementação detalhado.

## Intenção e por quê

A DizPara já expõe uma API pública REST completa (`api.dizpara.com/v1`): gateway `api-v1`
(Deno/Edge Function), 56 rotas em `_shared/api/routes/*`, tokens com 20 escopos, rate limit por
plano/classe, idempotência, guard de assinatura e webhooks de saída (migrations 565–593, ver
`docs/api/README.md`). Falta um jeito de um **assistente de IA** (Claude, ChatGPT, Cursor, VS Code,
n8n) operar a DizPara diretamente, sem o integrador escrever código de API — o padrão pra isso hoje
é o **MCP (Model Context Protocol)**.

Pedido do dono: servidor MCP **completo e funcional**, com autenticação, permissão granular por
ação (buscar/editar/apagar/disparar-pago/webhooks), quantidade por plano (Básico/Starter/Pro/
Business), liga/desliga (global e por organização), seguindo os padrões visuais e de qualidade do
projeto, com atualização de Billing/Landing/e-mails/upgrade-downgrade, documentação própria (como a
da API), rate limit pra não sobrecarregar o servidor, visão de superadmin (que também faltava pra
API/webhooks) e cuidado com filas/concorrência.

## Decisões já travadas com o dono

1. **Autenticação:** Bearer **+ OAuth 2.1 completo** (cobre dev-tools via header de um lado, e
   ChatGPT/conectores web via OAuth do outro).
2. **Conexão:** tipo próprio (não reusa tokens de API 1:1) — quota, escopos e liga/desliga
   independentes da API.
3. **Planos:** Starter (`inicial`), Pro e Business têm MCP; **Básico não** (gatilho de upgrade).
4. **Ações:** todas as categorias — ler, criar/editar, apagar, disparar/enviar (pago), gerenciar
   webhooks — cada uma travada pelo escopo correspondente, com presets seguros por padrão.
5. **Superadmin:** precisa enxergar e agir sobre API, webhooks **e** MCP (os dois primeiros tinham
   ficado de fora quando foram construídos).
6. **Filas/sobrecarga:** nenhuma tool pode martelar o backend; reusar os mecanismos de fila/rate
   limit já existentes, nunca criar um caminho paralelo.
7. **Definition of Done:** nenhuma task fecha com MAJOR/MINOR de revisor em aberto — fechamento
   confirmado por nova rodada do revisor ou teste, nunca por releitura do próprio código.
8. **Documentação:** `docs/mcp/` (padrão de `docs/api/`) + `README.md` da raiz + `.env.example` +
   changelog do sistema (`src/features/legal/Changelog.tsx`) anunciando a feature.

## Não-objetivos / fora de escopo nesta entrega

- Não vira "motor" novo: é um transporte sobre os handlers já existentes da API pública.
- Não muda preço de plano (MCP entra como feature incluída, não add-on pago).
- Não implementa a era "modern" do protocolo MCP (ver seção de versão abaixo) — alvo é a era
  clássica, amplamente adotada.
- Não cobre resources/prompts MCP ricos — só `tools/*` (o que o pedido do dono precisa: agir sobre
  a DizPara). `resources/list`/`prompts/list` respondem vazio.

## Pesquisa do protocolo (Fase 0) — decisão de versão

Fonte: `modelcontextprotocol.io`, consultado em 2026-10-18.

- A especificação evoluiu em eras: **"legacy"** (2024-11-05 HTTP+SSE deprecated; 2025-03-26 e
  2025-06-18 introduzem Streamable HTTP; 2025-11-25) usa **handshake por sessão**: `initialize` →
  `notifications/initialized` → `tools/list` / `tools/call`, com POST único (resposta JSON ou SSE
  por requisição), autorização por OAuth 2.1 (RFC 9728 Protected Resource Metadata **MUST**, RFC
  8414 Authorization Server Metadata **MUST** no client, RFC 7591 Dynamic Client Registration
  **SHOULD**, PKCE **MUST** no client).
- A versão **corrente** publicada é **2026-07-28** ("modern"): abandona sessão/handshake, manda a
  versão do protocolo em **cada requisição** (`_meta.io.modelcontextprotocol/protocolVersion` +
  header `MCP-Protocol-Version`), exige RPC `server/discover`, novos headers obrigatórios
  (`Mcp-Method`, `Mcp-Name`), remove o GET de stream e sessões, e muda como interações
  servidor→cliente funcionam (MRTR/`InputRequiredResult` em vez de requisições na stream SSE).
- **Decisão:** construir para a era **clássica** (`2025-06-18`, compatível com `2025-11-25`) como
  alvo v1 — é o que **todo cliente real hoje fala** (Claude Code, Claude Desktop, Cursor, VS Code,
  n8n, e o fluxo de conectores do Claude.ai/ChatGPT), e a própria spec classifica esse cenário
  explicitamente como o caso **"Dual-era server, Legacy client → Works"** da sua matriz de
  compatibilidade. A versão 2026-07-28 tem ~2,5 meses e nenhum cliente-alvo a adotou ainda.
- **Implicação prática:** o gateway responde ao handshake clássico — `initialize` devolve
  `protocolVersion: "2025-06-18"`, `capabilities.tools`, `serverInfo`; aceita
  `notifications/initialized`; serve `tools/list`/`tools/call`/`ping` via POST único, resposta
  `application/json` (sem streaming — nenhuma tool do catálogo precisa de progresso incremental).
  Fica documentado aqui como **débito consciente, não esquecimento**: se/quando clientes-alvo
  migrarem para a era moderna, uma fase futura adiciona suporte dual-era (detecção via tentativa de
  requisição moderna + inspeção do corpo de erro 400, conforme a própria spec descreve).
- Checklist de segurança do transporte (válido nas duas eras): validar `Origin` (defesa contra DNS
  rebinding — não aplicável tal qual no nosso caso porque o servidor é sempre remoto atrás do
  Cloudflare, mas a validação de header continua barata e vale manter), nunca bindar em interfaces
  abertas sem autenticação, Bearer **sempre** em `Authorization: Bearer`, nunca em query string.

## Arquitetura

```
Cliente IA (Claude/ChatGPT/Cursor/VS Code/n8n)
      │  Streamable HTTP (JSON-RPC 2.0, era clássica)  +  Bearer dzp_mcp_...  ou  OAuth 2.1
      ▼
Cloudflare  mcp.dizpara.com/v1  → rewrite /functions/v1/mcp-v1  (injeta apikey + x-app-key=MCP_EDGE_SECRET)
      ▼
Edge Function  mcp-v1/index.ts  (entrada fina, igual api-v1)
      ▼
_shared/mcp/gateway.ts  ── reusa ──►  _shared/api/{auth,rate-limit,idempotency,http,validate}.ts
      │                                 + check_subscription_active + validate_api_token(kind='mcp')
      │  dispatch JSON-RPC: initialize / notifications/initialized / ping / tools/list / tools/call
      ▼
_shared/mcp/tools.generated.ts  (manifesto: tool → RouteDef, input JSON Schema, categoria, escopo)
      ▼
compileRoutes()/matchRoute() + def.handler(ApiContext sintético)  ──►  mesmas RPCs/Edge Functions da UI
```

### Princípio inegociável

O servidor MCP é **só um novo transporte** sobre os **mesmos handlers** da API
(`_shared/api/routes/*`). `tools/call` monta um `ApiContext` e chama o mesmo `def.handler(ctx)` que
a rota REST usa — cota, limite de plano, automação, auditoria, isolamento por `org_id`, filtro LGPD
(`lgpd_erased_at`) e `assertCanExportLeads` saem de graça e idênticos à API e à tela. Nenhuma
divergência é aceitável (é a armadilha nº 1 documentada em `CLAUDE.md`: "lógica perdida em motor
irmão").

Fonte única sempre: escopos no DB (`api_token_allowed_scopes()`) + espelho TS + teste de paridade;
limites no CASE `plan_resource_limit` (migration 566, **colar o CASE inteiro vivo**, nunca reescrever
parcial) + espelho + teste; manifesto de tools gerado do mesmo contrato que gera o `openapi.json` +
teste de snapshot.

Toda função SQL nova: `REVOKE ALL ... FROM PUBLIC, anon, authenticated` + `GRANT ... TO
service_role` (+`authenticated` se RPC de UI) + `assert_org_payment_ok()` nas de escrita + `NOTIFY
pgrst`. Migrations com dry-run `BEGIN/ROLLBACK` e `has_function_privilege`/`has_column_privilege`
nas 4 roles, lendo a definição **viva** via `pg_get_functiondef` antes de qualquer `CREATE OR
REPLACE`. Runtime é **Deno**, não Node — implementar o protocolo MCP direto, sem SDK Node. Timeout
de 60 s por requisição.

## Catálogo de tools (categorias → escopo)

| Categoria | Escopos-base | Exemplos de tool | Preset padrão |
|---|---|---|---|
| Ler | `*:read`, `pipeline:read`, `org:read` | `dizpara_leads_search`, `dizpara_campaigns_list` | ligado |
| Criar/editar | `*:write`, `pipeline:write` | `dizpara_leads_update`, `dizpara_leads_stage_move` | opcional |
| Apagar | `leads:delete` + dono/admin | `dizpara_leads_delete`, `dizpara_groups_delete` | **desligado** |
| Disparar/pago | `campaigns:send`, `leads:capture` | `dizpara_campaigns_dispatch`, `dizpara_leads_search_capture` | **desligado**, idempotência obrigatória |
| Webhooks | `webhooks:manage` (owner/admin) | `dizpara_webhooks_create` | opcional |

Nomes de tool com prefixo `dizpara_` — evita colisão com o nó MCP-cliente já existente no editor de
fluxos (`src/features/automations/.../McpToolNode.tsx`, que **consome** MCPs externos; conceito
oposto ao que construímos aqui).

## Itens que dependem do dono (fora do código)

- DNS/Cloudflare do subdomínio `mcp.dizpara.com` + Transform Rule + secrets (`MCP_EDGE_SECRET` +
  segredos OAuth).
- `VITE_MCP_BASE_URL` no Easypanel **e** `ARG`+`ENV` no Dockerfile (armadilha das `VITE_*`).
- Jurídico/LGPD: conectar um cliente MCP compartilha dados da org com o provedor de IA escolhido
  pelo cliente — avaliar menção em Termos/Privacidade e aviso na tela de consentimento.
- Confirmar números de quota/rate por plano propostos (ver plano de implementação).
- Aprovar o rollout (master-switch começa desligado; abrir primeiro para a org do dono).

## Referência

O plano de implementação detalhado, fase a fase, com arquivos e migrations concretos, vive em
`docs/superpowers/plans/2026-10-18-mcp-server-plan.md`.
