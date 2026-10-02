import type { ApiErrorDoc, ApiParamDoc, ApiResourceDoc } from '../apiReference.types'
import { EXPORT_DESCRIPTION_NOTE, EXPORT_PERMISSION_ERROR, EXPORT_SUMMARY_SUFFIX } from './exportPermission'

// Referência das rotas de campanhas. A VERDADE é o código em
// supabase/functions/_shared/api/routes/campaigns.ts (+ migration 573); a suíte
// referenceParity.test.ts confere método, caminho, escopo, rate class, idempotência
// e resumo contra docs/api/routes.snapshot.json.

const CAMPAIGN_ID = '7b1f3c52-9a4e-4d0b-8c27-5e6a91d4f3b8'
const EMAIL_CAMPAIGN_ID = '2f6d9a18-3b5c-4e71-9a0d-c84e7b13f6a2'
const INSTANCE_ID = 'c3a9e1d4-52b7-4f08-9d6e-1a7b8c4e2f90'
const EMAIL_CONFIG_ID = '9e4a7c20-6d13-4b85-a1f9-3c5e8d2b7a64'
const LEAD_ID = 'e8d2a6b0-4c91-4f37-a5d3-0b9c7e1f2a46'
const OTHER_LEAD_ID = '41b7f3c9-8e25-4a60-b2d1-9f0a6c3e5d78'

const idParam: ApiParamDoc = {
  name: 'id',
  in: 'path',
  type: 'uuid',
  required: true,
  description: 'ID da campanha (o campo `id` devolvido por `GET /campaigns`).',
}

const limitParam: ApiParamDoc = {
  name: 'limit',
  in: 'query',
  type: 'integer',
  required: false,
  description: 'Itens por página, de 1 a 200 (padrão 50).',
}

const cursorParam: ApiParamDoc = {
  name: 'cursor',
  in: 'query',
  type: 'string',
  required: false,
  description: 'Valor de `meta.next_cursor` da página anterior. Omita na primeira página.',
}

const requiredIdempotencyKey: ApiParamDoc = {
  name: 'Idempotency-Key',
  in: 'header',
  type: 'string',
  required: true,
  description:
    'Chave única por operação (1 a 255 caracteres: letras, números, `_`, `-`, `:` e `.`), por exemplo um UUID. Repetir a mesma chave devolve a resposta original, sem executar nada de novo e sem cobrar cota.',
}

const optionalIdempotencyKey: ApiParamDoc = {
  name: 'Idempotency-Key',
  in: 'header',
  type: 'string',
  required: false,
  description:
    'Opcional. Chave única por operação (1 a 255 caracteres: letras, números, `_`, `-`, `:` e `.`). Repetir a mesma chave devolve a resposta original sem executar de novo.',
}

const invalidIdError: ApiErrorDoc = {
  status: 400,
  code: 'invalid_request',
  when: 'O `id` da campanha não é um UUID válido, ou o `Idempotency-Key` enviado tem formato inválido.',
}

const adminOnlyError: ApiErrorDoc = {
  status: 403,
  code: 'forbidden',
  when: 'O dono do token não tem o papel owner nem admin na organização. Esta regra vale mesmo que o token tenha o escopo `campaigns:send`.',
}

const notFoundError: ApiErrorDoc = {
  status: 404,
  code: 'not_found',
  when: 'A campanha não existe ou pertence a outra organização.',
}

const campaignListExample = [
  {
    id: CAMPAIGN_ID,
    name: 'Black Friday - Clínicas do Recife',
    channel: 'whatsapp',
    campaign_type: 'marketing',
    status: 'enviando',
    pause_reason: null,
    subject: null,
    total_recipients: 240,
    sent_count: 112,
    failed_count: 3,
    open_count: 0,
    click_count: 0,
    scheduled_at: null,
    started_at: '2026-10-02T13:05:12.481+00:00',
    completed_at: null,
    end_at: null,
    created_at: '2026-10-01T18:20:41.207+00:00',
    updated_at: '2026-10-02T13:41:09.032+00:00',
    daily_limit: 150,
    send_speed: 'medio',
    work_hours_start: '08:00',
    work_hours_end: '18:00',
    schedule_id: null,
    occurrence_number: null,
    whatsapp_instance_id: INSTANCE_ID,
    email_config_id: null,
    whatsapp_template_id: null,
    message_mode: null,
  },
  {
    id: EMAIL_CAMPAIGN_ID,
    name: 'Newsletter de outubro',
    channel: 'email',
    campaign_type: 'prospecting',
    status: 'concluida',
    pause_reason: null,
    subject: 'Novidades de outubro para a sua clínica',
    total_recipients: 500,
    sent_count: 487,
    failed_count: 13,
    open_count: 142,
    click_count: 37,
    scheduled_at: null,
    started_at: '2026-09-28T12:00:03.120+00:00',
    completed_at: '2026-09-28T14:26:51.774+00:00',
    end_at: null,
    created_at: '2026-09-27T20:11:05.640+00:00',
    updated_at: '2026-09-28T14:26:51.774+00:00',
    daily_limit: null,
    send_speed: 'medio',
    work_hours_start: null,
    work_hours_end: null,
    schedule_id: null,
    occurrence_number: null,
    whatsapp_instance_id: null,
    email_config_id: EMAIL_CONFIG_ID,
    whatsapp_template_id: null,
    message_mode: null,
  },
]

