import type { ApiParamDoc, ApiResourceDoc } from '../apiReference.types'

// Referência das automações CLÁSSICAS (gatilho+ação, tabela `triggers`). Fonte da
// verdade: supabase/functions/_shared/api/routes/automations.ts +
// _shared/api/validators/automation-schema.ts (as 6 formas de `conditions` por
// `event_type` e as 10 formas de `action_payload` por `action_type`, reproduzidas
// em texto abaixo, vêm de lá -- nenhum valor foi inventado aqui).
//
// Fluxos PLUS (o editor visual de nós, tabela `flow_automations`) é um motor
// TOTALMENTE separado e está FORA do escopo desta API -- não documentado aqui.

const AUTOMATION_ID = '8f1c4a62-3d7e-4b90-a5c1-6e2f8b0d9a34'
const INSTANCE_ID = 'c7a3e9f1-5b60-4d82-91a7-3f6c0e8b2d15'

const EVENT_TYPES_TEXT =
  '`lead_created`, `lead_status_changed`, `scheduled`, `form_submitted`, `tag_added` ou `message_received`'

const CONDITIONS_DESCRIPTION = `A forma de \`conditions\` depende do \`event_type\` (todas aceitam o filtro global opcional \`tag_contains\`, **exceto \`tag_added\`**):

- **\`lead_created\`**: \`skip_bulk_import\` (opcional, string \`"true"\`/\`"false"\` -- nunca um booleano; \`"true"\` ignora leads vindos de importação em massa, é o padrão quando omitido).
- **\`lead_status_changed\`**: \`from_status\` e \`to_status\` (ambos opcionais, cada um \`""\` [qualquer] ou um de \`novo\`, \`em_contato\`, \`qualificado\`, \`descartado\`, \`vendido\`).
- **\`scheduled\`**: \`run_at\` (obrigatório, data/hora ISO -- aceita tanto \`AAAA-MM-DDTHH:mm\` quanto um formato com fuso horário); \`repeat\` (opcional, \`once\`, \`daily\` ou \`weekly\`; omitido equivale a \`once\`). Depois do 1º disparo, o próprio sistema pode gravar \`last_fired\` e \`scheduled_failed_lead_ids\` neste objeto -- a API aceita essas 2 chaves de volta se você as reenviar (por exemplo, ao reler a automação e editar só o nome), mas nunca é preciso defini-las na criação.
- **\`form_submitted\`**: \`form_id\` (opcional, \`""\`/omitido = qualquer formulário).
- **\`tag_added\`**: \`tag\` (opcional, \`""\`/omitido = qualquer tag). Este é o único evento que NÃO aceita \`tag_contains\`.
- **\`message_received\`**: não tem campo específico -- só o filtro global \`tag_contains\`.

Qualquer campo fora dessa lista para o \`event_type\` escolhido é rejeitado com 400.`

