# Webhooks de saída

O DizPara avisa o seu sistema (N8N, Make, backend próprio…) **assim que algo acontece**, fazendo um `POST` HTTPS para uma URL que você cadastra — sem precisar ficar consultando a API.

Cadastre em **API e Integrações → Webhooks** (ou via `POST /v1/webhooks/endpoints`). Limite de endpoints por plano: Básico **1** · Starter **3** · Pro **10** · Business **25**.

## Eventos

| Evento | Quando dispara |
|---|---|
| `lead.created` | Um lead entra na base (formulário, API, importação, busca no Google Maps, Radar, automação…) |
| `lead.updated` | Dados do lead mudam (nome, e-mail, telefone, tags, notas, campos personalizados, atribuição, descadastro…). Atualizações só de *score* **não** disparam |
| `lead.status_changed` | O lead muda de etapa do funil |
| `message.received` | Chega uma mensagem de WhatsApp de um lead (Evolution e API Oficial) |
| `campaign.completed` | Uma campanha termina |
| `form.submitted` | Alguém envia um formulário de captura |

Você escolhe quais eventos cada endpoint recebe. Mudanças feitas por **qualquer** caminho disparam o evento — tela, API, automação ou importação.

## Formato

```http
POST /seu/endpoint HTTP/1.1
Content-Type: application/json
User-Agent: DizPara-Webhooks/1.0
X-DizPara-Event: lead.created
X-DizPara-Delivery: 7c1e2a8e-3b6f-4a35-9f43-5d5f7a1c9c10
X-DizPara-Signature: t=1790000000,v1=5b0f3e…c91
```
```json
{
  "id": "evt_6f1d0c2a4b7e4f6e9c3a1d5b8e2f7a90",
  "api_version": "v1",
  "event": "lead.created",
  "created_at": "2026-10-02T19:44:30.842Z",
  "organization_id": "1ebf2337-4e4e-4180-839b-3da2a7218f77",
  "data": { "lead": { "id": "…", "name": "Clínica Sorriso", "…": "…" } }
}
```

- `id` identifica o **evento**. Ele é o mesmo em todas as tentativas e em reenvios manuais — use-o para **deduplicar** (entrega *pelo menos uma vez*).
- `X-DizPara-Delivery` identifica a **entrega** (uma tentativa de enviar um evento a um endpoint).
- A ordem de chegada **não é garantida** — use `created_at` se precisar ordenar.

### `data` por evento

| Evento | `data` |
|---|---|
| `lead.created` | `{ "lead": <lead> }` |
| `lead.updated` | `{ "lead": <lead>, "changed_fields": ["name", "tags"] }` |
| `lead.status_changed` | `{ "lead": <lead>, "previous_status": "novo", "status": "qualificado" }` |
| `message.received` | `{ "message": { "id", "lead_id", "instance_id", "phone", "body", "media_type", "media_url", "external_id", "interactive_reply", "received_at" }, "lead": { "id", "name", "email", "phone", "status" } \| null }` |
| `campaign.completed` | `{ "campaign": { "id", "name", "channel", "campaign_type", "status", "total_recipients", "sent_count", "failed_count", "open_count", "click_count", "started_at", "completed_at" } }` |
| `form.submitted` | `{ "form": { "id", "title", "slug" }, "lead": { "id", "name", "email", "phone" }, "lead_created": true, "answers": { "<campo>": "<resposta>" }, "consent_given": true }` |
| `webhook.ping` | `{ "message": "Evento de teste enviado pelo DizPara" }` (enviado pelo botão **Enviar teste**) |

**Objeto `lead`** (mesmo formato de `GET /v1/leads/:id`, exceto `is_favorite`, que é por usuário): `id, name, email, phone, category, address, city, state, website, rating, review_count, business_status, cnpj, company_name, company_size, company_cnae, company_state, company_status, company_legal_nature, company_founded_at, company_capital_social, company_tax_regime, source, source_id, status, tags, notes, custom_fields, lead_score, assigned_to, created_by, whatsapp_valid, whatsapp_validated_at, unsubscribed_email, unsubscribed_whatsapp, unsubscribed_at, unsubscribed_reason, consent_given, consent_at, created_at`.

