# Publicar `https://api.dizpara.com/v1` no Cloudflare

O gateway da API vive como Edge Function (`/functions/v1/api-v1/...`) atrás do Kong do Supabase. Para os clientes usarem a URL limpa `https://api.dizpara.com/v1/...`, o Cloudflare precisa:

1. **Reescrever o caminho:** `/v1/<resto>` → `/functions/v1/api-v1/<resto>`.
2. **Injetar 2 headers** (o cliente nunca os vê nem precisa conhecê-los):
   - `apikey` = a **anon key** do Supabase (o Kong **não** exige `apikey` em `/functions/v1/*` — conferido ao vivo em 2026-10-03; ela só é cobrada em `/rest/v1` e `/auth/v1`. Mantemos o header por compatibilidade, mas a única barreira de borda dessa rota é o `x-app-key` abaixo);
   - `x-app-key` = o valor de **`API_EDGE_SECRET`** (o gateway só aceita tráfego que passou pelo Cloudflare). **Não** use o `APP_AUTH_SECRET`: esse é o mesmo valor de `VITE_APP_AUTH_SECRET`, que viaja no bundle público do frontend e qualquer pessoa consegue ler no navegador — ele não prova nada. O `API_EDGE_SECRET` é um segredo só da API: existe apenas no container de Edge Functions e na regra do Cloudflare.

Sem isso a API continua inacessível ao público (o gateway responde `401` a qualquer chamada sem `x-app-key`). É um passo **manual no painel Cloudflare**.

> **Não é preciso** autenticar o `Authorization: Bearer dzp_live_…` do cliente no Cloudflare: o header passa intacto até o gateway, que valida o token no banco. (Confirmado no servidor: `VERIFY_JWT=false` no container de Edge Functions.)

## Valores que você vai precisar

- **Anon key:** a mesma `VITE_SUPABASE_ANON_KEY` do app (variável do serviço no Easypanel).
- **`API_EDGE_SECRET`:** variável do container de Edge Functions (exclusiva da API; 64 caracteres hexadecimais). Fica em `Acessos/` — não cole em arquivo versionado. Se perder, gere outro (`openssl rand -hex 32`), grave no `.env` do compose do Supabase no servidor, reinicie `functions` e atualize a regra do Cloudflare na mesma janela.

## Opção A — Transform Rules (recomendada, sem código)

**1. Reescrever URL** — Cloudflare → *Rules* → *Transform Rules* → *Rewrite URL* → **Create rule**:
- Nome: `API pública v1 -> edge function`
- **When incoming requests match** (*Edit expression*):
  ```
  (http.host eq "api.dizpara.com" and starts_with(http.request.uri.path, "/v1/"))
  ```
- **Then → Path → Rewrite to… → Dynamic:**
  ```
  concat("/functions/v1/api-v1", substring(http.request.uri.path, 3))
  ```
- **Query:** Preserve.
- Deploy.

**2. Injetar headers** — *Rules* → *Transform Rules* → *Modify Request Header* → **Create rule**:
- Nome: `API pública v1 -> headers de borda`
- **When incoming requests match:**
  ```
  (http.host eq "api.dizpara.com" and (starts_with(http.request.uri.path, "/v1/") or starts_with(http.request.uri.path, "/functions/v1/api-v1")))
  ```
  *(a condição cobre o caminho antes e depois da reescrita, para não depender da ordem de execução das regras)*
- **Then → Modify request header → Set static:**
  - `apikey` = `<anon key>`
  - `x-app-key` = `<API_EDGE_SECRET>`
- Deploy.

## Opção B — Cloudflare Worker (segredos em *secrets*, não visíveis na regra)

Crie um Worker com *Variables and Secrets* `SUPABASE_ANON_KEY` e `API_EDGE_SECRET` (tipo *Secret*) e a rota `api.dizpara.com/v1/*`:

```js
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (!url.pathname.startsWith('/v1/')) return fetch(request)
    url.pathname = '/functions/v1/api-v1' + url.pathname.slice(3)
    const headers = new Headers(request.headers)
    headers.set('apikey', env.SUPABASE_ANON_KEY)
    headers.set('x-app-key', env.API_EDGE_SECRET)
    return fetch(new Request(url, {
      method: request.method,
      headers,
      body: ['GET', 'HEAD'].includes(request.method) ? null : request.body,
      redirect: 'manual',
    }))
  },
}
```

