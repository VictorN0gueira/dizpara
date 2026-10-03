import type { ApiParamDoc, ApiResourceDoc } from '../apiReference.types'

const ENDPOINT_ID = '8d2f6a41-5c3b-4e97-a1d0-7b9e3c5f2a68'
const DELIVERY_ID = '5e7a9c20-3d14-4b86-9f02-a6c8e1d47b93'
const ORG_ID = '1ebf2337-4e4e-4180-839b-3da2a7218f77'

// Mesmo formato que a tela API e Integrações > Webhooks lista. O segredo nunca vem aqui.
const endpointExample = {
  id: ENDPOINT_ID,
  name: 'N8N - novos leads',
  url: 'https://n8n.minhaempresa.com.br/webhook/dizpara-leads',
  events: ['lead.created', 'lead.status_changed'],
  status: 'active',
  consecutive_failures: 0,
  last_success_at: '2026-10-02T19:44:31.512Z',
  last_failure_at: null,
  disabled_at: null,
  disabled_reason: null,
  created_at: '2026-09-25T15:10:08.274Z',
  created_by: '9a4c2d10-6b1e-4f3a-8c57-2d9e0b7f1a44',
  created_by_name: 'Mariana Albuquerque',
  open_deliveries: 0,
  delivery_blocked_reason: null,
}

const deliveredExample = {
  id: DELIVERY_ID,
  endpoint_id: ENDPOINT_ID,
  event_type: 'lead.created',
  status: 'delivered',
  attempts: 1,
  max_attempts: 6,
  next_retry_at: '2026-10-02T19:44:30.901Z',
  last_attempt_at: '2026-10-02T19:44:31.480Z',
  response_code: 200,
  response_snippet: '{"ok":true}',
  last_error: null,
  created_at: '2026-10-02T19:44:30.901Z',
  delivered_at: '2026-10-02T19:44:31.512Z',
}

const exhaustedExample = {
  id: 'a3c19f6e-7b82-4d05-8e41-c0d92b5a1f73',
  endpoint_id: ENDPOINT_ID,
  event_type: 'lead.status_changed',
  status: 'exhausted',
  attempts: 6,
  max_attempts: 6,
  next_retry_at: '2026-10-02T11:12:40.220Z',
  last_attempt_at: '2026-10-02T11:12:40.220Z',
  response_code: 503,
  response_snippet: 'Service Unavailable',
  last_error: 'O endpoint respondeu HTTP 503.',
  created_at: '2026-10-02T02:58:12.034Z',
  delivered_at: null,
}

const endpointIdParam: ApiParamDoc = {
  name: 'id',
  in: 'path',
  type: 'uuid',
  required: true,
  description: 'ID do endpoint de webhook (campo `id` de `GET /webhooks/endpoints`).',
}

const deliveryIdParam: ApiParamDoc = {
  name: 'id',
  in: 'path',
  type: 'uuid',
  required: true,
  description: 'ID da entrega (campo `id` de `GET /webhooks/endpoints/:id/deliveries`).',
}

const EVENTS_HINT =
  'Valores aceitos: `lead.created`, `lead.updated`, `lead.status_changed`, `message.received`, `campaign.completed` e `form.submitted`. Todos, menos `campaign.completed` (só contagens), levam dados de pessoas: assiná-los exige que o token tenha também o escopo `leads:read` (senão 403 `insufficient_scope`).'

