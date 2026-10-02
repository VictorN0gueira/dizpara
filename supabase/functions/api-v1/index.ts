// Edge Function: api-v1 -- gateway da API pública REST do DizPara.
//
// URL pública: https://api.dizpara.com/v1/...  (Cloudflare Transform Rule
// reescreve /v1/* -> /functions/v1/api-v1/* e injeta `apikey` + `x-app-key`).
//
// Toda a lógica (pipeline de segurança, rate limit, idempotência, auditoria)
// vive em _shared/api/gateway.ts, que é testável sem rede; as rotas ficam em
// _shared/api/routes/*. Aqui só se liga o ambiente.
//
// DEPLOY: este arquivo importa vários módulos de _shared/api/ -- suba TODOS
// antes do index.ts (CLAUDE.md: _shared não acompanha o index.ts) e confira
// md5 contra o servidor.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { createGateway } from '../_shared/api/gateway.ts'
import { allRoutes } from '../_shared/api/routes/index.ts'
import { compileRoutes } from '../_shared/api/router.ts'

const sb = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  { auth: { persistSession: false, autoRefreshToken: false } },
)

// Compila no boot: rota duplicada / path malformado derruba o worker AQUI (o
// boot-health-check do deploy pega), nunca em runtime de request.
// Chave de borda PRÓPRIA da API (API_EDGE_SECRET), injetada só pelo Cloudflare. NÃO
// é o APP_AUTH_SECRET: esse é o mesmo valor de VITE_APP_AUTH_SECRET, que vai no
// bundle público do frontend -- quem o lê no navegador bateria direto no host de
// origem pulando o WAF/rate limit do Cloudflare. Vazia = nega tudo (fail-closed).
const handle = createGateway({
  sb,
  routes: compileRoutes(allRoutes),
  appSecret: Deno.env.get('API_EDGE_SECRET') ?? '',
})

Deno.serve(handle)
