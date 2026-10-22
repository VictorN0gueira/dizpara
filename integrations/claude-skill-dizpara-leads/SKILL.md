---
name: dizpara-leads
description: Use a API pública do DizPara (api.dizpara.com/v1) para buscar leads no Google Maps, criar/listar/atualizar leads, mover leads no funil, adicionar tags e disparar, pausar ou retomar campanhas. Use quando o usuário pedir para prospectar, captar, consultar ou trabalhar a base de leads do DizPara, ou para integrar o DizPara a outro sistema.
---

# DizPara — leads e campanhas pela API

Esta skill opera a conta DizPara do usuário pela API REST pública. Tudo o que ela faz acontece **na conta real dele**: gasta cota do plano, grava leads e pode enviar mensagens a pessoas. Trate cada chamada que escreve ou gasta como uma ação com consequência.

## Antes de qualquer chamada

1. O token vem da variável de ambiente **`DIZPARA_TOKEN`** (formato `dzp_live_…`). Se não existir, peça ao usuário para criar um em **API e Integrações → Tokens** no DizPara, marcando só os escopos necessários, e para definir a variável. **Nunca** peça o token colado no chat, nunca o imprima, nunca o grave em arquivo, comando de log ou mensagem de commit. Ao mostrar um comando, use `$DIZPARA_TOKEN`, não o valor.
2. Base: `https://api.dizpara.com/v1` (somente https). Autenticação: `Authorization: Bearer $DIZPARA_TOKEN`.
3. Comece por `GET /me`: confirma que o token vale e mostra a organização, os limites de uso e **as cotas restantes** (`quotas.lead_captures`, `quotas.leads_storage`, `quotas.whatsapp_campaigns`) e `token.can_export_leads`.

```bash
curl -s https://api.dizpara.com/v1/me -H "Authorization: Bearer $DIZPARA_TOKEN"
```

## Regras que não se negociam

- **Pergunte antes de gastar cota ou enviar mensagem.** `POST /leads/search` gasta a cota mensal de captura (resultados duplicados também contam) e `POST /campaigns/{id}/dispatch` gasta 1 vaga de campanha e **dispara mensagens reais**. Diga ao usuário o que vai acontecer e quanto resta da cota, e só execute depois do "sim" explícito dele. Não repita um disparo "para garantir".
- **Idempotência.** Essas duas rotas exigem o header `Idempotency-Key`. Gere **uma chave nova por operação** (UUID), **guarde-a numa variável** e, se precisar repetir por timeout ou 5xx, reenvie **a mesma chave**: se a 1ª tentativa chegou a dar certo (2xx), a API devolve a resposta original (`Idempotent-Replay: true`) sem cobrar de novo. Só respostas 2xx ficam guardadas: depois de um erro a chave é liberada e a repetição executa de verdade — por isso, antes de repetir após um 5xx ou timeout, confira `GET /me` (cota) e a listagem correspondente. Chave igual com corpo diferente dá `422`.
- **Nunca imprima o cabeçalho de autenticação.** Não use `curl -v`/`--trace` (eles escrevem o `Authorization` na saída); use `-s` e, se precisar ver o status, `-o /dev/null -w "%{http_code}"`.
- **`202 Accepted` significa "continua em segundo plano"**, não erro. Não repita; consulte `GET /me` e a listagem correspondente.
- **Menor privilégio.** Se uma rota responder `403 insufficient_scope`, diga qual escopo falta e peça um token novo; não tente contornar.
- **Dados de pessoas (LGPD).** Não exporte a base inteira sem o usuário pedir e dizer a finalidade; não cole listas de leads em lugares públicos; não use lead que pediu para parar (`unsubscribed_*`, campanha devolve `recipient_blocked`). Listar leads em massa exige a permissão "Exportar leads" do dono do token — se vier `403 forbidden` com `required_permission = can_export_leads`, **informe e pare**; não procure caminho alternativo para obter os mesmos dados.

## Operações comuns

