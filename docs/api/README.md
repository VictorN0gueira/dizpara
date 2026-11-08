# API pública do DizPara

API REST para integrar o DizPara a outros sistemas (Postman, N8N, Make, Zapier, scripts próprios): ler e criar leads, buscar leads no Google Maps, disparar campanhas, gerir formulários, grupos e tags, consultar o funil e mover leads de etapa — e receber **webhooks** quando algo acontece.

- **Base URL:** `https://api.dizpara.com/v1` (não é uma página: abrir só a base no navegador não mostra nada. Chame uma rota com o token, por exemplo `GET /v1/me`)
- **Formato:** JSON (UTF-8) em requisições e respostas
- **Autenticação:** token Bearer (um por usuário)
- **Disponível em todos os planos** (a diferença entre planos está nos limites e nas cotas — ver [Cotas e custos](#cotas-e-custos))
- **Referência interativa:** no app, menu **API e Integrações → Referência** (com exemplos cURL/Postman/N8N copiáveis)
- **Contrato máquina-legível:** [`openapi.json`](./openapi.json) (OpenAPI 3.1 — importe direto no Postman/Insomnia/N8N)

> **Princípio de projeto:** toda ação feita pela API consome **a mesma cota e passa pelo mesmo limite** que a tela equivalente do app. Buscar leads gasta a cota mensal de captura; disparar campanha gasta a cota de campanhas WhatsApp; criar lead ocupa espaço na base do plano. Não existe atalho que contorne as regras do plano.

---

## Início rápido (3 passos)

1. No app: **API e Integrações → Tokens → Criar token**. Dê um nome, escolha a validade e os escopos. **Copie o token na hora** — ele nunca mais é mostrado.
2. Teste:
   ```bash
   curl https://api.dizpara.com/v1/me \
     -H "Authorization: Bearer dzp_live_SEU_TOKEN"
   ```
   Se voltar `200` com os dados da sua organização, a autenticação está certa.
3. Use as rotas da [Referência](#referência-de-rotas).

---

## Autenticação

Todas as requisições levam o header:

```
Authorization: Bearer dzp_live_<64 caracteres>
```

**Não é preciso informar o ID da organização** — o token já pertence a uma organização. O ID aparece na tela "API e Integrações" e em `GET /v1/me` só como referência.

> **Use sempre `https://`.** O token viaja no header `Authorization`: uma chamada em `http://` é redirecionada para `https://`, mas o token já terá saído em texto puro na primeira requisição. Configure `https://api.dizpara.com/v1` direto no Postman/N8N/Make.

### Postman
Aba **Authorization** → Type **Bearer Token** → cole o token. Dica: guarde-o numa variável de ambiente (`{{dizpara_token}}`) e use `Bearer {{dizpara_token}}`.

### N8N
Nó **HTTP Request** → **Authentication: Generic Credential Type** → **Header Auth** → *Name:* `Authorization`, *Value:* `Bearer dzp_live_SEU_TOKEN`. (Crie a credencial uma vez e reutilize em todos os nós.) Nas rotas que gastam cota (`POST /leads/search`, `POST /campaigns/:id/dispatch`) envie um `Idempotency-Key` **fixo por execução, item e passada do nó** (no *Loop Over Items* o mesmo nó roda várias vezes na mesma execução): assim um *Retry on Fail* não cobra a cota de novo. Só respostas de sucesso (2xx) ficam guardadas; depois de um erro, confira `GET /me` antes de repetir.

### Claude Code
A skill [`integrations/claude-skill-dizpara-leads`](../../integrations/claude-skill-dizpara-leads/SKILL.md) ensina o Claude Code a operar a API: lê o token só de `DIZPARA_TOKEN`, pergunta antes de gastar cota ou disparar mensagens, usa `Idempotency-Key` e respeita rate limit e paginação. Copie a pasta para `~/.claude/skills/dizpara-leads/` (ou `.claude/skills/` do projeto). A tabela de rotas dela (`references/routes.md`) é gerada de `docs/api/openapi.json` por `scripts/gen_reference.py` — regenere depois de mudar a API.

### Make / Zapier
Módulo **HTTP → Make a request** → adicione o header `Authorization` com o valor `Bearer dzp_live_SEU_TOKEN`.

### cURL / código
```bash
curl "https://api.dizpara.com/v1/leads?limit=10" -H "Authorization: Bearer $DIZPARA_TOKEN"
```

### Como o token funciona (segurança)
- Cada token pertence a **um usuário**. Tudo que ele faz é registrado no log de atividades da organização como feito por esse usuário (e por qual token).
- O token **nunca excede o que o usuário pode fazer na tela**. Se o dono do token for rebaixado ou perder a permissão "API e Integrações", o token perde o acesso na hora (os escopos são reavaliados a **cada requisição**).
- O DizPara guarda apenas o *hash* do token. Perdeu? Revogue e crie outro.
- Validade: 7 dias, 30 dias, 1 ano ou sem expiração (recomendamos sempre ter validade).
- **Revogar** vale imediatamente. O registro (quem criou, quando, quem revogou) é mantido para auditoria.
- Quantidade de tokens ativos por plano: Básico **1** · Starter **2** · Pro **5** · Business **20**. Se a organização **voltar a um plano menor** (downgrade), valem apenas os tokens **mais antigos** até o limite do plano; os demais respondem `402 plan_limit_reached` até você revogar tokens que não usa ou fazer upgrade (nada é apagado).
- Se o dono do token for **transferido para outra organização**, os tokens da organização antiga são revogados de vez (não voltam a valer se ele retornar).
- Quem pode criar tokens: owner, admin e quem o owner liberar com a permissão **API e Integrações**. Membros veem apenas os próprios tokens.

### Respostas de autenticação
| Situação | HTTP | `error.code` |
|---|---|---|
| Header `Authorization` ausente ou fora do formato `Bearer <token>` | 401 | `unauthorized` — "Envie o token no header Authorization: Bearer \<token\>." |
| Token inexistente, revogado ou expirado | 401 | `unauthorized` — "Token inválido, expirado ou revogado." (mensagem **única** para os três casos, de propósito: quem não tem o token não descobre se ele existiu) |
| Assinatura da organização inativa/suspensa/em atraso | 403 | `subscription_inactive` |
| Token sem o escopo da rota | 403 | `insufficient_scope` |
| Token válido, mas acima do limite de tokens do plano (após downgrade) | 402 | `plan_limit_reached` (`details.reason: api_tokens_over_plan_limit`) |

Toda resposta `401` da API traz o header `WWW-Authenticate: Bearer realm="dizpara-api"`.

---

## Escopos

Cada token recebe só os escopos que você marcar (menor privilégio). Um escopo só pode ser concedido se o **usuário dono** já tem essa permissão no app.

| Escopo | Permite | Exige do usuário |
|---|---|---|
| `leads:read` | Listar e ler leads | listar em massa (`GET /leads`) exige "Exportar leads" — veja abaixo. Também é **exigido junto** com os escopos `groups:read`, `smartlists:read`, `forms:read` e `campaigns:read` nas listagens que devolvem leads, e com `webhooks:manage` para eventos com dados de pessoas |
| `leads:write` | Criar/editar leads, notas, score, tags | — |
| `leads:delete` | Excluir leads | permissão "Excluir leads" |
| `leads:capture` | Buscar leads no Google Maps (**gasta cota de captura**) | — |
| `campaigns:read` | Listar campanhas e destinatários | permissão "Campanhas" (listar destinatários também exige "Exportar leads") |
| `campaigns:write` | Criar campanhas de WhatsApp e e-mail como rascunho ou agendadas | permissão "Campanhas" (agendar ou usar `dispatch:true` exige também `campaigns:send`) |
| `campaigns:send` | Disparar, pausar, retomar, reiniciar campanhas (**gasta cota**) | permissão "Campanhas" + owner/admin |
| `forms:read` / `forms:write` | Ler / criar, editar e excluir formulários | permissão "Formulários" (listar as respostas também exige "Exportar leads") |
| `forms:submit` | Enviar uma resposta a um formulário | — |
| `pipeline:read` / `pipeline:write` | Ler etapas do funil / mover leads de etapa | permissão "Pipeline" |
| `automations:read` / `automations:write` | Ler / criar, editar, ativar ou desativar e excluir automações clássicas (a automação de qualificação por IA do sistema é só leitura) | owner/admin; habilitar a ação de qualificar lead por IA exige plano Starter ou superior; ao criar ou alterar uma ação `send_webhook`, exige também `leads:read` e a permissão "Exportar leads"; no máximo 20 ações por automação |
| `groups:read` / `groups:write` | Ler / gerir grupos de leads e seus membros | listar os leads de um grupo exige "Exportar leads" |
| `smartlists:read` / `smartlists:write` | Ler / gerir Listas Inteligentes e seus leads | permissão "Listas Inteligentes" (listar os leads também exige "Exportar leads") |
| `tags:read` / `tags:write` | Ler / criar e excluir tags da organização | `write`: owner/admin |
| `whatsapp:read` | Ler conexões WhatsApp (sem credenciais) | permissão "Conexões" |
| `email:read` | Ler conexões de e-mail (sem credenciais) | permissão "Conexões" |
| `templates:read` | Ler templates do WhatsApp Oficial | permissão "Campanhas" |
| `org:read` | Dados da organização | — |
| `analytics:read` | Métricas agregadas de campanhas, leads por dia/estado e score (sem leads individuais) | — |
| `webhooks:manage` | Registrar e gerir webhooks | owner/admin |

### Exportação em massa de leads

Regra de produto: a API não oferece um caminho de exportação mais fácil que a tela. Quem **não pode exportar leads** no app (permissão "Exportar leads" negada) também não lista a base pela API: as 5 rotas que devolvem leads (ou IDs de lead) em massa respondem **403 `forbidden`** (`error.details.required_permission = "can_export_leads"`). É uma regra de permissão do produto, não uma barreira criptográfica de dados: um membro continua enxergando os leads da própria organização na tela, conforme as permissões de cada tela.

- `GET /v1/leads`
- `GET /v1/campaigns/:id/recipients` (traz o `lead_id` de cada destinatário, e com `GET /v1/leads/:id` isso reconstruiria a base)
- `GET /v1/groups/:id/members`
- `GET /v1/smart-lists/:id/leads`
- `GET /v1/forms/:id/submissions`

Além da permissão do dono, o **token** precisa ter o escopo `leads:read` em todas elas: quem tem só `groups:read`, `smartlists:read`, `forms:read` ou `campaigns:read` recebe `403 insufficient_scope` (menor privilégio: um token de "ler grupos" não pagina a base inteira). O mesmo vale para webhooks: **assinar** eventos com dados de pessoas (todos, menos `campaign.completed`), **trocar a URL** de um endpoint, **ler o payload** de uma entrega e **reenviá-la** exigem `leads:read` além de `webhooks:manage`; pausar, renomear e `campaign.completed` não.

A permissão é a do **dono do token**, conferida a cada requisição (retirá-la bloqueia na hora, sem trocar o token). `GET /v1/me` mostra o valor em `token.can_export_leads`. Consultar **um** lead pelo ID (`GET /v1/leads/:id`) continua liberado, e os webhooks com dados de pessoas seguem a mesma regra (veja [webhooks.md](webhooks.md)). Owner e admin têm a permissão por padrão; membros não.

---

## Limites de uso (rate limit)

Janela de 1 minuto, por token **e** um teto agregado por organização.

| Classe de rota | Básico | Starter | Pro | Business |
|---|---|---|---|---|
| **Leitura** (`GET`) | 30/min | 60/min | 300/min | 1000/min |
| **Escrita** (`POST/PUT/PATCH/DELETE`) | 15/min | 30/min | 120/min | 400/min |
| **Envio/custo** (disparar campanha, buscar leads) | 5/min | 10/min | 30/min | 100/min |
| **Teto da organização** (todas as classes somadas) | 60/min | 120/min | 600/min | 2000/min |

Toda resposta traz `X-RateLimit-Limit`, `X-RateLimit-Remaining` e `X-RateLimit-Reset` (segundos até a janela reiniciar). Ao estourar: **HTTP 429** + `Retry-After` (segundos) e `error.code = "rate_limited"`. `GET /v1/me` mostra os limites do seu plano.

---

## Cotas e custos

Os limites do **plano** valem para a API como valem para o app. O que cada ação consome:

| Rota | O que consome | Se estourar |
|---|---|---|
| `POST /leads/search` | Cota mensal de **captura de leads** (`leads_used` + pacotes extras). Resultados duplicados também contam. **A partir de 12/11/2026** os leads novos que têm site também entram na fila do enriquecimento pelo site e gastam, depois da captura, a cota mensal de **enriquecimento** (`lead_enrichment_monthly`; não depende da permissão "Enriquecer pelo site"). | `402 quota_exceeded` (cota) ou `402 plan_limit_reached` (base cheia) |
| `POST /campaigns` (criar) | De graça como rascunho/agendada. Com `dispatch: true`, dispara na hora e gasta a **mesma cota** de `POST /campaigns/:id/dispatch` abaixo (exige `campaigns:send` e `Idempotency-Key`) | `402 quota_exceeded` (só quando `dispatch: true`) |
| `POST /campaigns/:id/dispatch` | **1 vaga** da cota mensal de **campanhas WhatsApp** (por campanha, não por mensagem; repetir o disparo da mesma campanha não cobra de novo) + limites diários e aquecimento do número | `402 quota_exceeded` |
| `POST /campaigns/:id/restart` | Zera a campanha e a volta a rascunho: **uma nova vaga** é cobrada no próximo disparo. `resume` só retoma a campanha já cobrada | `402 quota_exceeded` (no disparo seguinte) |
| `POST /leads`, `POST /forms/:slug/submissions` | Espaço na **base de leads** do plano (`leads_storage_cap`) | `402 plan_limit_reached` |
| `POST /forms` | Limite de formulários do plano | `402 plan_limit_reached` |
| `POST /webhooks/endpoints` | Limite de endpoints do plano (Básico 1 · Starter 3 · Pro 10 · Business 25) | `402 plan_limit_reached` |

`GET /v1/me` devolve, a qualquer momento, as cotas restantes (`quotas.lead_captures`, `quotas.leads_storage`, `quotas.whatsapp_campaigns`).

### Campanhas: conexão oficial (Meta) e não oficial (Evolution)

`POST /v1/campaigns/:id/dispatch` (e `resume`) usa a conexão que a campanha já tem e segue as mesmas regras do app para cada tipo. Criar a campanha em si é `POST /v1/campaigns`; templates continuam só pelo app.

| | Não oficial (Evolution) | Oficial (API da Meta) |
|---|---|---|
| Mensagem | Texto livre, mídia, interativas | Template aprovado (modo `template`); no modo `combined`, texto livre dentro da janela de 24 h e template fora dela |
| Janela de 24 h | Não existe | Texto livre fora da janela **nunca é enviado** (`error_kind: outside_24h_window` no destinatário); template não depende da janela |
| Template em análise | — | Campanha pausa com `pause_reason: template_pending` e retoma sozinha quando a Meta aprovar. **Não cobra** a vaga |
| Template rejeitado/pausado/desativado | — | Pausa com `pause_reason: template_unavailable` (corrija no app e use `/resume`). **Não cobra** a vaga |
| Ritmo | Aquecimento, limite diário, horário de funcionamento e pausas anti-ban | Teto do tier da conta (`messaging_limit_tier`); qualidade, plano e cobrança da Meta podem barrar (`meta_billing`, `meta_quality_red`, `meta_org_blocked`, `meta_plan_ineligible`) |
| Cota de campanhas do plano | 1 vaga por campanha disparada | 1 vaga por campanha disparada (a mesma cota) |
| Quem pediu para parar | Barrado antes do envio (`recipient_blocked`) | Barrado antes do envio (`recipient_blocked`) |

O motivo de cada destinatário está em `GET /v1/campaigns/:id/recipients` (`status`, `error_kind`, `error_msg`; exige poder exportar leads).

---

## Idempotência

Rotas que gastam cota ou enviam mensagens **exigem** o header `Idempotency-Key` (`POST /leads/search`, `POST /campaigns/:id/dispatch`, e `POST /campaigns` **só quando** `dispatch: true`); as demais criações aceitam de forma opcional. Use um valor único por operação (ex.: um UUID).

- Repetir a **mesma** requisição (mesma chave, mesma rota e corpo) devolve **a resposta original** com o header `Idempotent-Replay: true` — **sem executar nada de novo e sem cobrar cota de novo**. É a proteção contra o "timeout + retry automático" do N8N/Make.
- Mesma chave com corpo/rota diferente → `422 idempotency_key_reused`.
- Mesma chave ainda em processamento → `409 idempotency_in_progress`.
- Só respostas de sucesso (2xx) ficam guardadas (por 24 h, por organização). Erros liberam a chave para nova tentativa.
- Operações longas podem devolver `202 Accepted` (ex.: busca que excedeu o tempo de espera, disparo de campanha): o trabalho continua em segundo plano e a chave fica gravada — **não repita**; consulte `GET /me` e a listagem correspondente.

---

## Formato de resposta

Toda resposta gerada pela API (sucesso ou erro) tem o mesmo envelope:

```json
{ "data": { "...": "..." }, "error": null, "meta": { "request_id": "req_9f2c..." } }
```
```json
{ "data": null, "error": { "code": "invalid_request", "message": "Um ou mais campos são inválidos.", "details": [ { "field": "email", "message": "e-mail inválido." } ] }, "meta": { "request_id": "req_9f2c..." } }
```

- `meta.request_id` também vem no header `X-Request-Id` — **informe-o ao suporte** se algo falhar.
- Campos desconhecidos no **corpo** são **rejeitados** (`400`), para você descobrir um erro de digitação em vez de ele ser ignorado. Já os parâmetros desconhecidos na **query string** só são rejeitados em `GET /v1/leads`; nas outras listas eles são **ignorados** em silêncio (um `?statuss=pausada` com erro de digitação devolve a lista sem filtro). Confira a grafia dos filtros.
- Datas em ISO 8601 UTC. Os filtros `created_after`/`created_before` têm precisão de **milissegundos**: ao paginar por data com o `created_at` devolvido, microssegundos são descartados.
- Limites de caracteres (por exemplo "de 1 a 200 caracteres") contam unidades **UTF-16**, como em JavaScript: a maioria dos caracteres vale 1, mas um emoji vale 2.
- Strings com surrogate solitário (`\ud800` sem o par), JSON aninhado com mais de 32 níveis e datas que não existem no calendário (como `0000-01-01`) são recusados com `400`.
- Pedidos que a borda (Cloudflare) recusa antes de chegar à API — por exemplo um caminho com percent-encoding inválido como `/v1/forms/%00` — voltam **fora do envelope**; o mesmo vale para `GET /v1` sem a barra final.
- Corpo muito acima de **1 MB** recebe `413 payload_too_large`. Em casos raros (medido: 1 em 15 envios de 2 a 5 MB) a conexão é fechada com o envio ainda em andamento e o Cloudflare devolve um `502` em HTML antes do JSON da API: trate como falha temporária e mantenha o corpo abaixo de 1 MB.

### Códigos de erro

| HTTP | `error.code` | Quando |
|---|---|---|
| 400 | `invalid_request` | Corpo/parâmetros inválidos (veja `details`) |
| 400 | `idempotency_key_required` | Rota exige `Idempotency-Key` |
| 401 | `unauthorized` | Token ausente/ inválido/ revogado/ expirado |
| 402 | `quota_exceeded` / `plan_limit_reached` | Cota mensal esgotada / limite do plano atingido |
| 403 | `insufficient_scope` / `forbidden` / `subscription_inactive` | Escopo/permissão/assinatura |
| 404 | `not_found` | Recurso inexistente (ou de outra organização) |
| 405 | `method_not_allowed` | Método não permitido (veja `Allow`) |
| 409 | `conflict` / `duplicate_lead` / `idempotency_in_progress` | Conflito de estado (inclui pausar uma campanha já pausada ou retomar uma que não está pausada) ou duplicidade. `duplicate_lead` vale para `POST /leads` e envios de formulário; `PATCH /leads/:id` não verifica duplicata |
| 413 | `payload_too_large` | Corpo acima de 1 MB |
| 414 | `invalid_request` | URL (caminho + query) acima de 4096 caracteres |
| 422 | `unprocessable` / `idempotency_key_reused` | Regra de negócio não satisfeita |
| 429 | `rate_limited` | Limite de uso (veja `Retry-After`) |
| 500/503 | `internal_error` / `upstream_error` | Falha nossa (`upstream_error` = um serviço interno falhou) — tente de novo; informe o `request_id`. Um 502/504 sem JSON vem da borda (Cloudflare), não da API: trate como falha temporária |

---

## Paginação

As listagens de volume usam **cursor** (estável mesmo com dados mudando). Listas pequenas (`/tags`, `/pipeline/stages`, `/pipeline/summary`, `/whatsapp/instances`, `/webhooks/endpoints`) voltam inteiras e não aceitam `limit`/`cursor`; `/tags` traz `meta.truncated` se passar de 1000 itens e `/whatsapp/instances` é limitada a 100.

```
GET /v1/leads?limit=50&cursor=<next_cursor>
```
- `limit`: 1 a 200 (padrão 50).
- A resposta traz `meta.has_more` e `meta.next_cursor`. Envie `next_cursor` no próximo pedido até `has_more = false`.
- Cursor inválido → `400`.

---

## Webhooks de saída

Receba eventos (lead criado, mensagem recebida, campanha concluída…) por HTTPS, assinados com HMAC-SHA256, com reenvio automático. Guia completo: **[webhooks.md](./webhooks.md)**.

---

## Referência de rotas

A lista completa, com parâmetros, exemplos e erros de cada rota, está em **API e Integrações → Referência** (no app) e em [`openapi.json`](./openapi.json). Visão geral:

| Recurso | Rotas |
|---|---|
| Conta | `GET /me` |
| Leads | `GET/POST /leads`, `GET/PATCH/DELETE /leads/:id`, `POST /leads/:id/notes`, `POST /leads/:id/score`, `POST/PUT /leads/:id/tags`, `DELETE /leads/:id/tags/:tag`, `PUT /leads/:id/stage` |
| Busca (Google Maps) | `POST /leads/search` |
| Campanhas | `GET /campaigns`, `POST /campaigns`, `GET /campaigns/:id`, `GET /campaigns/:id/recipients`, `POST /campaigns/:id/dispatch\|pause\|resume\|restart` |
| Formulários | `GET/POST /forms`, `GET/PATCH/DELETE /forms/:id`, `GET /forms/:id/submissions`, `POST /forms/:slug/submissions` |
| Funil | `GET /pipeline/stages`, `GET /pipeline/summary` |
| Grupos de leads | `GET/POST /groups`, `GET/PATCH/DELETE /groups/:id`, `GET/POST /groups/:id/members`, `DELETE /groups/:id/members/:lead_id` |
| Listas inteligentes | `GET/POST /smart-lists`, `GET/PATCH/DELETE /smart-lists/:id`, `GET /smart-lists/:id/leads` |
| Tags | `GET/POST /tags`, `DELETE /tags/:id` |
| WhatsApp | `GET /whatsapp/instances[/:id]`, `GET /templates[/:id]` |
| Conexões de e-mail | `GET /email-configs[/:id]` |
| Analytics | `GET /analytics/summary` |
| Webhooks | `GET/POST /webhooks/endpoints`, `PATCH/DELETE /webhooks/endpoints/:id`, `POST …/rotate-secret`, `POST …/ping`, `GET …/deliveries`, `GET /webhooks/deliveries/:id`, `POST …/redeliver` |

---

## Boas práticas

- **Um token por integração**, com só os escopos necessários — e validade.
- **Nunca** coloque o token em código-fonte, repositório, frontend/navegador ou URL. Use variáveis de ambiente/cofre de segredos.
- Trate `429` respeitando `Retry-After` (backoff), e `5xx` com retry **usando a mesma `Idempotency-Key`**.
- Valide a **assinatura** de todo webhook recebido.
- **Vazou um token?** Revogue-o em API e Integrações → Tokens (vale na hora) e crie outro. Toda ação feita com ele fica no log de atividades.

---

## Operação (equipe DizPara)

- Publicação do domínio `api.dizpara.com/v1` no Cloudflare: [`cloudflare-setup.md`](./cloudflare-setup.md).
- Código: gateway `supabase/functions/api-v1/` + `supabase/functions/_shared/api/`; webhooks `supabase/functions/api-webhook-dispatcher/`; banco: migrations 565–587 (577 = endurecimento pós-revisão adversarial: fila de webhooks com rodízio entre organizações, teto por transação, limite de plano em tokens/endpoints, LGPD nos payloads, assinatura ativa; 578–581 = paridade de cota/permissão com a tela e visibilidade no app; 582–587 = correções da QA ao vivo de 2026-10-03: `custom_fields` atômico, restart de campanha, tags exatas, score nos eventos, auditoria "via API", duplicata sob concorrência, notificação de auto-desativação, apagamento LGPD que também limpa o `source_id` de formulário (586) e auto-desativação de webhook que exige uma série de falhas com duração, não só contagem (587)).
- Variável de ambiente nova: **`API_EDGE_SECRET`** (container de Edge Functions) — chave de borda injetada só pelo Cloudflare. Não confundir com `APP_AUTH_SECRET` (que vai no bundle do frontend). Ver [`cloudflare-setup.md`](./cloudflare-setup.md) e [`docs/ENV.md`](../ENV.md).
- Deploy: ver [`docs/runbooks/deploy-backend-vps.md`](../runbooks/deploy-backend-vps.md) — suba **todo** o `_shared/api/` antes dos `index.ts`.
- Limite do runtime: cada requisição tem **60 s** de relógio (`workerTimeoutMs`); por isso operações longas (busca de leads) respondem `202 processing` em vez de esperar indefinidamente.