const campaignDetailExample = {
  ...campaignListExample[0],
  body_text: 'Olá {nome}! A Black Friday chegou: 30% de desconto em todos os planos até domingo. Quer saber mais?',
  body_html: null,
  body_variants: null,
  media_type: null,
  random_interval: true,
  send_optout_footer: true,
  has_media: false,
  interactive_kind: null,
  stats: {
    pending: 125,
    processing: 0,
    sent: 112,
    failed: 3,
    skipped: 0,
    opened: 0,
    clicked: 0,
    delivered: 104,
    read: 61,
    replied: 9,
  },
}

const recipientsExample = [
  {
    id: 'a5c1e9f3-7b24-4d86-8e30-2f9b6a4c1d57',
    campaign_id: CAMPAIGN_ID,
    step_id: null,
    lead_id: LEAD_ID,
    recipient_type: 'lead',
    group_jid: null,
    group_name: null,
    status: 'enviado',
    sent_at: '2026-10-02T13:41:08.915+00:00',
    delivered_at: '2026-10-02T13:41:10.402+00:00',
    read_at: '2026-10-02T13:52:31.118+00:00',
    replied_at: null,
    error_kind: null,
    error_msg: null,
    message_variant: null,
    whatsapp_instance_id: INSTANCE_ID,
    interactive_degraded: false,
    created_at: '2026-10-01T18:21:02.360+00:00',
  },
  {
    id: '0d8f4b26-1a73-4c95-b6e8-7e3a9c5f2b14',
    campaign_id: CAMPAIGN_ID,
    step_id: null,
    lead_id: OTHER_LEAD_ID,
    recipient_type: 'lead',
    group_jid: null,
    group_name: null,
    status: 'falhou',
    sent_at: null,
    delivered_at: null,
    read_at: null,
    replied_at: null,
    error_kind: 'invalid_number',
    error_msg: 'O número informado não possui WhatsApp.',
    message_variant: null,
    whatsapp_instance_id: INSTANCE_ID,
    interactive_degraded: false,
    created_at: '2026-10-01T18:21:02.360+00:00',
  },
]

