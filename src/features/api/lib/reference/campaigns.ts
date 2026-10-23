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

// ─── POST /campaigns (criação) ───────────────────────────────────────────────
// Fonte da verdade: supabase/functions/_shared/api/routes/campaigns-create.ts
// (schema + handler, nascido na rodada de revisão de segurança da Task 6) e
// campaigns-actions.ts (performDispatch, reusado quando dispatch:true).

function bodyParam(name: string, type: string, description: string, required = false): ApiParamDoc {
  return { name, in: 'body', type, required, description }
}

const createSenderNotFoundError: ApiErrorDoc = {
  status: 404,
  code: 'not_found',
  when: '`whatsapp_instance_id`, `email_config_id`, `whatsapp_template_id` ou `group_id` informados não existem ou pertencem a outra organização (a resposta não diz qual dos dois motivos é, igual a `GET /campaigns/:id` com uma campanha de outra organização).',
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
    'Consulte, crie e controle as campanhas da organização. Pela API você cria uma campanha SIMPLES de WhatsApp ou e-mail (como rascunho ou já agendada, com `lead_ids` ou um `group_id` como público), lista, lê, dispara as que estão em rascunho, pausa, retoma e reinicia, com as mesmas regras e a mesma cota do botão equivalente no app. Ficam de fora da criação pela API (o corpo com qualquer um destes campos é recusado com 400, pelo validador que é whitelist): sequência multicanal (`campaign_type` só aceita `prospecting`/`marketing` nesta rota), `smart_list_id` como público (só `lead_ids` ou `group_id`), mídia (`media_url`/`media_type`), mensagem interativa (`interactive`, nem o modo `combined` de `message_mode`) e campanhas recorrentes (`campaign_schedules`) — o wizard do app continua sendo o único jeito de criar essas variantes mais complexas. Status possíveis: `rascunho`, `agendada`, `enviando`, `concluida`, `pausada` e `erro`.',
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
      id: 'campaigns-create',
      method: 'POST',
      path: '/campaigns',
      scope: 'campaigns:write',
      rateClass: 'write',
      idempotency: 'optional',
      summary: 'Cria uma campanha de WhatsApp ou e-mail como rascunho ou agendada',
      description:
        'Cria uma campanha SIMPLES (sem sequência) de WhatsApp ou e-mail, com `lead_ids` ou um `group_id` como público (informe exatamente um dos dois). Sem `dispatch` nem `scheduled_at`, a campanha nasce em `rascunho` (dispare depois com `POST /campaigns/:id/dispatch`); com `scheduled_at`, nasce `agendada` e dispara sozinha no horário marcado (cancele com `POST /campaigns/:id/pause`); com `dispatch:true`, dispara nesta MESMA chamada. ' +
        'Remetente: para `channel:"whatsapp"`, informe `whatsapp_instance_id` ou deixe a API auto-selecionar quando a organização tiver exatamente uma conexão `connected` (um id explícito de outra organização dá 404; um id de uma conexão desconectada só falha mais tarde, ao tentar enviar de verdade — a menos que `dispatch:true`, caso em que falha na hora, antes de criar qualquer coisa). Para `channel:"email"`, o mesmo vale para `email_config_id`, exceto que não há rota para listar configurações de e-mail (descubra o `id` no app, em Conexões → E-mail). ' +
        'Conteúdo: e-mail exige `subject` e `body_text`. WhatsApp usa o modo EFETIVO (`message_mode`, ou `"template"` quando só `whatsapp_template_id` foi informado): `"template"` exige `whatsapp_template_id` (de um template desta organização — a criação não confere o `status` dele; um template ainda não aprovado só falha ao tentar enviar, igual no app) e `"free"` exige `body_text`, mesmo que um `whatsapp_template_id` tenha sido informado. ' +
        'Janela de envio (`work_hours_start`/`work_hours_end`): omitir os dois aplica o padrão `08:00`-`18:00` (janela ligada, igual ao wizard do app numa campanha nova); `null` explícito nos dois desliga a janela (envia a qualquer hora); com os dois preenchidos, `work_hours_end` precisa ser depois de `work_hours_start`. ' +
        'Disparo imediato e agendamento exigem o MESMO poder: `dispatch:true` e `scheduled_at` preenchido (não podem ser combinados na mesma chamada) exigem o escopo `campaigns:send` no token. Só `dispatch:true` exige também que o dono do token seja owner ou admin da organização, e o header `Idempotency-Key` — sem ele, 400 `idempotency_key_required` (evita criar E disparar a campanha em dobro se a chamada for repetida). **Atenção ao integrar via MCP**: a tool `dizpara_campaigns_create` tem idempotência "optional", e o argumento `_idempotency_key` que o gateway MCP aceita para marcar a PRÓPRIA chamada como idempotente não é o mesmo header — esta rota lê o header HTTP `Idempotency-Key`, que o gateway MCP nunca preenche para uma tool "optional" (só preenche sozinho para tools "required"). Na prática, hoje `dispatch:true` pela tool MCP SEMPRE falha com 400, com ou sem `_idempotency_key`. Para disparar imediatamente via MCP, crie a campanha sem `dispatch` (ou com `dispatch:false`) e, em seguida, chame a tool `dizpara_campaigns_dispatch` (idempotência "required": o gateway MCP deriva a chave sozinho e funciona normalmente). ' +
        'A resposta de sucesso é 201, exceto quando `dispatch:true` consegue de fato iniciar o envio: nesse caso é 202, com o MESMO campo `dispatch` de `POST /campaigns/:id/dispatch` (`state`, `outcome`, `sent`, `failed`...). Se `dispatch:true` falhar DEPOIS de a campanha já ter sido criada (a trava anti-corrida de 30 segundos, ou o motor de envio — cota esgotada, assinatura inativa, conexão caída), a resposta continua 201 (o `id` nunca fica escondido) com `dispatch: {state: "failed_to_start", error: {code, message}}` — os códigos possíveis em `error.code` são os mesmos de `POST /campaigns/:id/dispatch` (`quota_exceeded`, `subscription_inactive`, `conflict`, `upstream_error`...), só que aqui dentro de uma resposta de SUCESSO, nunca como o status HTTP desta chamada. `skipped_at_risk` (presente em toda resposta) é a mesma prévia informativa de risco (opt-out, pausa de contato, WhatsApp inválido) que o wizard do app mostra antes de confirmar — nunca bloqueia a criação.',
      successStatus: 201,
      params: [
        optionalIdempotencyKey,
        bodyParam('name', 'string', 'Nome da campanha (1 a 200 caracteres). Não aparece para os destinatários.', true),
        bodyParam('channel', 'string', 'Canal de envio: `whatsapp` ou `email`.', true),
        bodyParam(
          'lead_ids',
          'uuid[]',
          'IDs dos leads destinatários (1 a 20.000 no corpo; IDs duplicados, inclusive variando maiúsculas/minúsculas, são unificados). Informe `lead_ids` OU `group_id`, nunca os dois nem nenhum. Um lead inexistente, de outra organização, apagado por LGPD, com status `descartado`, uma oportunidade do Radar ainda não aceita, ou sem o contato do canal escolhido (telefone para WhatsApp, e-mail para e-mail) é descartado da lista sem erro individual; se sobrar zero destinatários, a resposta é 422.',
        ),
        bodyParam(
          'group_id',
          'uuid',
          'ID de um grupo de leads (`GET /groups`) a usar como público: os membros do grupo viram destinatários, com o MESMO filtro de `lead_ids` (descarta `descartado`, sem contato do canal etc. — nem todo membro do grupo necessariamente entra). Alternativa a `lead_ids` — informe só um dos dois.',
        ),
        bodyParam('campaign_type', 'string', '`prospecting` ou `marketing` (padrão `prospecting`, igual ao wizard do app). `sequence` (sequência multicanal) não é aceito nesta rota.'),
        bodyParam(
          'whatsapp_instance_id',
          'uuid',
          'ID da conexão de WhatsApp (`GET /whatsapp/instances`), só para `channel:"whatsapp"`. Se a organização tiver exatamente uma conexão com `status:"connected"`, pode ser omitido (é auto-selecionada); com 0 ou 2+ conexões, é obrigatório.',
        ),
        bodyParam(
          'email_config_id',
          'uuid',
          'ID da configuração de e-mail, só para `channel:"email"`. Não há rota para listar configurações de e-mail — descubra o `id` no app, em Conexões → E-mail. Se a organização tiver exatamente uma, pode ser omitido (é auto-selecionada); com 0 ou 2+, é obrigatório.',
        ),
        bodyParam(
          'whatsapp_template_id',
          'uuid',
          'ID de um template de WhatsApp (`GET /templates`), só para `channel:"whatsapp"`. Sem `message_mode` informado, define o modo efetivo como `"template"`.',
        ),
        bodyParam(
          'message_mode',
          'string',
          '`template` ou `free`, só para `channel:"whatsapp"` (sem `combined`, que depende de mensagem interativa e não é aceito nesta rota). Sem informar, o modo efetivo é `template` quando `whatsapp_template_id` foi enviado, senão `free`.',
        ),
        bodyParam(
          'template_bindings',
          'object',
          'Valores das variáveis do template (posicionais `{{1}}`, `{{2}}`... ou nomeadas, conforme `parameter_format` do template — veja `GET /templates/:id`). Só relevante quando o modo efetivo é `template`.',
        ),
        bodyParam('subject', 'string', 'Assunto do e-mail (até 200 caracteres). Obrigatório para `channel:"email"`.'),
        bodyParam(
          'body_text',
          'string',
          'Texto da mensagem (até 4.096 caracteres; aceita variáveis do lead, como `{nome}`). Obrigatório para `channel:"email"` e, para WhatsApp, quando o modo efetivo é `free`.',
        ),
        bodyParam('send_speed', 'string', 'Ritmo de envio: `muito_lento`, `lento`, `medio` (padrão) ou `rapido`. Só vale para WhatsApp.'),
        bodyParam(
          'daily_limit',
          'integer | null',
          'Teto de mensagens por dia (1 a 9999). Padrão 100 quando omitido; `null` explícito remove o teto (omitir e enviar `null` não são a mesma coisa).',
        ),
        bodyParam('random_interval', 'boolean', 'Varia aleatoriamente o intervalo entre envios (recomendado contra bloqueio). Padrão `true`.'),
        bodyParam(
          'send_optout_footer',
          'boolean',
          'Acrescenta o rodapé de descadastro ("Responda PARAR para não receber mais") ao fim da mensagem de WhatsApp. Padrão `true`.',
        ),
        bodyParam(
          'work_hours_start',
          'string | null',
          'Início da janela de envio, formato `HH:MM` (ex.: `08:00`). Informe `work_hours_start` e `work_hours_end` juntos, ou nenhum dos dois (aplica o padrão `08:00`-`18:00`); `null` nos dois desliga a janela.',
        ),
        bodyParam(
          'work_hours_end',
          'string | null',
          'Fim da janela de envio, formato `HH:MM` (ex.: `18:00`), sempre depois de `work_hours_start`. Veja as regras completas em `work_hours_start`.',
        ),
        bodyParam('end_at', 'datetime | null', 'Data e hora em que a campanha é encerrada automaticamente, mesmo com destinatários pendentes (ISO 8601). Sem teto por padrão.'),
        bodyParam(
          'scheduled_at',
          'datetime | null',
          'Agenda o disparo para esta data e hora (ISO 8601), em vez de criar como rascunho. Precisa ser uma data no FUTURO (uma data passada ou "agora" seria, na prática, um disparo imediato que contornaria a checagem de papel owner/admin e a exigência de Idempotency-Key de `dispatch:true` — o cron que dispara campanhas agendadas pega qualquer `agendada` com `scheduled_at` já vencido na próxima varredura, a cada ~5 minutos). Exige o escopo `campaigns:send` (como `dispatch:true`), mas não exige papel owner/admin. Não pode ser combinado com `dispatch:true`.',
        ),
        bodyParam(
          'dispatch',
          'boolean',
          'Se `true`, dispara a campanha nesta mesma chamada (reaproveita exatamente as checagens e a ação de `POST /campaigns/:id/dispatch`). Exige o escopo `campaigns:send`, papel owner ou admin do dono do token, e o header `Idempotency-Key` (veja a ressalva sobre a tool MCP na descrição e no erro `idempotency_key_required` desta rota). Consome também o orçamento de limite de requisições da classe `send` (não só `write`, a classe desta rota) — para e-mail, que não tem cota de campanhas, esse é o único freio de ritmo de envio que existe. Padrão `false` (cria como rascunho, ou agendada se `scheduled_at` for enviado).',
        ),
      ],
      requestExample: {
        name: 'Lembrete de consulta - Outubro',
        channel: 'whatsapp',
        lead_ids: [LEAD_ID],
        body_text: 'Olá {nome}! Passando para lembrar da sua consulta amanhã às 14h. Para confirmar, responda SIM.',
        send_speed: 'medio',
      },
      responseExample: {
        id: CAMPAIGN_ID,
        status: 'rascunho',
        total_recipients: 1,
        skipped_at_risk: { count: 0, lead_ids: [] },
      },
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: 'Corpo inválido: `name` ou `channel` ausente, `lead_ids` e `group_id` ausentes ou os dois juntos (é preciso informar exatamente um), algum campo fora do tipo/formato esperado (ex.: `lead_ids` com mais de 20.000 itens ou algum valor que não é UUID; `channel`, `campaign_type`, `message_mode` ou `send_speed` com um valor fora do conjunto aceito; `work_hours_start`/`work_hours_end` fora do formato `HH:MM`), ou campo desconhecido — `media_url`, `media_type`, `interactive`, `campaign_schedules` e `smart_list_id` não são aceitos nesta rota. `error.details` lista cada campo com o problema.',
        },
        {
          status: 400,
          code: 'invalid_request',
          when: '`channel:"email"` sem `subject` ou sem `body_text`; para WhatsApp, pelo modo EFETIVO (veja `message_mode` na descrição): `"template"` sem `whatsapp_template_id`, ou `"free"` sem `body_text` (mesmo que `whatsapp_template_id` tenha sido informado).',
        },
        {
          status: 400,
          code: 'invalid_request',
          when: '`work_hours_start` e `work_hours_end` não foram informados os dois juntos (só um dos dois veio preenchido/nulo), ou `work_hours_end` não é depois de `work_hours_start`.',
        },
        {
          status: 400,
          code: 'invalid_request',
          when: '`scheduled_at` não é uma data no futuro (data passada ou igual a "agora").',
        },
        {
          status: 400,
          code: 'invalid_request',
          when: '`dispatch:true` e `scheduled_at` preenchido ao mesmo tempo: escolha disparar agora ou agendar, não os dois.',
        },
        {
          status: 400,
          code: 'invalid_request',
          when: '`whatsapp_instance_id` (para `channel:"whatsapp"`) ou `email_config_id` (para `channel:"email"`) foi omitido e a organização não tem exatamente uma conexão/configuração disponível (0 ou 2+): sem um remetente único para auto-selecionar, informe o `id` explicitamente.',
        },
        {
          status: 400,
          code: 'idempotency_key_required',
          when: '`dispatch:true` foi enviado sem o header `Idempotency-Key`, que esta rota exige só nesse caso. Pela tool MCP `dizpara_campaigns_create`, isto SEMPRE acontece com `dispatch:true` — mesmo enviando `_idempotency_key` nos argumentos da tool, pois o gateway MCP não preenche o header HTTP que esta checagem lê para uma tool de idempotência "optional". Crie sem `dispatch` e use a tool `dizpara_campaigns_dispatch` (idempotência "required") para disparar via MCP.',
        },
        {
          status: 403,
          code: 'insufficient_scope',
          when: '`dispatch:true` ou `scheduled_at` preenchido sem o escopo `campaigns:send` no token (agendar exige o MESMO escopo que disparar na hora, mesmo sem exigir papel owner/admin).',
        },
        {
          ...adminOnlyError,
          when: '`dispatch:true` e o dono do token não tem o papel owner nem admin na organização (esta checagem não se aplica a agendar sem `dispatch`).',
        },
        createSenderNotFoundError,
        {
          status: 409,
          code: 'conflict',
          when: '`dispatch:true` com `whatsapp_instance_id` explícito apontando para uma conexão que não está conectada (com o `id` omitido, só uma conexão já `connected` é auto-selecionada, então isto só acontece com `id` explícito). Nada é criado.',
        },
        {
          status: 422,
          code: 'unprocessable',
          when: 'Nenhum destinatário elegível foi encontrado entre os `lead_ids` informados (ou nos membros do `group_id`) — nada é criado. Rarissimamente, com `dispatch:true`, também pode acontecer se a instância de WhatsApp selecionada for removida bem no instante entre a validação e o disparo.',
        },
      ],
      quotaNote:
        'Só quando `dispatch:true` consegue de fato iniciar o envio (resposta 202): consome 1 vaga da cota mensal de campanhas de WhatsApp do plano, a MESMA vaga única de `POST /campaigns/:id/dispatch` (campanhas de e-mail, ou que ficam como rascunho ou agendada, não consomem nada na criação). Por isso `dispatch:true` também exige o header `Idempotency-Key` (400 `idempotency_key_required` sem ele) — e, pela tool MCP, isto hoje SEMPRE falha: o gateway MCP nunca preenche esse header para esta tool (idempotência "optional"), mesmo passando `_idempotency_key`. Para disparar via MCP, crie sem `dispatch` e chame em seguida a tool `dizpara_campaigns_dispatch`.',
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
        'O disparo usa a conexão que a campanha já tem e respeita as regras de cada tipo, como no app. Conexão não oficial (Evolution): valem o aquecimento, o limite diário, o horário de funcionamento e as pausas anti-ban. Conexão oficial (API da Meta): a mensagem é o template aprovado. Se o template ainda está em análise, a campanha pausa com `pause_reason: template_pending` e retoma sozinha quando a Meta aprovar; se foi rejeitado, pausado ou desativado, pausa com `template_unavailable` (corrija o template no app e use `/resume`). Nos dois casos nenhuma vaga de campanha é cobrada. No modo `combined`, quem está dentro da janela de 24 horas recebe a mensagem livre e quem está fora recebe o template; no modo `template` a janela não importa; mensagem livre fora da janela nunca é enviada (o destinatário fica com `error_kind: outside_24h_window`). Qualidade da conexão, plano e cobrança da Meta também podem barrar o envio (`pause_reason: meta_billing`, `error_kind: meta_quality_red`, `meta_org_blocked` ou `meta_plan_ineligible`). O motivo de cada destinatário está em `GET /campaigns/:id/recipients`. Criar a campanha em si é `POST /campaigns`; templates continuam só pelo app. Em campanhas de WhatsApp a resposta também traz `quota` com o limite, o uso e o quanto resta do ciclo (campanhas de e-mail não têm esse campo, pois não têm teto).',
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
        quota: { limit: 50, used: 13, remaining: 37 },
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
          status: 503,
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