Nunca vão nos eventos: dados internos de pontuação, anotações da IA, IP/user-agent do consentimento e URLs de foto.

## Verifique a assinatura (obrigatório)

Qualquer um pode fazer um `POST` na sua URL — **só aceite requisições com assinatura válida**.

O header `X-DizPara-Signature` tem a forma `t=<unix segundos>,v1=<hex>`, onde `v1 = HMAC-SHA256(segredo, "<t>.<corpo bruto>")`. O **segredo** (`whsec_…`) aparece **uma única vez**, ao criar o endpoint (ou ao girar o segredo). A **chave do HMAC é a string inteira** `whsec_…`, em UTF-8, **incluindo o prefixo `whsec_`** — não remova o prefixo nem decodifique base64 (quem usa bibliotecas Svix/Standard Webhooks costuma decodificar; aqui não).

1. Leia o **corpo bruto** (os bytes exatos recebidos — não reserialize o JSON).
2. Calcule `HMAC-SHA256(segredo, t + "." + corpo)` em hexadecimal.
3. Compare com `v1` em **tempo constante**.
4. Rejeite se `t` tiver mais de **5 minutos** (evita replay de uma captura antiga).

### Node.js
```js
import crypto from 'node:crypto'

export function verifyDizParaSignature(rawBody, header, secret, toleranceSec = 300) {
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=')))
  const t = Number(parts.t)
  if (!t || Math.abs(Date.now() / 1000 - t) > toleranceSec) return false
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex')
  const a = Buffer.from(expected), b = Buffer.from(parts.v1 ?? '')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}
```

### Python
```python
import hmac, hashlib, time

def verify_dizpara_signature(raw_body: bytes, header: str, secret: str, tolerance=300) -> bool:
    parts = dict(p.split("=", 1) for p in header.split(","))
    t = int(parts.get("t", "0"))
    if not t or abs(time.time() - t) > tolerance:
        return False
    expected = hmac.new(secret.encode(), f"{t}.".encode() + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, parts.get("v1", ""))
```

### PHP
```php
function verifyDizParaSignature(string $rawBody, string $header, string $secret, int $tolerance = 300): bool {
    parse_str(str_replace(',', '&', $header), $parts);
    $t = (int)($parts['t'] ?? 0);
    if (!$t || abs(time() - $t) > $tolerance) return false;
    $expected = hash_hmac('sha256', $t . '.' . $rawBody, $secret);
    return hash_equals($expected, $parts['v1'] ?? '');
}
```

> **No N8N:** no nó **Webhook** deixe *Raw Body* ligado e valide a assinatura num nó **Code** antes de seguir o fluxo.

## Como responder

- Responda **2xx em até 10 segundos**. Faça o trabalho pesado depois (fila) — responda rápido.
- **Redirecionamentos (301/302/…) não são seguidos** e contam como falha definitiva: cadastre a URL final.
- A URL precisa ser **HTTPS** e apontar para um endereço **público**: `localhost`, nomes internos (`.local`, `.internal`, host sem ponto) e IPs de rede local/reservados (privados, CGNAT `100.64.0.0/10`, link-local, multicast, IPv6 ULA/6to4 etc.) são recusados **ao cadastrar** (erro 400) e de novo **a cada entrega**. A checagem vale também para nomes que **resolvem por DNS** para um endereço desses (por exemplo `127.0.0.1.nip.io` ou `localtest.me`): o cadastro é recusado com `400`, e como o DNS é consultado de novo em cada entrega, um domínio que passe a apontar para um IP interno depois do cadastro também é barrado. Um domínio que ainda não tem registro DNS é aceito (você pode configurá-lo depois).
- As mensagens de erro de conexão no histórico são **por categoria** (certificado inválido, DNS, conexão recusada) — o DizPara não repassa o texto cru do erro.