export const campaignsDoc: ApiResourceDoc = {
  id: 'campaigns',
  title: 'Campanhas',
  description:
    'Consulte e controle as campanhas da organização. A API v1 não cria campanhas: a criação (mensagem, variantes A/B, conexões, templates, recorrência) é feita no app. Pela API você lista, lê, dispara as campanhas que estão em rascunho, pausa, retoma e reinicia, com as mesmas regras e a mesma cota do botão equivalente no app. Status possíveis: `rascunho`, `agendada`, `enviando`, `concluida`, `pausada` e `erro`.',
  endpoints: [
    {
      id: 'campaigns-list',
      method: 'GET',
      path: '/campaigns',
      scope: 'campaigns:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Lista as campanhas da organização (filtros: status, channel, campaign_type)',
      description:
        'Lista as campanhas da organização, da mais recente para a mais antiga, com os contadores de envio, abertura e clique. Não traz o texto da mensagem (use o detalhe da campanha para isso). Quando a campanha está pausada, `pause_reason` explica o motivo: `user` (pausa manual), `daily_limit`, `rate_limit`, `error`, `no_engagement`, `org_suspended`, `wa_disconnected`, `quality_degraded`, `template_pending`, `template_unavailable` ou `meta_billing`.',
      successStatus: 200,
      params: [
        {
          name: 'status',
          in: 'query',
          type: 'string',
          required: false,
          description: 'Filtra pelo status: `rascunho`, `agendada`, `enviando`, `concluida`, `pausada` ou `erro`.',
        },
        {
          name: 'channel',
          in: 'query',
          type: 'string',
          required: false,
          description: 'Filtra pelo canal: `email` ou `whatsapp`.',
        },
        {
          name: 'campaign_type',
          in: 'query',
          type: 'string',
          required: false,
          description: 'Filtra pelo tipo: `prospecting`, `marketing` ou `sequence` (sequência multicanal).',
        },
        limitParam,
        cursorParam,
      ],
      responseExample: campaignListExample,
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: '`status`, `channel` ou `campaign_type` com um valor que não existe, `limit` fora de 1 a 200 ou `cursor` inválido.',
        },
      ],
    },
    {
      id: 'campaigns-get',
      method: 'GET',
      path: '/campaigns/:id',
      scope: 'campaigns:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Detalhe de uma campanha, com conteúdo da mensagem e estatísticas de destinatários',
      description:
        'Devolve os mesmos campos da lista e mais o conteúdo da mensagem (`body_text`, `body_html`, `body_variants` com as variantes A/B, cada uma com `body` e `interactive_kind`), `media_type`, `random_interval` e `send_optout_footer`. O arquivo de mídia não é exposto: `has_media` indica se há mídia anexada e `interactive_kind` diz o tipo de mensagem interativa (`reply`, `cta`, `pix`, `list`, `carousel`, `poll`, `location` ou `contact`), ou `null`. O bloco `stats` conta os destinatários por situação; cada linha é uma entrega, então numa sequência o mesmo lead conta uma vez por passo.',
      successStatus: 200,
      params: [idParam],
      responseExample: campaignDetailExample,
      errors: [
        { status: 400, code: 'invalid_request', when: 'O `id` da campanha não é um UUID válido.' },
        notFoundError,
      ],
    },
    {
      id: 'campaigns-recipients',
      method: 'GET',
      path: '/campaigns/:id/recipients',
      scope: 'campaigns:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: `Destinatários de uma campanha, paginados (filtros: status, step_id)${EXPORT_SUMMARY_SUFFIX}`,
      description:
        'Lista os destinatários da campanha, do mais recente para o mais antigo, com a situação de cada envio (`status`, `sent_at`, `delivered_at`, `read_at`, `replied_at`) e o motivo da falha (`error_kind` e `error_msg`, este cortado em 300 caracteres). `recipient_type` é `lead` ou `wa_group` (grupo de WhatsApp, que traz `group_jid` e `group_name` e não tem `lead_id`). `step_id` só vem preenchido em campanhas de sequência.' +
        EXPORT_DESCRIPTION_NOTE.replace(
          'Consultar UM lead pelo ID (`GET /leads/:id`) continua liberado.',
          'Aqui vem o `lead_id` de cada destinatário, e com ele o detalhe de qualquer lead seria consultável, por isso a mesma trava vale. O resumo da campanha (`GET /campaigns/:id`) com os contadores continua liberado.',
        ),
      successStatus: 200,
      params: [
        idParam,
        {
          name: 'status',
          in: 'query',
          type: 'string',
          required: false,
          description:
            'Filtra pela situação do envio: `pendente`, `processando`, `enviado`, `falhou`, `pulado`, `abriu` ou `clicou`.',
        },
        {
          name: 'step_id',
          in: 'query',
          type: 'uuid',
          required: false,
          description: 'Só destinatários deste passo (use em campanhas de sequência).',
        },
        limitParam,
        cursorParam,
      ],
      responseExample: recipientsExample,
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: '`id` ou `step_id` que não são UUID, `status` com valor que não existe, `limit` fora de 1 a 200 ou `cursor` inválido.',
        },
        EXPORT_PERMISSION_ERROR,
        notFoundError,
      ],
    },
    {
      id: 'campaigns-dispatch',
      method: 'POST',
      path: '/campaigns/:id/dispatch',
      scope: 'campaigns:send',
      rateClass: 'send',
      idempotency: 'required',
      summary: 'Dispara uma campanha em rascunho (consome a cota de campanhas do plano, como no app)',
      description:
        'Dispara uma campanha que está em `rascunho`, igual ao botão Enviar do app. Só o dono do token com papel owner ou admin pode usar; a campanha precisa ter destinatários e a conexão de WhatsApp (ou o remetente de e-mail) precisa estar pronta e conectada. Em caso de sucesso a resposta é 202: a API espera cerca de 12 segundos pelo primeiro lote e `dispatch.state` diz o que aconteceu. Com `first_batch_finished` o primeiro lote terminou, e `outcome` explica como: `null` (lote comum, veja `sent`, `failed`, `deduped` e `remaining`), `outside_work_hours` (fora do horário de funcionamento; o envio começa sozinho em `next_batch_at`), `daily_limit` (limite diário ou de aquecimento atingido; a campanha fica pausada e retoma sozinha no dia seguinte), `paused` (o motor pausou a campanha; veja `pause_reason`), `sequence_started` (sequência iniciada; os passos saem nos intervalos configurados) ou `expired` (passou da data de término e foi concluída). Com `in_progress` o lote ainda está rodando e continua mesmo assim: acompanhe com `GET /campaigns/:id` e não dispare de novo. Se o lote for interrompido no meio (por exemplo, o WhatsApp limitou o ritmo ou a conexão caiu), `outcome` pode vir `null`: confira `status` e `pause_reason` na própria resposta. Ao terminar, a campanha dispara o evento de webhook `campaign.completed`. ' +
        'O disparo usa a conexão que a campanha já tem e respeita as regras de cada tipo, como no app. Conexão não oficial (Evolution): valem o aquecimento, o limite diário, o horário de funcionamento e as pausas anti-ban. Conexão oficial (API da Meta): a mensagem é o template aprovado. Se o template ainda está em análise, a campanha pausa com `pause_reason: template_pending` e retoma sozinha quando a Meta aprovar; se foi rejeitado, pausado ou desativado, pausa com `template_unavailable` (corrija o template no app e use `/resume`). Nos dois casos nenhuma vaga de campanha é cobrada. No modo `combined`, quem está dentro da janela de 24 horas recebe a mensagem livre e quem está fora recebe o template; no modo `template` a janela não importa; mensagem livre fora da janela nunca é enviada (o destinatário fica com `error_kind: outside_24h_window`). Qualidade da conexão, plano e cobrança da Meta também podem barrar o envio (`pause_reason: meta_billing`, `error_kind: meta_quality_red`, `meta_org_blocked` ou `meta_plan_ineligible`). O motivo de cada destinatário está em `GET /campaigns/:id/recipients`. A API não cria campanhas nem templates: isso é feito no app.',
      successStatus: 202,
      params: [idParam, requiredIdempotencyKey],
      responseExample: {
        id: CAMPAIGN_ID,
        status: 'enviando',
        pause_reason: null,
        sent_count: 12,
        failed_count: 0,
        total_recipients: 240,
        dispatch: {
          state: 'first_batch_finished',
          outcome: null,
          sent: 12,
          failed: 0,
          deduped: 0,
          remaining: 228,
        },
      },
      errors: [
        invalidIdError,
        {
          status: 400,
          code: 'idempotency_key_required',
          when: 'Faltou o header `Idempotency-Key`, que é obrigatório nesta rota.',
        },
        adminOnlyError,
        {
          status: 403,
          code: 'subscription_inactive',
          when: 'A assinatura da organização está inativa (detectado no momento do envio). Regularize o plano no app.',
        },
        notFoundError,
        {
          status: 409,
          code: 'conflict',
          when: 'A campanha não está em `rascunho` (a mensagem aponta a ação certa: `/resume` se está pausada, `/restart` se concluída ou com erro, `/pause` se agendada) ou a conexão de WhatsApp da campanha não está conectada.',
        },
        {
          status: 402,
          code: 'plan_limit_reached',
          when: 'Campanha de sequência multicanal em um plano que não é Pro nem Business.',
        },
        {
          status: 402,
          code: 'quota_exceeded',
          when: 'A cota mensal de campanhas WhatsApp acabou (plano mais campanhas extras). Em `error.details` vêm `limit` e `used`.',
        },
        {
          status: 422,
          code: 'unprocessable',
          when: 'A campanha não tem destinatários, a conexão de WhatsApp dela foi removida ou nenhuma foi escolhida, falta o remetente de e-mail ou a sequência não tem passos.',
        },
        {
          status: 502,
          code: 'upstream_error',
          when: 'O motor de envio não respondeu ou falhou ao ser acionado. Consulte `GET /campaigns/:id` antes de tentar de novo.',
        },
      ],
      quotaNote:
        '1 vaga da cota mensal de campanhas WhatsApp do plano (usa primeiro o saldo do plano e depois as campanhas extras compradas), por campanha e não por mensagem. A vaga é reservada de forma idempotente: novos lotes, retomadas e repetições da mesma chamada não cobram de novo. Só campanhas de WhatsApp (ou sequências com pelo menos um passo de WhatsApp) consomem; campanhas de e-mail não. Valem também o limite diário e o aquecimento do número. Veja o saldo em `GET /me` (`quotas.whatsapp_campaigns`).',
    },
    {
      id: 'campaigns-pause',
      method: 'POST',
      path: '/campaigns/:id/pause',
      scope: 'campaigns:send',
      rateClass: 'write',
      idempotency: 'optional',
      summary: 'Pausa uma campanha em envio ou agendada',
      description:
        'Pausa uma campanha que está em `enviando` ou `agendada` (o status passa a `pausada` com `pause_reason: user`). As mensagens já enviadas não são afetadas e os destinatários pendentes continuam aguardando até você retomar. Pausar uma campanha agendada cancela o disparo na hora marcada; ao retomar, ela começa a enviar imediatamente. Só o dono do token com papel owner ou admin pode pausar.',
      successStatus: 200,
      params: [idParam, optionalIdempotencyKey],
      responseExample: { id: CAMPAIGN_ID, status: 'pausada', pause_reason: 'user' },
      errors: [
        invalidIdError,
        adminOnlyError,
        notFoundError,
        {
          status: 409,
          code: 'conflict',
          when: 'A campanha não está em `enviando` nem `agendada`. A mensagem informa o status atual.',
        },
      ],
    },
    {
      id: 'campaigns-resume',
      method: 'POST',
      path: '/campaigns/:id/resume',
      scope: 'campaigns:send',
      rateClass: 'write',
      idempotency: 'optional',
      summary: 'Retoma uma campanha pausada de onde parou',
      description:
        'Retoma uma campanha em `pausada`, qualquer que seja o motivo da pausa, e já aciona o envio dos destinatários pendentes (em sequências, a partir do próximo passo pendente). Antes de mudar qualquer coisa a API confere se a conexão de WhatsApp (ou o remetente de e-mail) está pronta; se a retomada for feita mas o envio não puder ser iniciado, a resposta ainda é 202 com `dispatch.state` igual a `failed_to_start` e `dispatch.error` (`code` e `message`). Os outros valores de `dispatch` são os mesmos do disparo (`first_batch_finished` com `outcome`, ou `in_progress`), e `status` reflete o momento da retomada: confira `dispatch.outcome` ou `GET /campaigns/:id` para ver se o motor pausou de novo. Retomar não cobra uma nova vaga de cota de campanha, que é cobrada uma única vez no primeiro envio (exceção: uma campanha que nunca chegou a enviar, como uma agendada pausada antes da hora, ainda não foi contada).',
      successStatus: 202,
      params: [idParam, optionalIdempotencyKey],
      responseExample: {
        id: CAMPAIGN_ID,
        status: 'enviando',
        pause_reason: null,
        dispatch: { state: 'in_progress' },
      },
      errors: [
        invalidIdError,
        adminOnlyError,
        notFoundError,
        {
          status: 409,
          code: 'conflict',
          when: 'A campanha não está pausada (a mensagem informa o status atual) ou a conexão de WhatsApp dela não está conectada.',
        },
        {
          status: 422,
          code: 'unprocessable',
          when: 'A conexão de WhatsApp da campanha foi removida ou nenhuma foi escolhida, falta o remetente de e-mail ou a sequência não tem passos.',
        },
      ],
    },
    {
      id: 'campaigns-restart',
      method: 'POST',
      path: '/campaigns/:id/restart',
      scope: 'campaigns:send',
      rateClass: 'write',
      idempotency: 'optional',
      summary: 'Reinicia do zero uma campanha concluída, pausada ou com erro (volta a rascunho; irreversível)',
      description:
        'Volta a campanha para `rascunho` zerando tudo: **todos** os destinatários, inclusive os que já receberam a mensagem, voltam a `pendente`, e os contadores de enviadas, falhas, aberturas e cliques são zerados. Quem já recebeu receberá de novo no próximo disparo, e a ação não pode ser desfeita. Funciona em campanhas `concluida`, `pausada` ou `erro`; uma campanha `enviando` precisa ser pausada antes. Depois do restart, dispare de novo com `POST /campaigns/:id/dispatch`. Só o dono do token com papel owner ou admin pode reiniciar.',
      successStatus: 200,
      params: [idParam, optionalIdempotencyKey],
      responseExample: { id: CAMPAIGN_ID, status: 'rascunho', reset_recipients: 240 },
      errors: [
        invalidIdError,
        adminOnlyError,
        notFoundError,
        {
          status: 409,
          code: 'conflict',
          when: 'A campanha está `enviando` (pause antes) ou está em `rascunho`/`agendada`, status que não podem ser reiniciados. A mensagem informa o status atual.',
        },
      ],
      quotaNote:
        'Reiniciar em si não debita nada, mas zera a marca de campanha já contada: o próximo `dispatch` consome **uma nova vaga** da cota mensal de campanhas WhatsApp (`402 quota_exceeded` se a cota tiver acabado).',
    },
  ],
}
