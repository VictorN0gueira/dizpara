# Publicar `https://api.dizpara.com/v1` no Cloudflare

O gateway da API vive como Edge Function (`/functions/v1/api-v1/...`) atrás do Kong do Supabase. Para os clientes usarem a URL limpa `https://api.dizpara.com/v1/...`, o Cloudflare precisa:

1. **Reescrever o caminho:** `/v1/<resto>` → `/functions/v1/api-v1/<resto>`.
2. **Injetar 2 headers** (o cliente nunca os vê nem precisa conhecê-los):
   - `apikey` = a **anon key** do Supabase (o Kong exige em `/functions/v1/*`);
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

# 3) O caminho interno NÃO deve funcionar sem a chave de borda (defesa em profundidade)
curl -i https://api.dizpara.com/functions/v1/api-v1/me -H "Authorization: Bearer dzp_live_SEU_TOKEN"
# esperado: 401 {"error":{"code":"unauthorized","message":"Não autorizado."}} -- é o gateway do DizPara
# recusando por falta do x-app-key (conferido ao vivo em 2026-10-02: o Kong deixa passar, quem barra é o gateway)
```

Se o passo 1 devolver `401` **do Kong** (`{"message":"No API key found in request"}`), a regra de headers não está casando. Se devolver `404`, é a regra de reescrita.

## Segurança e operação

- A API é **servidor-para-servidor**: não há CORS (navegadores são bloqueados de propósito — um token nunca deve ir para o frontend).
- Recomendamos uma regra de **Rate Limiting / WAF** do Cloudflare na frente (ex.: 300 req/10s por IP em `/v1/*`) como camada extra — o limite por plano já é aplicado no gateway.
- **Rotacionar `API_EDGE_SECRET`:** troque no container de Edge Functions (reinicie `functions`) **e** nesta regra/Worker, na mesma janela — enquanto estiverem diferentes, a API responde `401`. Rotacionar não afeta o login do app (`APP_AUTH_SECRET` é outro segredo).
- Logs de uso: o DizPara guarda `last_used_at` por token e a auditoria de cada ação em *Configurações → Atividade* (atribuída ao usuário dono do token, com o ID do token).
- Limite do runtime: cada requisição tem **60 s** de relógio no servidor; operações longas (busca de leads) respondem `202 processing`.