export const webhooksDoc: ApiResourceDoc = {
  id: 'webhooks',
  title: 'Webhooks de saída (gestão)',
  description:
    'Cadastre o endereço do seu sistema (N8N, Make, backend próprio), escolha os eventos e acompanhe as entregas. Estas rotas só gerenciam os endpoints; o formato do que o DizPara envia, a assinatura HMAC e o reenvio automático estão no guia de Webhooks. Exigem o escopo `webhooks:manage`, que só donos e administradores podem ter.',
  endpoints: [
    {
      id: 'webhooks-endpoints-list',
      method: 'GET',
      path: '/webhooks/endpoints',
      scope: 'webhooks:manage',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Lista os endpoints de webhook da organização',
      description:
        'Devolve todos os endpoints cadastrados, do mais novo para o mais antigo, sem paginação. `status` é `active` (recebendo), `paused` (pausado por você) ou `disabled` (desativado pelo sistema após muitas falhas seguidas — `disabled_reason` explica o motivo). ' +
        '`consecutive_failures` conta as falhas seguidas desde o último sucesso e `open_deliveries` as entregas ainda na fila (até 1000). ' +
        '`delivery_blocked_reason` avisa quando um endpoint `active` **não está entregando nada**: `subscription_inactive` (a assinatura da organização está cancelada, em atraso ou suspensa: nenhum endpoint recebe eventos), `plan_limit` (o plano comporta menos endpoints do que existem e este ficou de fora — só valem os mais antigos), `creator_missing` (quem o registrou saiu da organização) ou `export_permission` (assina eventos com dados de lead e quem o registrou perdeu a permissão de exportar leads); `null` quando está tudo certo. ' +
        'O segredo de assinatura **nunca** vem nesta lista.',
      successStatus: 200,
      params: [],
      responseExample: [endpointExample],
      errors: [],
    },
    {
      id: 'webhooks-endpoints-create',
      method: 'POST',
      path: '/webhooks/endpoints',
      scope: 'webhooks:manage',
      rateClass: 'write',
      idempotency: 'none',
      summary: 'Registra um endpoint de webhook (o segredo de assinatura é mostrado UMA vez)',
      description:
        'Cadastra um endereço para receber eventos. A URL precisa ser `https://` e apontar para um endereço público, sem usuário e senha embutidos. ' +
        'A resposta traz o `secret` (`whsec_…`) usado para conferir a assinatura de cada entrega: ele aparece **somente aqui** (e ao girar o segredo) — copie e guarde na hora, pois não há como consultá-lo depois. ' +
        'Por isso esta rota **não** aceita `Idempotency-Key` (o DizPara não guarda o segredo em nenhum cache de respostas); se a resposta se perder, use `POST /webhooks/endpoints/:id/rotate-secret` para gerar outro. ' +
        'O endpoint já nasce `active`. Para testar, use `POST /webhooks/endpoints/:id/ping`.',
      successStatus: 201,
      params: [
        { name: 'name', in: 'body', type: 'string', required: true, description: 'Nome para você identificar o endpoint, de 1 a 100 caracteres.' },
        { name: 'url', in: 'body', type: 'string', required: true, description: 'URL que receberá os eventos. Só `https://`, até 2048 caracteres, sem usuário e senha.' },
        { name: 'events', in: 'body', type: 'string[]', required: true, description: `Eventos que este endpoint recebe, pelo menos um (repetidos são ignorados). ${EVENTS_HINT}` },
      ],
      requestExample: {
        name: 'N8N - novos leads',
        url: 'https://n8n.minhaempresa.com.br/webhook/dizpara-leads',
        events: ['lead.created', 'lead.status_changed'],
      },
      responseExample: {
        id: ENDPOINT_ID,
        name: 'N8N - novos leads',
        url: 'https://n8n.minhaempresa.com.br/webhook/dizpara-leads',
        events: ['lead.created', 'lead.status_changed'],
        status: 'active',
        secret: 'whsec_SEU_SEGREDO',
      },
      errors: [
        { status: 400, code: 'invalid_request', when: 'Corpo inválido: `name` vazio ou com mais de 100 caracteres, `url` que não é `https://` válida, `events` vazio ou com valor desconhecido, ou campo desconhecido no corpo.' },
        { status: 402, code: 'plan_limit_reached', when: 'A organização já tem o número máximo de endpoints do plano. Exclua um endpoint ou faça upgrade.' },
      ],
      quotaNote:
        'Ocupa 1 vaga do limite de endpoints do plano: Básico 1, Starter 3, Pro 10 e Business 25 (o Business sob medida pode ter outro valor). Endpoints pausados e desativados também ocupam vaga até serem excluídos.',
    },
    {
      id: 'webhooks-endpoints-update',
      method: 'PATCH',
      path: '/webhooks/endpoints/:id',
      scope: 'webhooks:manage',
      rateClass: 'write',
      idempotency: 'none',
      summary: 'Altera nome, URL, eventos ou pausa/reativa um endpoint',
      description:
        'Altera só o que você enviar (pelo menos um campo). `events` substitui a lista inteira de eventos. ' +
        'Com `status: "paused"` o endpoint para de receber eventos sem ser apagado; com `status: "active"` ele volta a receber — inclusive um endpoint que o sistema desativou sozinho (`disabled`) após falhas seguidas — e o contador de falhas é zerado. Trocar a `url` também zera o contador. ' +
        '`disabled` não pode ser enviado: é um status que só o sistema define. O segredo de assinatura não muda aqui (use `rotate-secret`). A resposta é o endpoint já atualizado, no mesmo formato da listagem.',
      successStatus: 200,
      params: [
        endpointIdParam,
        { name: 'name', in: 'body', type: 'string', required: false, description: 'Novo nome, de 1 a 100 caracteres.' },
        { name: 'url', in: 'body', type: 'string', required: false, description: 'Nova URL de destino. Só `https://`, até 2048 caracteres, sem usuário e senha.' },
        { name: 'events', in: 'body', type: 'string[]', required: false, description: `Nova lista completa de eventos, pelo menos um. ${EVENTS_HINT}` },
        { name: 'status', in: 'body', type: 'string', required: false, description: '`active` para ativar/reativar ou `paused` para pausar.' },
      ],
      requestExample: { status: 'active' },
      responseExample: endpointExample,
      errors: [
        { status: 400, code: 'invalid_request', when: 'ID inválido; corpo sem nenhum campo; `url` que não é `https://` válida; `events` vazio ou com valor desconhecido; `status` diferente de `active`/`paused`; campo desconhecido.' },
        { status: 404, code: 'not_found', when: 'Não existe um endpoint com esse `id` na sua organização.' },
      ],
    },
    {
      id: 'webhooks-endpoints-delete',
      method: 'DELETE',
      path: '/webhooks/endpoints/:id',
      scope: 'webhooks:manage',
      rateClass: 'write',
      idempotency: 'none',
      summary: 'Remove um endpoint (e apaga o segredo e o histórico de entregas)',
      description:
        'Exclui o endpoint de vez: o segredo de assinatura e todo o histórico de entregas dele também são apagados, e não há como desfazer. Se você só quer parar de receber eventos por um tempo, pause o endpoint com `PATCH` em vez de excluir. A exclusão libera a vaga no limite de endpoints do plano.',
      successStatus: 200,
      params: [endpointIdParam],
      responseExample: { id: ENDPOINT_ID, deleted: true },
      errors: [
        { status: 400, code: 'invalid_request', when: 'O `id` não é um UUID válido.' },
        { status: 404, code: 'not_found', when: 'Não existe um endpoint com esse `id` na sua organização.' },
      ],
    },
    {
      id: 'webhooks-endpoints-rotate-secret',
      method: 'POST',
      path: '/webhooks/endpoints/:id/rotate-secret',
      scope: 'webhooks:manage',
      rateClass: 'write',
      idempotency: 'none',
      summary: 'Gera um novo segredo de assinatura (o anterior deixa de valer; o novo aparece UMA vez)',
      description:
        'Gere um novo segredo se suspeitar que o atual vazou. O segredo antigo deixa de valer na hora e o novo (`whsec_…`) aparece **somente nesta resposta** — copie e atualize o seu receptor logo em seguida. ' +
        'Entregas que ainda não foram enviadas (inclusive novas tentativas de entregas que falharam) já saem assinadas com o segredo novo.',
      successStatus: 200,
      params: [endpointIdParam],
      responseExample: { id: ENDPOINT_ID, secret: 'whsec_SEU_SEGREDO' },
      errors: [
        { status: 400, code: 'invalid_request', when: 'O `id` não é um UUID válido.' },
        { status: 404, code: 'not_found', when: 'Não existe um endpoint com esse `id` na sua organização.' },
      ],
    },
    {
      id: 'webhooks-endpoints-ping',
      method: 'POST',
      path: '/webhooks/endpoints/:id/ping',
      scope: 'webhooks:manage',
      rateClass: 'write',
      idempotency: 'none',
      summary: 'Envia um evento de teste (webhook.ping) para o endpoint',
      description:
        'Enfileira um evento de teste `webhook.ping` para o endpoint e responde na hora com `202` e o `delivery_id` da entrega; o envio em si acontece em segundos (a fila é verificada a cada 30 segundos). ' +
        'Para ver se o seu servidor respondeu, consulte `GET /webhooks/deliveries/:id` com esse `delivery_id`. O endpoint precisa estar `active`. Testes e reenvios manuais somados têm um limite de 20 por minuto por organização.',
      successStatus: 202,
      params: [endpointIdParam],
      responseExample: { delivery_id: DELIVERY_ID },
      errors: [
        { status: 400, code: 'invalid_request', when: 'ID inválido, endpoint pausado ou desativado (reative antes de testar) ou fila de entregas do endpoint cheia (10.000 pendentes).' },
        { status: 404, code: 'not_found', when: 'Não existe um endpoint com esse `id` na sua organização.' },
        { status: 429, code: 'rate_limited', when: 'Mais de 20 testes/reenvios manuais no último minuto na organização. Aguarde um minuto.' },
      ],
    },
    {
      id: 'webhooks-deliveries-list',
      method: 'GET',
      path: '/webhooks/endpoints/:id/deliveries',
      scope: 'webhooks:manage',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Histórico de entregas de um endpoint (mais recentes primeiro)',
      description:
        'Lista as entregas do endpoint, da mais recente para a mais antiga, sem o conteúdo enviado (para ver o `payload` use `GET /webhooks/deliveries/:id`). ' +
        '`status` é `pending` (aguardando envio ou nova tentativa), `delivering` (sendo enviada), `delivered` (seu servidor respondeu 2xx) ou `exhausted` (todas as tentativas falharam). `response_code` e `response_snippet` mostram o que o seu servidor respondeu na última tentativa (trecho de até 1000 caracteres) e `last_error` o motivo quando houve falha. ' +
        'Entregas concluídas ficam guardadas por 7 dias; as demais, por 30. A resposta é paginada: continue com `meta.next_cursor` enquanto `meta.has_more` for `true`.',
      successStatus: 200,
      params: [
        endpointIdParam,
        { name: 'limit', in: 'query', type: 'integer', required: false, description: 'Quantidade de entregas por página, de 1 a 200. Padrão: 50.' },
        { name: 'cursor', in: 'query', type: 'string', required: false, description: 'Valor de `meta.next_cursor` da página anterior, para buscar a próxima. Omita na primeira página.' },
      ],
      responseExample: [deliveredExample, exhaustedExample],
      errors: [
        { status: 400, code: 'invalid_request', when: 'O `id` não é um UUID válido, ou `limit`/`cursor` são inválidos.' },
        { status: 404, code: 'not_found', when: 'Não existe um endpoint com esse `id` na sua organização.' },
      ],
    },
    {
      id: 'webhooks-deliveries-get',
      method: 'GET',
      path: '/webhooks/deliveries/:id',
      scope: 'webhooks:manage',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Detalhe de uma entrega, incluindo o payload enviado',
      description:
        'Devolve uma entrega com todos os campos da listagem mais o `payload`: o evento completo exatamente como foi (ou será) enviado ao seu servidor, com `id` do evento, `event`, `created_at`, `organization_id` e `data`. No exemplo, o lead aparece resumido. ' +
        'Use para depurar: junto com `response_code`, `response_snippet` e `last_error`, mostra o que foi enviado e o que o seu servidor respondeu. ' +
        'Em eventos com dados de pessoas (`lead.*`, `message.received`, `form.submitted`), o dono do token precisa ter a permissão **Exportar leads**: sem ela o `payload` vem como `{ "redacted": true, "reason": ... }` e o `response_snippet` vem `null`; os metadados continuam disponíveis. Se o lead do evento foi excluído ou anonimizado (qualquer evento cujo payload cite o lead), o `payload` vem `{ "redacted": true, "reason": "O lead deste evento foi excluído." }` e o `response_snippet` vem `null`; a listagem também limpa o `response_snippet` dessas entregas. `campaign.completed` e o teste (`webhook.ping`) não são ocultados.',
      successStatus: 200,
      params: [deliveryIdParam],
      responseExample: {
        ...deliveredExample,
        payload: {
          id: 'evt_6f1d0c2a4b7e4f6e9c3a1d5b8e2f7a90',
          api_version: 'v1',
          event: 'lead.created',
          created_at: '2026-10-02T19:44:30.842Z',
          organization_id: ORG_ID,
          data: {
            lead: {
              id: '2c8e5a17-9d34-4b60-a1f7-3e6b0d9c4a52',
              name: 'Clínica Sorriso Recife',
              email: 'contato@clinicasorriso.com.br',
              phone: '5581999990001',
              status: 'novo',
              tags: ['clinica'],
              created_at: '2026-10-02T19:44:30.610Z',
            },
          },
        },
      },
      errors: [
        { status: 400, code: 'invalid_request', when: 'O `id` não é um UUID válido.' },
        { status: 404, code: 'not_found', when: 'Não existe uma entrega com esse `id` na sua organização.' },
      ],
    },
    {
      id: 'webhooks-deliveries-redeliver',
      method: 'POST',
      path: '/webhooks/deliveries/:id/redeliver',
      scope: 'webhooks:manage',
      rateClass: 'write',
      idempotency: 'none',
      summary: 'Reenvia uma entrega já concluída ou esgotada (mesmo evento, nova tentativa)',
      description:
        'Cria uma nova entrega com o mesmo evento: o `id` do evento no payload é o mesmo (seu sistema pode deduplicar), mas a entrega tem um novo `delivery_id`, o contador de tentativas volta a zero e o cabeçalho `X-DizPara-Delivery` é novo. A resposta é `202` com o `delivery_id` da **nova** entrega, que sai em seguida. ' +
        'Só dá para reenviar entregas `delivered` ou `exhausted` — as que ainda estão em andamento já têm novas tentativas automáticas — e o endpoint precisa estar `active`. Testes e reenvios manuais somados têm um limite de 20 por minuto por organização. Reenviar um evento com dados de pessoas (`lead.*`, `message.received`, `form.submitted`) exige que o dono do token **e** quem criou o endpoint tenham a permissão **Exportar leads** (erro 403 `forbidden` caso contrário).',
      successStatus: 202,
      params: [deliveryIdParam],
      responseExample: { delivery_id: 'f08b3d6a-2e91-4c57-a7d4-19c5e8b0a362' },
      errors: [
        { status: 400, code: 'invalid_request', when: 'ID inválido, entrega ainda em andamento (`pending`/`delivering`), endpoint pausado ou desativado (reative antes de reenviar) ou fila de entregas do endpoint cheia (10.000 pendentes).' },
        { status: 404, code: 'not_found', when: 'Não existe uma entrega com esse `id` na sua organização.' },
        { status: 409, code: 'conflict', when: 'O lead do evento foi excluído ou anonimizado: a entrega não pode mais ser reenviada.' },
        { status: 429, code: 'rate_limited', when: 'Mais de 20 testes/reenvios manuais no último minuto na organização. Aguarde um minuto.' },
      ],
    },
  ],
}
