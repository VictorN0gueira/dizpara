import type { ApiParamDoc, ApiResourceDoc } from '../apiReference.types'
import { EXPORT_DESCRIPTION_NOTE, EXPORT_PERMISSION_ERROR, EXPORT_SUMMARY_SUFFIX } from './exportPermission'

// Referência dos formulários de captura. Fonte da verdade: o código em
// supabase/functions/_shared/api/routes/forms.ts (regras de campo e rotas) e em
// supabase/functions/submit-capture-form/index.ts (o que acontece com cada resposta).

const FORM_ID = '7b1e4c52-9d3a-4f68-8a21-5e0c9d7f3b14'
const OWNER_ID = '2f6a8d10-5c47-4e93-b1a8-6d3e9f20c7a5'
const LEAD_ID = 'c4a1f0b8-2e69-4d37-9b85-1a7e6c3d8f02'
const LEAD_ID_2 = '9e3d7b21-6a54-4c08-8f19-d2b5a4e7c610'

const idParam: ApiParamDoc = {
  name: 'id',
  in: 'path',
  type: 'uuid',
  required: true,
  description: 'ID do formulário (campo `id` devolvido por `GET /forms`).',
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
    'Opcional, mas recomendado: um valor único por operação (ex.: um UUID). Repetir a mesma requisição com a mesma chave devolve a resposta original sem executar nada de novo.',
}

const fieldsParamText =
  'Lista de campos do formulário, de 1 a 30 itens (no `PATCH`, a lista enviada substitui a anterior inteira). Cada item tem: ' +
  '`key` (obrigatório; 1 a 50 caracteres, só letras, números, `_` e `-`; não pode repetir), ' +
  '`label` (obrigatório; texto exibido, até 300 caracteres), ' +
  '`type` (obrigatório; `text`, `email`, `phone`, `textarea`, `select`, `number`, `rating`, `multiple_choice`, `yes_no` ou `date`), ' +
  '`required` (true/false; padrão false), ' +
  '`options` (lista de 1 a 50 textos de até 200 caracteres, sem repetição; obrigatória em `select` e `multiple_choice`, proibida nos outros tipos; em `multiple_choice` nenhuma opção pode conter `|`), ' +
  '`placeholder` (até 300 caracteres), `description` (texto de ajuda, até 1.000), ' +
  '`scale` (só em `rating`: 5 = estrelas de 1 a 5, 10 = nota de 0 a 10), ' +
  '`multi_select` (true/false; só em `multiple_choice`) e ' +
  '`max_length` (só em `text` e `textarea`; até 5.000 e 20.000; sem ele, as respostas aceitam no máximo 255 e 2.000 caracteres). ' +
  'As chaves `name`, `email` e `phone` são reservadas: preenchem nome, e-mail e telefone do lead e exigem os tipos `text`, `email` e `phone`; ' +
  'os tipos `email` e `phone` só valem nessas chaves. As demais chaves viram campos personalizados do lead.'

const settingsParams: ApiParamDoc[] = [
  {
    name: 'subtitle',
    in: 'body',
    type: 'string | null',
    required: false,
    description: 'Subtítulo exibido abaixo do título, até 200 caracteres. Texto vazio ou `null` remove.',
  },
  {
    name: 'description',
    in: 'body',
    type: 'string | null',
    required: false,
    description: 'Texto de apresentação da página, até 2.000 caracteres. Texto vazio ou `null` remove.',
  },
  {
    name: 'theme_color',
    in: 'body',
    type: 'string',
    required: false,
    description: 'Cor principal em hexadecimal, como `#0A0A93` (aceita 3, 6 ou 8 dígitos). Padrão `#0A0A93`.',
  },
  {
    name: 'background_color',
    in: 'body',
    type: 'string',
    required: false,
    description: 'Cor de fundo em hexadecimal, como `#F8F9FA`. Padrão `#F8F9FA`.',
  },
  {
    name: 'button_text',
    in: 'body',
    type: 'string',
    required: false,
    description: 'Texto do botão de envio, de 1 a 100 caracteres. Padrão `Enviar`.',
  },
  {
    name: 'confirmation_message',
    in: 'body',
    type: 'string',
    required: false,
    description: 'Mensagem exibida depois do envio, de 1 a 1.000 caracteres. Padrão `Obrigado! Entraremos em contato em breve.`',
  },
  {
    name: 'redirect_url',
    in: 'body',
    type: 'string | null',
    required: false,
    description: 'Endereço `http://` ou `https://` (sem usuário e senha, até 2.048 caracteres) para onde o visitante vai após o envio. `null` remove o redirecionamento.',
  },
  {
    name: 'layout',
    in: 'body',
    type: 'string',
    required: false,
    description: '`classic` (tudo numa página, o padrão) ou `step` (uma pergunta por vez).',
  },
  {
    name: 'active',
    in: 'body',
    type: 'boolean',
    required: false,
    description: 'Se `false`, a página pública e o envio de respostas ficam desativados. Padrão `true`.',
  },
]