## Conferir que funcionou

```bash
# 1) Sem token: tem que ser 401 JSON do nosso gateway (não 404/500/HTML)
curl -i https://api.dizpara.com/v1/me
# esperado: HTTP/2 401  +  {"data":null,"error":{"code":"unauthorized",...},"meta":{"request_id":"req_..."}}

# 2) Com um token válido (crie em API e Integrações -> Tokens)
curl -i https://api.dizpara.com/v1/me -H "Authorization: Bearer dzp_live_SEU_TOKEN"
# esperado: HTTP/2 200 com organization.id, quotas e rate_limits_per_minute

# 3) O gate x-app-key só vale se a chamada NÃO passar pela regra do Cloudflare. Bata na ORIGEM (Kong direto,
#    pelo IP/porta do servidor), sem o header de borda:
curl -i http://<kong>:8000/functions/v1/api-v1/me -H "Authorization: Bearer dzp_live_SEU_TOKEN"
# esperado: 401 {"error":{"code":"unauthorized","message":"Não autorizado."}} -- é o gateway do DizPara
# recusando por falta do x-app-key (conferido ao vivo em 2026-10-02/03: o Kong deixa passar, quem barra é o gateway).
# Com x-app-key errado, ou com o APP_AUTH_SECRET do frontend, também é 401; só a chave correta (API_EDGE_SECRET) dá 200.
```

> **Pelo host público o passo 3 devolve `200`, não `401`.** A regra "Modify Request Header" do Cloudflare injeta `apikey` e `x-app-key` em **qualquer** caminho de `api.dizpara.com`, inclusive `/functions/v1/api-v1/...`; por isso o teste de "sem a chave de borda" só tem sentido contra a origem. Isso não é uma brecha: o gate é fail-closed e a chave pública do frontend (`APP_AUTH_SECRET`) não serve.

Se o passo 1 devolver `404`, é a regra de reescrita. Se devolver `401` com texto de outro serviço, a regra não está casando. Obs.: a mensagem `{"message":"No API key found in request"}` do Kong só aparece em `/rest/v1` e `/auth/v1` — o Kong **não** cobra `apikey` em `/functions/v1/*`.

## Segurança e operação

- A API é **servidor-para-servidor**: o gateway não emite CORS e um token nunca deve ir para o frontend. **Atenção:** em `api.dizpara.com` o plugin de CORS do Kong (rota `/functions/v1`) responde o preflight antes do gateway e devolve `Access-Control-Allow-Origin: *`, porque o **próprio app usa o mesmo host** — então os navegadores **não** são bloqueados pela configuração atual. A proteção real é a de sempre: o token só vale com o `Authorization: Bearer` (um site de terceiros não o tem) e todo escopo/cota/permissão é conferido por requisição. Não remova o CORS dessa rota sem antes separar o host da API do host do app.
- `/functions/v1/*` (o runtime inteiro de Edge Functions) fica alcançável por `api.dizpara.com`, e uma função inexistente (`/functions/v1/nao-existe`) responde `500` com texto do runtime. Isso é limitação do runtime atual; a correção é um **404 no roteador `main`** (deploy planejado à parte) e/ou uma regra de WAF que só deixe `/v1/*` passar nesse host — hoje não aplicadas porque o app usa o mesmo host.

### Endurecimento opcional (risco praticamente nulo, não aplicado)

Se quiser reduzir ruído e superfície, nesta ordem:

1. **Esconder a infraestrutura:** uma regra *Modify Response Header* em `/v1/*` removendo `Via` e `X-Kong-*` (hoje cada resposta traz `via: 1.1 kong/3.9.1` e `x-kong-*-latency`).
2. **Cobrir `/v1` sem barra final:** hoje `GET https://api.dizpara.com/v1` cai no `401` do Kong (`{"message":"Unauthorized"}`, fora do envelope). Estenda a regra de reescrita para casar `^/v1/?`.
3. **HSTS** (*SSL/TLS → Edge Certificates*): o `http://` já redireciona para `https://`, mas o cliente não fica preso a `https`. Atenção: no Cloudflare o HSTS é uma configuração da **zona inteira** (afeta `dizpara.com` e subdomínios, não só a API) — só ligue depois de confirmar que tudo na zona responde por HTTPS.
- Recomendamos uma regra de **Rate Limiting / WAF** do Cloudflare na frente (ex.: 300 req/10s por IP em `/v1/*`) como camada extra — o limite por plano já é aplicado no gateway.
- **Rotacionar `API_EDGE_SECRET`:** troque no container de Edge Functions (reinicie `functions`) **e** nesta regra/Worker, na mesma janela — enquanto estiverem diferentes, a API responde `401`. Rotacionar não afeta o login do app (`APP_AUTH_SECRET` é outro segredo).
- Logs de uso: o DizPara guarda `last_used_at` por token e a auditoria de cada ação em *Configurações → Atividade* (atribuída ao usuário dono do token, com o ID do token).
- Limite do runtime: cada requisição tem **60 s** de relógio no servidor; operações longas (busca de leads) respondem `202 processing`.

