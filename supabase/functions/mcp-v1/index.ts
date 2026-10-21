// Edge Function: mcp-v1 -- gateway MCP (JSON-RPC 2.0) do DizPara.
//
// Toda a lógica (auth, rate limit, idempotência, auditoria, despacho) vive em
// _shared/mcp/gateway.ts e reaproveita as MESMAS rotas compiladas da API REST
// (_shared/api/routes). Aqui só se liga o ambiente.
//
// DEPLOY: este arquivo importa vários módulos de _shared/ -- suba TODOS antes
// do index.ts (CLAUDE.md: _shared não acompanha o index.ts) e confira md5 contra
// o servidor.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { createMcpGateway } from '../_shared/mcp/gateway.ts'
import { MCP_TOOLS } from '../_shared/mcp/tools.generated.ts'
import { allRoutes } from '../_shared/api/routes/index.ts'
import { compileRoutes } from '../_shared/api/router.ts'

const sb = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  { auth: { persistSession: false, autoRefreshToken: false } },
)

// Compila no boot: rota duplicada / path malformado derruba o worker AQUI (o
// boot-health-check do deploy pega), nunca em runtime de request. createMcpGateway
// também confere aqui o catálogo (tools.generated.ts) contra as rotas vivas
// (escopo/classe de rate limit/idempotência): mudou uma rota em _shared/api/routes
// sem regenerar o catálogo, ESTE worker não sobe -- suba os dois juntos.
// Chave de borda PRÓPRIA do MCP (MCP_EDGE_SECRET), injetada só pelo Cloudflare.
// NÃO reaproveitar API_EDGE_SECRET (isolamento entre os dois gateways) nem
// APP_AUTH_SECRET (vai no bundle público). Vazia = nega tudo (fail-closed).
const handle = createMcpGateway({
  sb,
  routes: compileRoutes(allRoutes),
  tools: MCP_TOOLS,
  appSecret: Deno.env.get('MCP_EDGE_SECRET') ?? '',
  // URI canônica deste servidor MCP (RFC 8707 resource indicator + metadata OAuth,
  // _shared/mcp/oauth.ts, Task 3) -- ex. https://mcp.dizpara.com. Vazia até a Fase 8
  // (Cloudflare) configurar a env var; sem valor, .well-known/* devolve resource="" (inofensivo
  // até lá, nenhum cliente real descobre o servidor antes do subdomínio existir).
  mcpBaseUrl: Deno.env.get('MCP_BASE_URL') ?? '',
})

Deno.serve(handle)