const ACTIONS_DESCRIPTION = `\`actions\` é uma lista com 1 a 20 ações, cada uma \`{ "action_type": ..., "action_payload": ... }\`. A forma de \`action_payload\` depende do \`action_type\`:

- **\`send_whatsapp\`**: \`instance_id\` (obrigatório); \`message\` (obrigatório, a menos que \`message_mode\` seja \`"template"\`); \`message_mode\` (opcional, \`template\`/\`free\`/\`combined\`); \`whatsapp_template_id\` (obrigatório quando \`message_mode\` é \`"template"\`); \`template_bindings\` (opcional, só junto de um template); \`target\` (opcional, \`lead\` ou \`group\`); \`group_jid\` (obrigatório quando \`target\` é \`"group"\`); \`media_url\` (opcional, URL http(s) **pública**: quem baixa o arquivo é a Evolution (ou a Meta, nas conexões oficiais), então endereço interno ou reservado e domínio que resolve para eles são recusados com 400, campo \`actions[i].action_payload.media_url\`; vazio é aceito. Porta diferente de 80 ou 443 e credenciais na URL também são recusadas. A checagem do cadastro depende do DNS: um domínio que ainda não resolve passa. A checagem é refeita a cada envio, e o motor descarta em silêncio a mídia que não passar nela e manda só o texto), \`media_type\`, \`mention_all\` (opcional, string \`"true"\`/\`"false"\`).
- **\`send_email\`**: \`email_config_id\`, \`subject\` e \`message\` (todos obrigatórios).
- **\`add_tag\`** / **\`remove_tag\`**: \`tag\` (obrigatório, texto não vazio).
- **\`add_note\`**: \`note\` (obrigatório, texto não vazio).
- **\`send_webhook\`**: \`url\` (obrigatório, http ou https, **destino público**). A ação envia nome, e-mail, telefone, tags e score do lead para essa URL, então, ao criar ou alterar as ações, exige o escopo \`leads:read\` no token e a permissão de exportar leads do dono. Endereço interno ou reservado (localhost, 10.x, 192.168.x, 169.254.x, nome sem ponto) e domínio que resolve para eles são recusados com 400 (campo \`actions[i].action_payload.url\`). Domínio ainda sem DNS é aceito; o disparo confere o destino de novo a cada execução. No máximo 10 destinos (hosts) distintos por automação.
- **\`assign_to_group\`**: \`group_id\` (obrigatório).
- **\`update_score\`**: \`operation\` (obrigatório, \`set\`/\`increment\`/\`decrement\`) e \`value\` (obrigatório, texto representando um inteiro de 0 a 100).
- **\`change_status\`**: \`status\` (obrigatório, um de \`novo\`, \`em_contato\`, \`qualificado\`, \`descartado\`, \`vendido\` -- sem valor padrão).
- **\`ai_qualify_lead\`**: sem campos (\`{}\`). Só permitida quando \`event_type\` é \`message_received\`; para qualquer outro evento a API rejeita com 400. Exige plano Starter, Pro ou Business para ficar ATIVA (veja abaixo) -- o plano Básico pode salvá-la desativada, mas não ativá-la.

Qualquer combinação de \`action_type\`/\`event_type\` fora da regra acima, ou um \`action_payload\` com campo desconhecido/faltando, é rejeitada com 400 -- e derruba a lista INTEIRA (nenhuma ação é salva parcialmente).`

const AI_QUALIFY_GATE_NOTE =
  'Automações com `ai_qualify_lead` em `actions` só podem ficar `enabled: true` nos planos Starter, Pro ou Business -- o plano Básico pode criar/editar a automação, mas só com `enabled: false`. Tentar ativar (ou criar já ativa) uma automação assim no plano Básico devolve 402.'

const automationExample = {
  id: AUTOMATION_ID,
  name: 'Boas-vindas por WhatsApp',
  event_type: 'lead_created',
  conditions: { tag_contains: '' },
  action_type: 'send_whatsapp',
  action_payload: { instance_id: INSTANCE_ID, message: 'Olá {{nome}}, tudo bem? 😊' },
  actions: [{ action_type: 'send_whatsapp', action_payload: { instance_id: INSTANCE_ID, message: 'Olá {{nome}}, tudo bem? 😊' } }],
  enabled: true,
  is_system: false,
  is_seed_default: false,
  paused_by_admin: false,
  last_run_at: '2026-10-20T13:42:07.112+00:00',
  run_count: 38,
  created_by: '2f6a8d10-5c47-4e93-b1a8-6d3e9f20c7a5',
  created_at: '2026-09-18T14:05:22.31+00:00',
  updated_at: '2026-10-20T13:42:07.112+00:00',
}

const automationIdParam: ApiParamDoc = {
  name: 'id',
  in: 'path',
  type: 'uuid',
  required: true,
  description: 'ID da automação (campo `id` devolvido por `GET /automations`).',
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
  description: 'Valor de `meta.next_cursor` da página anterior, para buscar a próxima. Omita na primeira página.',
}

const idempotencyParam: ApiParamDoc = {
  name: 'Idempotency-Key',
  in: 'header',
  type: 'string',
  required: false,
  description:
    'Opcional: um valor único por operação (ex.: um UUID). Repetir a mesma requisição com a mesma chave devolve a resposta original sem executar nada de novo.',
}

const nameParam: ApiParamDoc = {
  name: 'name',
  in: 'body',
  type: 'string',
  required: true,
  description: 'Nome da automação (até 200 caracteres), só para sua própria organização -- a UI mostra para o usuário, a entrega não depende dele.',
}

const eventTypeParam: ApiParamDoc = {
  name: 'event_type',
  in: 'body',
  type: 'string',
  required: true,
  description: `Evento que dispara a automação: ${EVENT_TYPES_TEXT}.`,
}

const conditionsParam: ApiParamDoc = {
  name: 'conditions',
  in: 'body',
  type: 'object',
  required: false,
  description: `Filtro aplicado ao evento antes de rodar as ações. Omitido equivale a \`{}\` (sem filtro, exceto o padrão de \`skip_bulk_import\` em \`lead_created\`). ${CONDITIONS_DESCRIPTION}`,
}