## Subdomínio `mcp.dizpara.com` (Fase 8 do servidor MCP — concluída em 2026-10-21)

O [servidor MCP](../mcp/README.md) reaproveita o **mesmo padrão** desta página, só que num subdomínio e com uma chave de borda **própria** (nunca reusar `API_EDGE_SECRET`). Configuração real aplicada:

1. **DNS:** registro `A` proxied (orange cloud) `mcp.dizpara.com` → mesmo IP da VPS que `api.dizpara.com`.
2. **Reescrever o caminho** (Transform Rule, URL Rewrite): `mcp.dizpara.com/<resto>` → `/functions/v1/mcp-v1/<resto>`. A condição cobre **a URL raiz exata** (`path eq "/"`) além de `/v1*`, `/oauth/*` e `/.well-known/*` — o protocolo MCP (Streamable HTTP/JSON-RPC) usa a URL base como único endpoint (ao contrário da API REST, que sempre tem sub-caminho), então uma regra só com `starts_with(path, "/v1/")` (com barra) não cobre o uso real do cliente. Ver armadilha no `CLAUDE.md` ("Transform Rule... não casa a URL que os próprios clientes usam").
3. **Injetar 2 headers** (Transform Rule, Modify Request Header): `apikey` (mesma anon key) + `x-app-key` = **`MCP_EDGE_SECRET`** (variável própria, distinta de `API_EDGE_SECRET`, configurada no container de Edge Functions desde a Fase 3 do plano do MCP).
4. **`/.well-known/*` e `/oauth/register`/`/oauth/authorize` continuam acessíveis sem `Authorization`** — o gateway (`_shared/mcp/gateway.ts`) trata isso internamente (essas rotas são desviadas do pipeline de Bearer antes da checagem de token), mas a regra de Cloudflare injeta `x-app-key` em **todos** esses caminhos, não só nos autenticados.
5. **Domínio registrado no Easypanel** (não só no Cloudflare): o serviço `compose` "supabase" precisou do domínio `mcp.dizpara.com` acrescentado à lista existente (mesmo `composeService: "kong"`, `port: 8000` de `api.dizpara.com`), pra o Traefik emitir um certificado Let's Encrypt próprio. **Sem isso, o Cloudflare em modo "Full (strict)" devolve 526 pra tudo** (inclusive o próprio desafio ACME do Let's Encrypt — ver a armadilha do deadlock ovo-e-galinha no `CLAUDE.md`). A API de domínios do Easypanel não é documentada publicamente; ver a mesma seção do `CLAUDE.md` pro schema real descoberto por engenharia reversa.
6. **`MCP_BASE_URL`** já está preenchida no ambiente (`https://mcp.dizpara.com`) — `.well-known/oauth-protected-resource` devolve `resource` corretamente, permitindo que clientes OAuth (Claude.ai, ChatGPT) descubram o servidor sozinhos.
7. **Erros de origem viram 503, nunca 502/504** (mesma regra da API REST — o Cloudflare reescreve 502/504 para HTML, quebrando o envelope JSON que o cliente MCP espera).

Verificação (provada ao vivo em produção):

```bash
curl -i https://mcp.dizpara.com/.well-known/oauth-authorization-server
# 200 JSON com grant_types_supported, code_challenge_methods_supported=["S256"], etc.

curl -i https://mcp.dizpara.com/ -X POST -d '{"jsonrpc":"2.0","method":"tools/list","id":1}' \
  -H "Authorization: Bearer dzp_mcp_SEU_TOKEN" -H "Content-Type: application/json"
# 200 JSON-RPC com a lista de tools permitidas pelos escopos do token (URL RAIZ, sem /v1)
```