const exampleFields = [
  { key: 'name', label: 'Seu nome', type: 'text', required: true },
  { key: 'email', label: 'Seu melhor e-mail', type: 'email', required: true },
  { key: 'phone', label: 'WhatsApp', type: 'phone', required: false },
  {
    key: 'tipo_projeto',
    label: 'Tipo de projeto',
    type: 'select',
    required: true,
    options: ['Residencial', 'Comercial', 'Reforma'],
  },
  {
    key: 'detalhes',
    label: 'Conte um pouco sobre o projeto',
    type: 'textarea',
    required: false,
    placeholder: 'Metragem, cidade, prazo desejado...',
    max_length: 1000,
  },
]

// Os 4 campos do exemplo de criação (sem o telefone do formulário de exemplo).
const createdFields = exampleFields.filter((field) => field.key !== 'phone')

const formExample = {
  id: FORM_ID,
  slug: 'studio-alvorada-peca-orcamento',
  title: 'Peça seu orçamento',
  subtitle: 'Respondemos em até 1 dia útil',
  description: 'Arquitetura residencial e comercial em Recife e região.',
  fields: exampleFields,
  theme_color: '#0A0A93',
  background_color: '#F8F9FA',
  button_text: 'Quero meu orçamento',
  active: true,
  confirmation_message: 'Obrigado! Entraremos em contato em breve.',
  redirect_url: null,
  layout: 'classic',
  submit_count: 42,
  created_by: OWNER_ID,
  created_at: '2026-09-18T14:05:22.31+00:00',
  updated_at: '2026-09-29T09:41:07.882+00:00',
}

const newsletterFormExample = {
  id: 'e51d2a94-0b7c-4f83-96a1-4c8d3b7e5f20',
  slug: 'studio-alvorada-newsletter',
  title: 'Newsletter do Studio',
  subtitle: null,
  description: null,
  fields: [
    { key: 'name', label: 'Nome', type: 'text', required: true },
    { key: 'email', label: 'E-mail', type: 'email', required: true },
  ],
  theme_color: '#0F766E',
  background_color: '#F8F9FA',
  button_text: 'Assinar',
  active: false,
  confirmation_message: 'Inscrição confirmada!',
  redirect_url: 'https://www.studioalvorada.com.br/obrigado',
  layout: 'step',
  submit_count: 118,
  created_by: OWNER_ID,
  created_at: '2026-08-05T11:20:00.5+00:00',
  updated_at: '2026-09-12T16:03:44.12+00:00',
}

const submissionExample = {
  lead_id: LEAD_ID,
  name: 'Fernanda Albuquerque',
  email: 'fernanda.albuquerque@gmail.com',
  phone: '5581999990001',
  status: 'novo',
  custom_fields: {
    tipo_projeto: 'Reforma',
    detalhes: 'Apartamento de 85 m² em Boa Viagem, quero reformar a cozinha e a sala.',
  },
  consent_given: true,
  consent_at: '2026-10-02T13:42:10.512+00:00',
  created_at: '2026-10-02T13:42:10.64+00:00',
}

const formNotFound = { status: 404, code: 'not_found', when: 'O formulário não existe ou pertence a outra organização.' }
const invalidId = { status: 400, code: 'invalid_request', when: 'O `id` do caminho não é um UUID válido.' }
const slugTaken = {
  status: 409,
  code: 'conflict',
  when: 'O `slug` informado já está em uso. O slug é único em toda a plataforma (não só na sua organização); escolha outro.',
}