const actionsParam: ApiParamDoc = {
  name: 'actions',
  in: 'body',
  type: 'array',
  required: true,
  description: ACTIONS_DESCRIPTION,
}

const enabledParam: ApiParamDoc = {
  name: 'enabled',
  in: 'body',
  type: 'boolean',
  required: false,
  description: `Se a automação já nasce ativa. Padrão \`true\`. ${AI_QUALIFY_GATE_NOTE}`,
}

const updateNameParam: ApiParamDoc = {
  ...nameParam,
  required: false,
  description: 'Novo nome da automação (até 200 caracteres). Omitido = mantém o nome atual.',
}

const updateEventTypeParam: ApiParamDoc = {
  ...eventTypeParam,
  required: false,
  description: `${eventTypeParam.description} Se enviado, \`conditions\` e \`actions\` também precisam vir na mesma requisição (a API nunca deixa uma automação com evento novo e condição/ação de um evento antigo).`,
}

const updateConditionsParam: ApiParamDoc = {
  ...conditionsParam,
  description: `Novo filtro -- SUBSTITUI o atual por inteiro quando enviado (sem mesclagem); o valor enviado é validado contra o \`event_type\` ATUAL da automação, ou contra o novo se \`event_type\` também estiver mudando nesta mesma requisição. Omitido = mantém o filtro atual, sem revalidar. ${CONDITIONS_DESCRIPTION}`,
}

const updateActionsParam: ApiParamDoc = {
  ...actionsParam,
  required: false,
  description: `Nova lista de ações -- SUBSTITUI a atual por inteiro quando enviada. Omitida = mantém as ações atuais. ${ACTIONS_DESCRIPTION}`,
}

const updateEnabledParam: ApiParamDoc = {
  name: 'enabled',
  in: 'body',
  type: 'boolean',
  required: false,
  description: `Ativa (\`true\`) ou desativa (\`false\`) a automação. Omitido = mantém o estado atual. É assim que o botão de pausar/retomar do app funciona. ${AI_QUALIFY_GATE_NOTE}`,
}

const automationNotFoundError = {
  status: 404,
  code: 'not_found',
  when: 'Não existe uma automação com esse `id` na sua organização.',
}

const automationSystemForbiddenError = {
  status: 403,
  code: 'forbidden',
  when: 'A automação é um gatilho do sistema (`is_system: true`, ex.: o qualificador de IA padrão) -- só leitura pela API, igual ao app.',
}

const automationValidationError = {
  status: 400,
  code: 'invalid_request',
  when:
    '`name` vazio ou maior que 200 caracteres; `event_type` fora da lista; `conditions` com formato errado para o `event_type`; `actions` vazia, com um `action_type` desconhecido, uma ação não permitida para o `event_type` (ex.: `ai_qualify_lead` fora de `message_received`), um `action_payload` incompleto, ou campo de nível superior desconhecido (`org_id`, `created_by`, `is_system` etc. nunca podem ser definidos por aqui).',
}

const automationPlanGateError = {
  status: 402,
  code: 'plan_limit_reached',
  when:
    'A automação ficaria ATIVA com `ai_qualify_lead` em `actions` e a organização está no plano Básico (Starter, Pro e Business podem; desativada, qualquer plano pode).',
}

const automationLimitError = {
  status: 402,
  code: 'plan_limit_reached',
  when:
    'A organização atingiu o limite de automações do plano, OU o limite de automações usando uma conexão oficial do WhatsApp (Meta) do plano (`error.details.limit` diz qual dos dois: `triggers` ou `official_automations`).',
}