## Reenvio automático

Qualquer resposta que não seja 2xx (ou timeout/erro de conexão) é repetida com espera crescente:

| Tentativa | Espera até a próxima |
|---|---|
| 1ª falha | 30 segundos |
| 2ª falha | 2 minutos |
| 3ª falha | 8 minutos |
| 4ª falha | 32 minutos |
| 5ª falha | ~2 horas e 8 minutos |
| 6ª falha | entrega marcada como **esgotada** |

Entregas esgotadas ficam no histórico por 30 dias (concluídas, por 7) e podem ser **reenviadas manualmente** (botão *Reenviar* ou `POST /v1/webhooks/deliveries/:id/redeliver`) — o evento sai com o mesmo `id`.

### Desativação automática
Se um endpoint acumular **30 falhas seguidas, nenhum sucesso na última hora e a série de falhas durar mais de 1 hora**, o DizPara o **desativa** para não ficar insistindo num destino fora do ar. Ele registra o fato no log de atividades **e avisa a organização** com uma notificação no sino (categoria *Sistema*, com link para *API e Integrações*) — sem esse aviso a integração pararia em silêncio. Corrija o destino e **reative** em *Webhooks → Reativar* (ou `PATCH /v1/webhooks/endpoints/:id` com `{"status":"active"}`) — o contador zera.

Você também pode **pausar** um endpoint a qualquer momento sem apagá-lo.

## Quando um evento é (ou não) gerado

Os eventos nascem no banco, junto com a escrita que os causa. As regras abaixo valem para **todos** os caminhos (tela, API, formulário público, WhatsApp):