| Quero… | Chamada | Escopo |
|---|---|---|
| Ver conta e cotas | `GET /me` | — |
| Buscar leads no Google Maps | `POST /leads/search` `{"query","location","max_results"}` **+ Idempotency-Key** | `leads:capture` |
| Listar leads | `GET /leads?status=&tag=&q=&limit=&cursor=` | `leads:read` |
| Ver um lead | `GET /leads/{id}` | `leads:read` |
| Criar lead | `POST /leads` `{"name", …}` | `leads:write` |
| Atualizar lead | `PATCH /leads/{id}` (só os campos enviados) | `leads:write` |
| Mover de etapa | `PUT /leads/{id}/stage` `{"status"}` | `pipeline:write` |
| Adicionar tags | `POST /leads/{id}/tags` `{"tags":[…]}` | `leads:write` |
| Excluir lead (definitivo) | `DELETE /leads/{id}` | `leads:delete` |
| Listar campanhas | `GET /campaigns` | `campaigns:read` |
| Criar campanha | `POST /campaigns` `{"name","channel", + uma fonte de destinatário}` **+ Idempotency-Key se `dispatch:true`** | `campaigns:write` (+ `campaigns:send` se agendar ou disparar) |
| Disparar / pausar / retomar | `POST /campaigns/{id}/dispatch` **+ Idempotency-Key** · `/pause` · `/resume` | `campaigns:send` |

A API **ainda não cria templates** (isso é feito no app), mas já cria campanha completa (`POST /campaigns`: nome, canal, destinatários por `lead_ids`/`group_id`, anti-ban, agendamento, e `dispatch:true` opcional para já disparar). Só `name`, `channel` e uma fonte de destinatário são obrigatórios — o resto tem default igual ao da tela. Atenção: a tabela de `references/routes.md` mostra só o PRIMEIRO escopo de cada rota; as rotas que devolvem leads em massa (`GET /leads`, `/groups/{id}/members`, `/smart-lists/{id}/leads`, `/forms/{id}/submissions`, `/campaigns/{id}/recipients`) exigem TAMBÉM `leads:read` no token e a permissão "Exportar leads" do dono, e disparar/pausar/retomar campanha exige que o dono seja owner ou admin. A lista completa de rotas, parâmetros e corpos está em [`references/routes.md`](references/routes.md) (gerada de `docs/api/openapi.json`); o contrato completo, em `docs/api/README.md` do repositório do DizPara.

### Exemplo: buscar e conferir

```bash
# 1) confirme a cota e o que vai gastar com o usuário; 2) só então. A chave fica numa variável: um retry reusa a MESMA
#    (sem uuidgen, use: KEY=$(python -c "import uuid;print(uuid.uuid4())") ou node -e "console.log(crypto.randomUUID())")
KEY=$(uuidgen)
curl -s -X POST https://api.dizpara.com/v1/leads/search \
  -H "Authorization: Bearer $DIZPARA_TOKEN" \
  -H "Idempotency-Key: $KEY" \
  -H "Content-Type: application/json" \
  -d '{"query":"Dentista","location":"Recife - PE","max_results":20}'
```

`max_results` (1 a 500) é também o teto de cota que a busca pode gastar. Vários nichos ou locais vão separados por vírgula (até 10 de cada; cada combinação vira uma consulta ao Google, com teto de 30 consultas por busca).

## Respostas, erros e limites

- Toda resposta tem o envelope `{ "data", "error", "meta": { "request_id" } }`. Em erro, `error.code` e `error.message` dizem o que houve; **guarde o `request_id`** (também no header `X-Request-Id`) e informe ao usuário se for pedir suporte.
- **Paginação por cursor:** repita a chamada com `cursor=<meta.next_cursor>` até `meta.has_more = false`. `limit` vai de 1 a 200. Pare se o cursor repetir.
- **`429 rate_limited`:** espere `Retry-After` segundos e tente de novo; os limites por minuto variam por plano e estão em `GET /me`.
- **`402 quota_exceeded` / `plan_limit_reached`:** a cota ou a base do plano acabou. Informe o usuário; não insista nem tente de novo.
- **`5xx`:** tente de novo **com a mesma `Idempotency-Key`**, mas só depois de conferir `GET /me` (a cota pode já ter sido gasta: erro não guarda a resposta). Um 502/504 sem JSON vem da borda (Cloudflare) e é falha temporária.
- Erros `400/422` trazem `error.details` por campo: corrija a entrada em vez de repetir.

## Webhooks

Para ser avisado de eventos (`lead.created`, `message.received`, `campaign.completed`…), o usuário cadastra um endpoint em **API e Integrações → Webhooks** (ou `POST /webhooks/endpoints`, escopo `webhooks:manage`). Toda entrega vem assinada em `X-DizPara-Signature`: o receptor **deve** verificar o HMAC-SHA256 com a string inteira `whsec_…` como chave (não decodifique base64). O segredo aparece **uma única vez**. Detalhes em `docs/api/webhooks.md`.

## Quando algo parece errado

Mostre ao usuário o `error.code`, a mensagem e o `request_id`, diga o que você já tentou e **pare**. Não rode a mesma operação que gasta cota várias vezes para "ver se funciona".