export const automationsDoc: ApiResourceDoc = {
  id: 'automations',
  title: 'Automações (gatilho clássico)',
  description:
    'CRUD do motor clássico de automação por gatilho+ação (tela Automações do app, tabela `triggers`): "quando ESTE evento acontecer e ESTAS condições baterem, execute ESTAS ações". Fluxos PLUS (o editor visual de nós) é um recurso separado e não é exposto por esta API. ' +
    'Automações marcadas pelo sistema (`is_system: true`, como o qualificador automático por IA que toda organização recebe) aparecem normalmente nas listagens, mas só podem ser lidas -- editar ou excluir devolve 403, igual ao app (lá, a única ação disponível para elas é pausar/retomar, que não é exposta nesta API). ' +
    'O usuário dono do token precisa ser proprietário ou administrador da organização com a permissão Automações -- um integrante comum não gerencia automações nem pelo app, então também não gerencia pela API.',
  endpoints: [
    {
      id: 'automations-list',
      method: 'GET',
      path: '/automations',
      scope: 'automations:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Lista as automações clássicas (gatilho+ação) da organização, paginado por cursor',
      description:
        'Lista as automações da organização, da mais recente para a mais antiga. A resposta é paginada: continue com `meta.next_cursor` enquanto `meta.has_more` for `true`. `action_type`/`action_payload` sempre espelham a 1ª entrada de `actions` (mantidos por compatibilidade com versões antigas do app).',
      successStatus: 200,
      params: [limitParam, cursorParam],
      responseExample: [automationExample],
      errors: [{ status: 400, code: 'invalid_request', when: '`limit` fora do intervalo de 1 a 200 ou `cursor` inválido.' }],
    },
    {
      id: 'automations-get',
      method: 'GET',
      path: '/automations/:id',
      scope: 'automations:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Detalhe de uma automação clássica (condições, ações e o espelho legado action_type/action_payload)',
      description: 'Devolve a automação com todos os campos. Veja a descrição de `POST /automations` para o significado de cada um.',
      successStatus: 200,
      params: [automationIdParam],
      responseExample: automationExample,
      errors: [
        { status: 400, code: 'invalid_request', when: 'O `id` não é um UUID válido.' },
        automationNotFoundError,
      ],
    },
    {
      id: 'automations-create',
      method: 'POST',
      path: '/automations',
      scope: 'automations:write',
      rateClass: 'write',
      idempotency: 'optional',
      summary: 'Cria uma automação clássica (gatilho+ação) -- bloqueia ai_qualify_lead habilitado no plano Básico',
      description:
        'Cria uma automação nova, já com `created_by` sendo o dono do token. Só `name`, `event_type` e `actions` são obrigatórios -- sem `conditions`, roda sem filtro; sem `enabled`, nasce ativa.',
      successStatus: 201,
      params: [idempotencyParam, nameParam, eventTypeParam, conditionsParam, actionsParam, enabledParam],
      requestExample: {
        name: 'Boas-vindas por WhatsApp',
        event_type: 'lead_created',
        conditions: {},
        actions: [{ action_type: 'send_whatsapp', action_payload: { instance_id: INSTANCE_ID, message: 'Olá {{nome}}, tudo bem? 😊' } }],
      },
      responseExample: automationExample,
      errors: [automationValidationError, automationPlanGateError, automationLimitError],
    },
    {
      id: 'automations-update',
      method: 'PATCH',
      path: '/automations/:id',
      scope: 'automations:write',
      rateClass: 'write',
      idempotency: 'none',
      summary: 'Edita uma automação clássica (nome, condições, ações, event_type ou enabled) -- is_system é somente leitura',
      description:
        'Altera só o que for enviado (envie ao menos um campo). Usada tanto para uma edição completa quanto só para ativar/desativar -- é exatamente assim que o botão de pausar/retomar do app funciona (envia só `{"enabled": false}`). ' +
        'Mover uma automação PARA FORA de `ai_qualify_lead` nunca é bloqueado, mesmo no plano Básico -- só mover PARA ela (ativada) é que exige Starter, Pro ou Business.',
      successStatus: 200,
      params: [automationIdParam, updateNameParam, updateEventTypeParam, updateConditionsParam, updateActionsParam, updateEnabledParam],
      requestExample: { enabled: false },
      responseExample: { ...automationExample, enabled: false },
      errors: [
        { status: 400, code: 'invalid_request', when: '`id` inválido, corpo vazio, ou os mesmos problemas de validação de `POST /automations`.' },
        automationSystemForbiddenError,
        automationNotFoundError,
        automationPlanGateError,
        { ...automationLimitError, when: 'A edição faria a automação passar a usar uma conexão oficial do WhatsApp (Meta) além do limite do plano (`error.details.limit` = `official_automations`).' },
      ],
    },
    {
      id: 'automations-delete',
      method: 'DELETE',
      path: '/automations/:id',
      scope: 'automations:write',
      rateClass: 'write',
      idempotency: 'none',
      summary: 'Exclui uma automação clássica -- is_system não pode ser excluída pela API',
      description: 'Exclui a automação definitivamente. Não é possível excluir uma automação do sistema (`is_system: true`).',
      successStatus: 200,
      params: [automationIdParam],
      responseExample: { id: AUTOMATION_ID, deleted: true },
      errors: [
        { status: 400, code: 'invalid_request', when: 'O `id` não é um UUID válido.' },
        automationSystemForbiddenError,
        automationNotFoundError,
      ],
    },
  ],
}