- **Assinatura ativa:** organização suspensa, cancelada ou em atraso **não gera eventos** (a mesma regra que faz a API responder `403`). Nesse período o endpoint continua com status `active`, mas a listagem traz `delivery_blocked_reason: "subscription_inactive"` explicando por que nada chega. Entregas que já estavam na fila antes da suspensão continuam sendo enviadas.
- **Um evento por mudança.** Cada alteração gera o seu próprio `lead.updated`, e cada payload mostra o lead **naquele momento**: adicionar 3 tags com `POST /v1/leads/:id/tags` gera 3 eventos (o último traz a lista completa), e trocar as tags com `PUT` (remover 3, adicionar 1) gera 4. Trate os eventos como uma sequência e use `changed_fields` e a ordem de `created_at`, não a quantidade, para saber o que mudou. O `lead_score` do payload é o valor já recalculado, igual ao de `GET /v1/leads/:id`.
- **Quem criou o endpoint ainda precisa pertencer à organização.** Se o administrador que o cadastrou sair ou for transferido, o endpoint para de receber dados (outro administrador pode recriá-lo).
- **Eventos com dados de pessoas exigem a permissão "Exportar leads" de quem criou o endpoint** (`lead.created`, `lead.updated`, `lead.status_changed`, `message.received` e `form.submitted` — a mesma regra que libera a exportação de leads na tela). Sem ela, cadastrar ou editar o endpoint com esses eventos é recusado (`403`); se a permissão for retirada depois, o endpoint **para de receber** esses eventos na hora, inclusive as entregas que já estavam na fila (elas são encerradas como `exhausted`, com o motivo em `last_error`). `campaign.completed`, que só leva contagens, não exige nada. Owner e admin têm a permissão por padrão; membros não.
- **Quem muda o destino passa a ser o responsável pelo endpoint.** Ao alterar a `url` ou os `events` de um endpoint, a pessoa (ou o dono do token) que fez a mudança vira o criador dele, e é a permissão dessa pessoa que vale daí em diante. Assim, um admin sem "Exportar leads" não consegue redirecionar o endpoint de quem exporta, e um admin que exporta consegue assumir um endpoint cujo criador perdeu a permissão.
- **Histórico e reenvio de eventos com dados de pessoas também exigem "Exportar leads".** Sem a permissão, o histórico de entregas mostra só os metadados (status, tentativas, código HTTP): o `payload` vem como `{ "redacted": true }` e o `response_snippet` (que pode ecoar o corpo enviado) vem vazio; e reenviar uma entrega desse tipo exige a permissão de quem reenvia **e** de quem criou o endpoint. Eventos `campaign.completed` e o teste (`webhook.ping`) continuam visíveis.
- **Limite do plano:** se a organização voltar a um plano com menos endpoints (downgrade), só os **mais antigos** (até o limite do plano) continuam entregando. Os demais voltam a funcionar num upgrade — nada é apagado.
- **`message.received` só para mensagens recentes** (últimas 24 h). A importação do histórico de uma conexão nova **não** dispara esse evento.
- **`message.phone` (e `lead.phone`) podem vir `null`.** Quando um contato do WhatsApp oficial adota um *nome de usuário*, a Meta deixa de informar o telefone dele; se esse contato é um lead que você já tem, a mensagem chega com `message.phone: null` e o `message.lead_id` / `lead.id` identificam quem escreveu — use esses ids, nunca o telefone, como chave. O DizPara não expõe o identificador interno da Meta (BSUID) nem o nome de usuário nesta API.
- **Operações em massa:** para proteger a escrita do lead, uma única transação gera no máximo **1.500 entregas** por organização; acima disso os eventos individuais daquela operação são descartados (ex.: apagar uma tag usada em 10 mil leads). Se você depende de cada mudança, **reconcilie periodicamente** com `GET /v1/leads`.
- **Evento muito grande** (acima de 256 KB, ex.: lead com anotações gigantes): o evento sai **reduzido** (`data.truncated: true`, `data.reason`, `data.lead_id`) — busque o detalhe com `GET /v1/leads/:id`.
- **Exclusão LGPD:** ao apagar os dados de um lead, os eventos dele guardados no histórico (e as respostas idempotentes que o citam) também são apagados e **não podem mais ser reenviados**.
- **Lead excluído (`DELETE /v1/leads/:id` ou pela tela):** o histórico de entregas dos eventos daquele lead (`lead.*`, `message.received` e `form.submitted` — todo evento cujo payload cita o lead) fica guardado pelo prazo normal (7/30 dias), mas o detalhe da entrega passa a mostrar `payload: { "redacted": true, "reason": "O lead deste evento foi excluído." }` e `response_snippet` vazio; na **listagem** de entregas o `response_snippet` também some. O **reenvio é recusado** (`409`). O mesmo vale para um lead anonimizado.
- **Ações manuais têm teto próprio:** `ping` e `redeliver` somam no máximo **20 por minuto por organização**. Acima disso a API responde `429 rate_limited` com `error.details.limited_by = "webhook_manual_actions"` e o header `Retry-After`.
- **Justiça entre organizações:** a fila de envio é dividida em rodízio entre as organizações; uma organização com milhares de eventos pendentes não atrasa as outras.

## Histórico de entregas

Em *Webhooks → ver entregas* (ou `GET /v1/webhooks/endpoints/:id/deliveries`): evento, status (`pending`, `delivering`, `delivered`, `exhausted`), tentativas, código HTTP, trecho da resposta do seu servidor e o payload enviado — o que basta para depurar sem adivinhar.

## Segurança

- **Gire o segredo** se suspeitar de vazamento (*Girar segredo*): o antigo deixa de valer na hora e o novo é mostrado uma vez.
- O segredo fica guardado cifrado no cofre do DizPara; nunca é devolvido em listagens.
- Cada endpoint tem fila limitada (10.000 entregas pendentes) e cada evento até 256 KB.
- Tudo é auditado: cadastro, alteração, giro de segredo, exclusão e desativação automática aparecem no log de atividades da organização.