export const formsDoc: ApiResourceDoc = {
  id: 'forms',
  title: 'Formulários de captura',
  description:
    'Formulários públicos que capturam leads (a página fica em `/f/<slug>`). Por aqui você cria e edita formulários, lê as respostas recebidas e também pode enviar uma resposta como se fosse o visitante. Cada resposta vira (ou reaproveita) um lead da organização.',
  endpoints: [
    {
      id: 'forms-list',
      method: 'GET',
      path: '/forms',
      scope: 'forms:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Lista os formulários de captura da organização (filtro opcional active)',
      description:
        'Devolve os formulários da organização, do mais novo para o mais antigo, cada um com a lista de campos, a aparência e o contador de envios (`submit_count`). Use `active` para ver só os ativos ou só os inativos. A resposta é paginada por cursor.',
      successStatus: 200,
      params: [
        {
          name: 'active',
          in: 'query',
          type: 'boolean',
          required: false,
          description: '`true` lista só formulários ativos; `false`, só os inativos. Sem o parâmetro, vêm todos.',
        },
        limitParam,
        cursorParam,
      ],
      responseExample: [formExample, newsletterFormExample],
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: '`active` não é `true` nem `false`, `limit` está fora de 1 a 200 ou o `cursor` é inválido.',
        },
      ],
    },
    {
      id: 'forms-get',
      method: 'GET',
      path: '/forms/:id',
      scope: 'forms:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Detalhe de um formulário, com campos e contador de envios',
      description:
        'Devolve um formulário com todos os campos, a aparência e o contador de envios. O JSON de `fields` pode ser reenviado como está em `PATCH /forms/:id`. Formulário de outra organização responde 404, como se não existisse.',
      successStatus: 200,
      params: [idParam],
      responseExample: formExample,
      errors: [invalidId, formNotFound],
    },
    {
      id: 'forms-create',
      method: 'POST',
      path: '/forms',
      scope: 'forms:write',
      rateClass: 'write',
      idempotency: 'optional',
      summary: 'Cria um formulário de captura (respeita o limite de formulários do plano)',
      description:
        'Cria um formulário da organização. Só `title` é obrigatório: sem `fields` ele nasce com Nome (obrigatório), E-mail e Telefone; sem `slug`, o endereço é gerado a partir do identificador da organização e do título (a página pública usa `/f/<slug>`). As regras de `fields` são as do editor do app, mas aqui uma violação devolve 400 apontando o campo (o app corrige em silêncio). Envie `Idempotency-Key` para que um retry automático não crie um segundo formulário.',
      quotaNote: 'Conta no limite de formulários do plano: Básico 1, Starter 5, Pro 25, Business sem limite.',
      successStatus: 201,
      params: [
        idempotencyParam,
        {
          name: 'title',
          in: 'body',
          type: 'string',
          required: true,
          description: 'Título do formulário, de 1 a 200 caracteres.',
        },
        {
          name: 'slug',
          in: 'body',
          type: 'string',
          required: false,
          description:
            'Endereço do formulário: de 1 a 80 caracteres, só letras minúsculas, números e `-`. É único em toda a plataforma. Se omitido, é gerado (com um sufixo aleatório se já existir).',
        },
        {
          name: 'fields',
          in: 'body',
          type: 'object[]',
          required: false,
          description: fieldsParamText,
        },
        ...settingsParams,
      ],
      requestExample: {
        title: 'Peça seu orçamento',
        slug: 'studio-alvorada-peca-orcamento',
        subtitle: 'Respondemos em até 1 dia útil',
        button_text: 'Quero meu orçamento',
        fields: createdFields,
      },
      responseExample: {
        ...formExample,
        description: null,
        fields: createdFields,
        submit_count: 0,
        updated_at: formExample.created_at,
      },
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: 'Campo desconhecido no corpo, título vazio, slug fora do padrão, cor ou URL inválida, ou regra de `fields` violada (as violações vêm em `error.details`, como `fields[0].type`).',
        },
        {
          status: 402,
          code: 'plan_limit_reached',
          when: 'A organização já tem o número de formulários que o plano permite (`error.details.limit` = `capture_forms`).',
        },
        {
          status: 409,
          code: 'conflict',
          when: 'O `slug` informado já está em uso (por qualquer organização) ou, com `slug` omitido, as tentativas de gerar um slug livre se esgotaram; nesse caso informe um.',
        },
      ],
    },
    {
      id: 'forms-update',
      method: 'PATCH',
      path: '/forms/:id',
      scope: 'forms:write',
      rateClass: 'write',
      idempotency: 'none',
      summary: 'Altera um formulário (título, slug, campos, aparência, ativo)',
      description:
        'Altera só o que for enviado (envie ao menos um campo). `fields` substitui a lista inteira, e os leads já capturados mantêm as respostas antigas. Trocar o `slug` muda o endereço `/f/<slug>`: links e integrações que usam o slug antigo deixam de funcionar. O contador `submit_count` não pode ser alterado.',
      successStatus: 200,
      params: [
        idParam,
        {
          name: 'title',
          in: 'body',
          type: 'string',
          required: false,
          description: 'Novo título, de 1 a 200 caracteres.',
        },
        {
          name: 'slug',
          in: 'body',
          type: 'string',
          required: false,
          description: 'Novo endereço: de 1 a 80 caracteres, só letras minúsculas, números e `-`. É único em toda a plataforma.',
        },
        {
          name: 'fields',
          in: 'body',
          type: 'object[]',
          required: false,
          description: fieldsParamText,
        },
        ...settingsParams,
      ],
      requestExample: {
        title: 'Peça seu orçamento gratuito',
        button_text: 'Quero meu orçamento gratuito',
        redirect_url: 'https://www.studioalvorada.com.br/obrigado',
      },
      responseExample: {
        ...formExample,
        title: 'Peça seu orçamento gratuito',
        button_text: 'Quero meu orçamento gratuito',
        redirect_url: 'https://www.studioalvorada.com.br/obrigado',
        updated_at: '2026-10-02T10:15:30.2+00:00',
      },
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: 'Corpo vazio, campo desconhecido (como `submit_count` ou `org_id`), valor fora do limite, `id` inválido ou regra de `fields` violada.',
        },
        formNotFound,
        slugTaken,
      ],
    },
    {
      id: 'forms-delete',
      method: 'DELETE',
      path: '/forms/:id',
      scope: 'forms:write',
      rateClass: 'write',
      idempotency: 'none',
      summary: 'Exclui um formulário (owner/admin); os leads já capturados são mantidos',
      description:
        'Exclui o formulário e desativa o endereço `/f/<slug>`. Só funciona se o usuário dono do token for owner ou admin da organização, a mesma regra da lixeira do app. Os leads já capturados continuam salvos; só o histórico de visitas e envios do próprio formulário é apagado.',
      successStatus: 200,
      params: [idParam],
      responseExample: { id: FORM_ID, deleted: true },
      errors: [
        invalidId,
        {
          status: 403,
          code: 'forbidden',
          when: 'O usuário dono do token não é owner nem admin da organização.',
        },
        formNotFound,
      ],
    },
    {
      id: 'forms-submissions-list',
      method: 'GET',
      path: '/forms/:id/submissions',
      scope: 'forms:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: `Respostas recebidas por um formulário (os leads gerados), mais recentes primeiro${EXPORT_SUMMARY_SUFFIX}`,
      description:
        'Lista as respostas do formulário. Cada item é o lead que a resposta gerou: nome, e-mail, telefone, status, o aceite de consentimento e as demais respostas em `custom_fields`. Quem envia de novo o mesmo e-mail (ou telefone) ao mesmo formulário não ganha uma nova linha, então a lista pode ter menos itens que `submit_count`. `custom_fields` mostra o lead como ele está hoje, inclusive com edições feitas depois. IP e navegador do aceite (evidência do titular) não são expostos.' +
        EXPORT_DESCRIPTION_NOTE,
      successStatus: 200,
      params: [idParam, limitParam, cursorParam],
      responseExample: [
        submissionExample,
        {
          lead_id: LEAD_ID_2,
          name: 'Rodrigo Cavalcanti',
          email: 'rodrigo@cavalcantiengenharia.com.br',
          phone: null,
          status: 'em_contato',
          custom_fields: { tipo_projeto: 'Comercial' },
          consent_given: true,
          consent_at: '2026-10-01T18:07:55.2+00:00',
          created_at: '2026-10-01T18:07:55.31+00:00',
        },
      ],
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: 'O `id` não é um UUID válido, `limit` está fora de 1 a 200 ou o `cursor` é inválido.',
        },
        EXPORT_PERMISSION_ERROR,
        formNotFound,
      ],
    },
    {
      id: 'forms-submissions-create',
      method: 'POST',
      path: '/forms/:slug/submissions',
      scope: 'forms:submit',
      rateClass: 'write',
      idempotency: 'optional',
      summary: 'Envia uma resposta ao formulário como se fosse o visitante (pelo mesmo caminho do formulário público)',
      description:
        'Registra uma resposta passando pelas mesmas validações do formulário público. Se o e-mail (ou, sem e-mail, o telefone; sem nenhum dos dois, respostas idênticas) ainda não respondeu a este formulário, um lead novo é criado (`created: true`); se já respondeu, nada é criado nem alterado e a resposta devolve o lead existente (`created: false`). Nos dois casos o contador `submit_count` sobe e as automações do tipo "formulário enviado" rodam, e o webhook `form.submitted` é enfileirado (mais `lead.created` quando o lead é novo). Chaves de `fields` que o formulário não declara são ignoradas sem aviso. O formulário precisa ser da sua organização e estar ativo. Quem envia pela API atesta o aceite do titular: o registro do consentimento guarda que o envio veio da API, identificado pelo token. Se o processamento passar de cerca de 45 segundos (automações pesadas), a resposta é 202 com `{ "submitted": false, "status": "processing", "form_id", "lead_id": null, "created": null, "message" }`: a resposta continua sendo processada em segundo plano e você NÃO deve repetir o envio, pois repetir dispara de novo automações, notificações e webhooks.',
      quotaNote:
        'Cada lead novo ocupa 1 espaço na base de leads do plano; reenvio de um contato que já respondeu não ocupa. Não gasta a cota mensal de captura.',
      successStatus: 201,
      params: [
        {
          name: 'slug',
          in: 'path',
          type: 'string',
          required: true,
          description: 'Slug do formulário (campo `slug`, o mesmo de `/f/<slug>`), não o `id`.',
        },
        idempotencyParam,
        {
          name: 'fields',
          in: 'body',
          type: 'object',
          required: true,
          description:
            'Respostas no formato `{ "chave do campo": "resposta" }`, de 1 a 30 chaves. Todo valor é TEXTO (até 20.000 caracteres), inclusive número e avaliação (`"5"`). Campo obrigatório vazio dá 400. Formato por tipo: `text`/`textarea` até o `max_length` do campo (padrão 255/2.000); `email` com e-mail válido (domínios descartáveis como mailinator.com são recusados); `phone` em qualquer formato brasileiro (vira 55 + DDD + número); `number` numérico (vírgula decimal vale); `select` exatamente uma das opções; `multiple_choice` opções separadas por `|` (até 20); `rating` inteiro de 1 a 5, ou de 0 a 10 se `scale` for 10; `yes_no` `sim` ou `não`; `date` no formato `AAAA-MM-DD`.',
        },
        {
          name: 'consent_given',
          in: 'body',
          type: 'boolean',
          required: true,
          description:
            'Precisa ser `true`: você atesta que o titular aceitou o aviso de privacidade, como no formulário público (LGPD). Qualquer outro valor devolve 400.',
        },
        {
          name: 'consent_notice_version',
          in: 'body',
          type: 'string',
          required: false,
          description: 'Versão do aviso de privacidade que o titular aceitou, até 40 caracteres. Fica gravada no lead como prova do aceite.',
        },
      ],
      requestExample: {
        fields: {
          name: 'Fernanda Albuquerque',
          email: 'fernanda.albuquerque@gmail.com',
          phone: '(81) 99999-0001',
          tipo_projeto: 'Reforma',
          detalhes: 'Apartamento de 85 m² em Boa Viagem, quero reformar a cozinha e a sala.',
        },
        consent_given: true,
        consent_notice_version: '2026-07-v1',
      },
      responseExample: {
        submitted: true,
        form_id: FORM_ID,
        lead_id: LEAD_ID,
        created: true,
        confirmation_message: 'Obrigado! Entraremos em contato em breve.',
        redirect_url: null,
      },
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: 'Slug com formato inválido, `consent_given` ausente ou diferente de `true`, `fields` vazio, com mais de 30 chaves, com valor que não é texto ou com chave inválida, ou resposta recusada pelo formulário (campo obrigatório vazio, valor fora do formato do tipo, e-mail descartável, nome com menos de 2 caracteres). A mensagem diz qual campo.',
        },
        {
          status: 402,
          code: 'plan_limit_reached',
          when: 'A base de leads do plano está cheia e a resposta não foi salva (`error.details.limit` = `leads_storage`).',
        },
        {
          status: 404,
          code: 'not_found',
          when: 'Não existe formulário com esse slug na sua organização (slug de outra organização também dá 404).',
        },
        {
          status: 422,
          code: 'unprocessable',
          when: 'O formulário está inativo e não aceita respostas.',
        },
        {
          status: 429,
          code: 'rate_limited',
          when: 'Mais de 20 respostas por minuto pelo mesmo token (ou formulário sobrecarregado). Aguarde o `Retry-After` (60 segundos).',
        },
        {
          status: 503,
          code: 'upstream_error',
          when: 'Não foi possível registrar a resposta agora. Tente de novo com a mesma `Idempotency-Key`.',
        },
      ],
    },
  ],
}
