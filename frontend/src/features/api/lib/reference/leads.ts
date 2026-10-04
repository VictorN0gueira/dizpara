import type { ApiEndpointDoc, ApiErrorDoc, ApiParamDoc, ApiResourceDoc } from '../apiReference.types'
import { EXPORT_DESCRIPTION_NOTE, EXPORT_PERMISSION_ERROR, EXPORT_SUMMARY_SUFFIX } from './exportPermission'

// Referência dos leads (CRUD + ações por lead). A verdade é o código:
// supabase/functions/_shared/api/routes/leads*.ts (schemas em leads-input.ts) e o
// formato do objeto em _shared/api/lead-fields.ts (LEAD_PUBLIC_COLUMNS + is_favorite).

const LEAD_ID = '7c1e2a8e-3b6f-4a35-9f43-5d5f7a1c9c10'
const NEW_LEAD_ID = 'b3a9d2f4-1c7e-4e58-8b0a-6d2f9e41a7c3'
const USER_ID = '5f2d7a90-8c4b-4d3e-a1f6-92b7c0e45d18'

// Lead "vazio": as 40 colunas públicas na ordem real da API, mais `is_favorite` no fim.
// Os exemplos abaixo partem dele (spread) e só trocam o que importa.
const emptyLead = {
  id: LEAD_ID,
  name: '',
  email: null,
  phone: null,
  category: null,
  address: null,
  city: null,
  state: null,
  website: null,
  rating: null,
  review_count: null,
  business_status: null,
  cnpj: null,
  company_name: null,
  company_size: null,
  company_cnae: null,
  company_state: null,
  company_status: null,
  company_legal_nature: null,
  company_founded_at: null,
  company_capital_social: null,
  company_tax_regime: null,
  source: 'api',
  source_id: null,
  status: 'novo',
  tags: [] as string[],
  notes: null,
  custom_fields: {} as Record<string, unknown>,
  lead_score: 50,
  assigned_to: null,
  created_by: USER_ID,
  whatsapp_valid: null,
  whatsapp_validated_at: null,
  unsubscribed_email: false,
  unsubscribed_whatsapp: false,
  unsubscribed_at: null,
  unsubscribed_reason: null,
  consent_given: false,
  consent_at: null,
  created_at: '2026-10-02T14:30:12.481923+00:00',
  is_favorite: false,
}

// Lead vindo da busca no Google Maps, já enriquecido pelo CNPJ e em atendimento.
const googleLead = {
  ...emptyLead,
  name: 'Clínica Sorriso Boa Viagem',
  email: 'contato@clinicasorriso.com.br',
  phone: '5581999990001',
  category: 'Clínica odontológica',
  address: 'Av. Conselheiro Aguiar, 2333 - Boa Viagem, Recife - PE, 51020-020',
  city: 'Recife',
  state: 'PE',
  website: 'https://www.clinicasorriso.com.br',
  rating: 4.7,
  review_count: 238,
  business_status: 'OPERATIONAL',
  cnpj: '12.345.678/0001-95',
  company_name: 'CLINICA SORRISO BOA VIAGEM LTDA',
  company_size: 'Micro Empresa',
  company_cnae: '8630504 - Atividade odontológica',
  company_state: 'PE',
  company_status: 'Ativa',
  company_legal_nature: 'Sociedade Empresária Limitada',
  company_founded_at: '2014-03-18',
  company_capital_social: 50000,
  company_tax_regime: 'Simples Nacional',
  source: 'google_maps',
  source_id: 'ChIJ8UqZk8kYqwcR3m1pLwB9sXo',
  status: 'em_contato',
  tags: ['dentista', 'recife'],
  notes: '[01/10/2026, 09:12] Primeiro contato por WhatsApp.',
  custom_fields: { segmento: 'saude', numero_de_unidades: 2 },
  lead_score: 72,
  assigned_to: USER_ID,
  whatsapp_valid: true,
  whatsapp_validated_at: '2026-10-01T13:05:42+00:00',
  created_at: '2026-09-28T17:12:08.514203+00:00',
}

// Lead criado pela própria API (POST /leads), sem dados de CNPJ.
const newLead = {
  ...emptyLead,
  id: NEW_LEAD_ID,
  name: 'Padaria Trigo Dourado',
  email: 'contato@trigodourado.com.br',
  phone: '5581988880002',
  category: 'Padaria',
  city: 'Olinda',
  state: 'PE',
  website: 'https://www.trigodourado.com.br',
  cnpj: '12.345.678/0001-95',
  tags: ['indicacao', 'olinda'],
  notes: 'Indicado pelo Sr. Carlos, da Distribuidora Recife.',
  custom_fields: { segmento: 'alimentacao' },
  lead_score: 55,
}

// ─── helpers de montagem ─────────────────────────────────────────────────────

const LEAD_ID_PARAM: ApiParamDoc = {
  name: 'id',
  in: 'path',
  type: 'uuid',
  required: true,
  description: 'ID do lead (o campo `id` devolvido pelas rotas de leads).',
}

function queryParam(name: string, type: string, description: string): ApiParamDoc {
  return { name, in: 'query', type, required: false, description }
}

function bodyParam(name: string, type: string, description: string, required = false): ApiParamDoc {
  return { name, in: 'body', type, required, description }
}

function idempotencyHeader(effect: string): ApiParamDoc {
  return {
    name: 'Idempotency-Key',
    in: 'header',
    type: 'string',
    required: false,
    description:
      `Opcional. Valor único por operação (1 a 255 caracteres: letras, números, \`_\`, \`-\`, \`:\` e \`.\`; ex.: um UUID). Repetir a requisição com a mesma chave devolve a resposta original ${effect}.`,
  }
}

const LEAD_NOT_FOUND: ApiErrorDoc = {
  status: 404,
  code: 'not_found',
  when: 'Lead inexistente, de outra organização, anonimizado por LGPD ou ainda em triagem do Radar (todos respondem igual).',
}

const NOT_ASSIGNABLE: ApiErrorDoc = {
  status: 403,
  code: 'forbidden',
  when: 'O dono do token é vendedor e tentou atribuir o lead a outra pessoa (vendedores só pegam, para si mesmos, leads sem responsável).',
}

// Campos graváveis em POST e PATCH (leads-input.ts: writableShape).
function leadFieldParams(mode: 'create' | 'update'): ApiParamDoc[] {
  const isUpdate = mode === 'update'
  return [
    bodyParam('email', 'string | null', 'E-mail válido (até 254 caracteres). `null` ou `""` deixa o campo vazio.'),
    bodyParam(
      'phone',
      'string | null',
      'Telefone com 8 a 15 dígitos (até 30 caracteres; aceita `+`, espaços, parênteses, pontos e hífen), ex.: `5581999990001`. É guardado como você enviou; a checagem de duplicata compara só os dígitos.',
    ),
    bodyParam('category', 'string | null', 'Segmento ou categoria do negócio (até 100 caracteres).'),
    bodyParam('address', 'string | null', 'Endereço (até 300 caracteres).'),
    bodyParam('city', 'string | null', 'Cidade (até 100 caracteres).'),
    bodyParam('state', 'string | null', 'Sigla do estado com 2 letras, ex.: `PE`. É guardada em maiúsculas.'),
    bodyParam('website', 'string | null', 'Site, com `http://` ou `https://` (até 500 caracteres, sem usuário e senha).'),
    bodyParam('rating', 'number | null', 'Nota de 0 a 5, com no máximo 1 casa decimal (por exemplo, `4.7`, a avaliação do negócio no Google). Mais casas decimais dão 400.'),
    bodyParam('cnpj', 'string | null', 'CNPJ com 14 dígitos, com ou sem máscara. É guardado no formato `00.000.000/0001-00`.'),
    bodyParam(
      'status',
      'string',
      isUpdate
        ? 'Nova etapa do funil: `novo`, `em_contato`, `qualificado`, `descartado`, `vendido` (só se a coluna Vendido estiver ativa no Kanban) ou o código de uma etapa personalizada ativa (veja GET /pipeline/stages). Mudar a etapa dispara a automação "lead mudou de etapa" e o webhook `lead.status_changed`.'
        : 'Etapa inicial do funil: `novo` (padrão), `em_contato`, `qualificado`, `descartado`, `vendido` (só se a coluna Vendido estiver ativa no Kanban) ou o código de uma etapa personalizada ativa (veja GET /pipeline/stages).',
    ),
    bodyParam(
      'tags',
      'string[]',
      isUpdate
        ? 'Lista de tags (até 50; cada uma com 1 a 50 caracteres e sem vírgula). **Substitui** todas as tags atuais; para mexer em uma só, use as rotas de tags. Tags novas disparam a automação "tag adicionada".'
        : 'Lista de tags (até 50; cada uma com 1 a 50 caracteres e sem vírgula). Repetidas, ignorando maiúsculas e minúsculas, são unificadas.',
    ),
    bodyParam(
      'notes',
      'string | null',
      isUpdate
        ? 'Texto das anotações (até 2.000 caracteres). **Substitui** todo o campo; para acrescentar uma nota sem apagar as anteriores, use POST /leads/:id/notes.'
        : 'Anotação inicial (até 2.000 caracteres). Para acrescentar notas depois, use POST /leads/:id/notes.',
    ),
    bodyParam(
      'custom_fields',
      'object',
      'Campos personalizados da organização, como `{ "chave": valor }` (até 8.192 caracteres de JSON). A chave precisa estar cadastrada e o valor segue o tipo do campo: texto (até 1.000 caracteres), número, data `AAAA-MM-DD`, verdadeiro/falso ou uma das opções de uma lista.' +
        (isUpdate ? ' O envio faz **merge** com o que já existe: só as chaves enviadas mudam, e `null` ou `""` remove a chave.' : ''),
    ),
    bodyParam(
      'assigned_to',
      'uuid | null',
      'ID do usuário responsável (precisa ser da sua organização).' +
        (isUpdate ? ' `null` remove o responsável.' : '') +
        ' Se o dono do token é vendedor, só pode atribuir a si mesmo um lead sem responsável.',
    ),
  ]
}

// ─── endpoints ───────────────────────────────────────────────────────────────

const listLeads: ApiEndpointDoc = {
  id: 'leads-list',
  method: 'GET',
  path: '/leads',
  scope: 'leads:read',
  rateClass: 'read',
  idempotency: 'none',
  summary: `Lista os leads da organização (paginação por cursor, com filtros)${EXPORT_SUMMARY_SUFFIX}`,
  description:
    'Devolve os leads do mais recente para o mais antigo, em páginas: ajuste `limit` e envie `meta.next_cursor` no parâmetro `cursor` até `meta.has_more` ser `false`. Os filtros se combinam (todos precisam valer ao mesmo tempo). Parâmetro que não existe na lista abaixo é recusado com 400, para você achar um erro de digitação em vez de ele ser ignorado em silêncio. Leads anonimizados por LGPD e oportunidades do Radar ainda em triagem ou recusadas não aparecem, igual à tela de Leads; `is_favorite` em cada lead é o do dono do token.' +
    EXPORT_DESCRIPTION_NOTE,
  successStatus: 200,
  params: [
    queryParam('limit', 'integer', 'Itens por página, de 1 a 200 (padrão 50).'),
    queryParam('cursor', 'string', 'Cursor da página seguinte: copie `meta.next_cursor` da resposta anterior. Cursor inventado ou alterado dá 400.'),
    queryParam(
      'status',
      'string',
      'Só leads nesta etapa do funil: `novo`, `em_contato`, `qualificado`, `descartado`, `vendido` ou o código de uma etapa personalizada (veja GET /pipeline/stages). Sem este filtro vêm leads de todas as etapas.',
    ),
    queryParam('tag', 'string', 'Só leads que têm esta tag (comparação exata, diferencia maiúsculas de minúsculas; uma tag por vez).'),
    queryParam('source', 'string', 'Só leads desta origem, como `google_maps` (busca no Google Maps) ou `api` (criado pela API). Aceita letras minúsculas, números e `_`.'),
    queryParam(
      'q',
      'string',
      'Busca por trecho no nome, e-mail ou telefone, sem diferenciar maiúsculas (1 a 100 caracteres). Vírgulas, parênteses, aspas e asteriscos são ignorados; se só sobrarem esses caracteres, dá 400. Com 4 dígitos ou mais, também compara só os números do telefone.',
    ),
    queryParam('assigned_to', 'uuid', 'Só leads atribuídos a este usuário (ID do responsável).'),
    queryParam(
      'is_favorite',
      'boolean',
      '`true` = só os leads que o dono do token favoritou; `false` = só os que ele NÃO favoritou. Favorito é por usuário. Quem tem mais de 150 favoritos não consegue usar este filtro (422).',
    ),
    queryParam(
      'whatsapp_valid',
      'boolean',
      '`true` = só leads cujo número já foi validado como WhatsApp; `false` = só os validados como NÃO sendo WhatsApp. Leads ainda não validados não aparecem em nenhum dos dois casos.',
    ),
    queryParam(
      'created_after',
      'datetime',
      'Só leads criados a partir desta data e hora (inclusive). ISO 8601 com hora, ex.: `2026-10-01T00:00:00Z` (só a data, como `2026-10-01`, é recusada).',
    ),
    queryParam(
      'created_before',
      'datetime',
      'Só leads criados antes desta data e hora (exclusive). Usar `created_after` e `created_before` juntos serve para sincronizar por janelas sem repetir nem perder o lead da fronteira.',
    ),
  ],
  responseExample: [newLead, googleLead],
  errors: [
    {
      status: 400,
      code: 'invalid_request',
      when: 'Parâmetro desconhecido ou inválido: etapa fora do formato, `assigned_to` que não é UUID, booleano diferente de `true`/`false`, data malformada, `limit` fora de 1 a 200, `cursor` inválido ou `q` sem nenhum caractere de busca.',
    },
    EXPORT_PERMISSION_ERROR,
    {
      status: 422,
      code: 'unprocessable',
      when: 'Filtro `is_favorite` usado por um usuário com mais de 150 favoritos.',
    },
  ],
}

const getLead: ApiEndpointDoc = {
  id: 'leads-get',
  method: 'GET',
  path: '/leads/:id',
  scope: 'leads:read',
  rateClass: 'read',
  idempotency: 'none',
  summary: 'Detalhe de um lead',
  description:
    'Devolve um lead completo. `status` é a etapa do funil, `lead_score` vai de 0 a 100, `whatsapp_valid` é `true`, `false` ou `null` (ainda não validado) e `custom_fields` traz os campos personalizados da organização. `cnpj` e os campos `company_*` vêm do enriquecimento por CNPJ do DizPara e são somente leitura; `unsubscribed_*` e `consent_*` registram descadastro e consentimento (LGPD). `is_favorite` é o favorito do dono do token. Não saem pela API: dados internos de pontuação, anotações da IA, IP/navegador do consentimento e foto.',
  successStatus: 200,
  params: [LEAD_ID_PARAM],
  responseExample: googleLead,
  errors: [
    { status: 400, code: 'invalid_request', when: 'O `id` da URL não é um UUID válido.' },
    LEAD_NOT_FOUND,
  ],
}

const createLead: ApiEndpointDoc = {
  id: 'leads-create',
  method: 'POST',
  path: '/leads',
  scope: 'leads:write',
  rateClass: 'write',
  idempotency: 'optional',
  summary: 'Cria um lead manualmente (conta na base de leads do plano; bloqueia duplicata por telefone/site)',
  description:
    'Cria o lead com origem `api` e o devolve já com o score calculado. Ocupa 1 vaga na base de leads do plano, mas NÃO consome a cota mensal de captura (essa é só da busca no Google Maps). Antes de criar, procura um lead da organização com o mesmo telefone (só os dígitos) ou o mesmo domínio de site; se achar, responde 409 `duplicate_lead` com o ID dele em `error.details.existing_lead_id` (se for uma oportunidade do Radar ainda não aceita, que a tela não mostra, o 409 vem com `error.details.reason: "radar_opportunity"` e sem ID: aceite-a no app). Leads em `descartado` não contam como duplicata, e sites de redes sociais e links genéricos (instagram.com, facebook.com, wa.me, linktr.ee, youtube.com...) também não. Dispara a automação "lead criado" e o webhook `lead.created`. Texto vazio (`""`) em e-mail, telefone, categoria, endereço, cidade, estado, site, CNPJ ou notas vira `null`; campos que o DizPara controla (como `source`, `lead_score`, `org_id`, descadastro e consentimento) dão 400.',
  successStatus: 201,
  params: [
    idempotencyHeader('sem criar outro lead'),
    bodyParam('name', 'string', 'Nome do lead ou da empresa (1 a 200 caracteres).', true),
    ...leadFieldParams('create'),
  ],
  requestExample: {
    name: 'Padaria Trigo Dourado',
    email: 'contato@trigodourado.com.br',
    phone: '5581988880002',
    category: 'Padaria',
    city: 'Olinda',
    state: 'PE',
    website: 'https://www.trigodourado.com.br',
    cnpj: '12345678000195',
    status: 'novo',
    tags: ['indicacao', 'olinda'],
    notes: 'Indicado pelo Sr. Carlos, da Distribuidora Recife.',
    custom_fields: { segmento: 'alimentacao' },
  },
  responseExample: newLead,
  errors: [
    {
      status: 400,
      code: 'invalid_request',
      when: 'Corpo inválido: `name` ausente, campo com formato errado (e-mail, telefone, UF, CNPJ, site...), campo desconhecido, `status` que não existe na organização, `custom_fields` com chave não cadastrada ou valor do tipo errado, ou `assigned_to` que não é usuário da organização. `error.details` lista cada campo com o problema.',
    },
    NOT_ASSIGNABLE,
    {
      status: 402,
      code: 'plan_limit_reached',
      when: 'A base de leads do plano está cheia (veja `quotas.leads_storage` em GET /me). Exclua leads ou faça upgrade.',
    },
    {
      status: 409,
      code: 'duplicate_lead',
      when: 'Já existe lead com o mesmo telefone ou site. O ID dele vem em `error.details.existing_lead_id`; se for uma oportunidade do Radar ainda não aceita, vem `error.details.reason: "radar_opportunity"` (sem ID).',
    },
  ],
  quotaNote: 'Ocupa 1 vaga na base de leads do plano (limite do plano; confira o saldo em `quotas.leads_storage` de GET /me). Não consome a cota mensal de captura.',
}

const updateLead: ApiEndpointDoc = {
  id: 'leads-update',
  method: 'PATCH',
  path: '/leads/:id',
  scope: 'leads:write',
  rateClass: 'write',
  idempotency: 'none',
  summary: 'Atualiza parcialmente um lead (só os campos enviados; custom_fields faz merge)',
  description:
    'Altera só os campos que você enviar; o corpo precisa ter ao menos um. Para mudar `status` (a etapa do funil) o token também precisa do escopo `pipeline:write`, o mesmo de `PUT /leads/:id/stage`; sem ele a resposta é 403 `insufficient_scope`. `tags` e `notes` substituem o valor inteiro, enquanto `custom_fields` faz merge com os valores atuais. Mudar `status` dispara a automação "lead mudou de etapa" e o webhook `lead.status_changed`; tags novas disparam a automação "tag adicionada"; as demais mudanças geram o webhook `lead.updated` com `changed_fields`. Texto vazio (`""`) nos campos de texto vira `null`. `is_favorite` marca ou desmarca o favorito do dono do token, sem mexer nos outros usuários. Diferente de `POST /leads`, o PATCH **não** verifica duplicata: trocar `phone` ou `website` para o valor de outro lead é aceito e não devolve 409. Os campos comuns e o `custom_fields` são gravados em duas etapas: cada uma gera o seu webhook `lead.updated` e, se o lead for excluído entre elas, os campos comuns já ficam gravados e a resposta é 404.',
  successStatus: 200,
  params: [
    LEAD_ID_PARAM,
    bodyParam('name', 'string', 'Novo nome do lead ou da empresa (1 a 200 caracteres).'),
    ...leadFieldParams('update'),
    bodyParam('is_favorite', 'boolean', 'Marca (`true`) ou desmarca (`false`) o lead como favorito do dono do token. Cada usuário tem os seus favoritos.'),
  ],
  requestExample: {
    email: 'comercial@clinicasorriso.com.br',
    status: 'qualificado',
    custom_fields: { numero_de_unidades: 3 },
    is_favorite: true,
  },
  responseExample: {
    ...googleLead,
    email: 'comercial@clinicasorriso.com.br',
    status: 'qualificado',
    custom_fields: { segmento: 'saude', numero_de_unidades: 3 },
    is_favorite: true,
  },
  errors: [
    {
      status: 400,
      code: 'invalid_request',
      when: '`id` inválido, corpo vazio, campo desconhecido ou com formato errado, `status` que não existe na organização, `custom_fields` com chave não cadastrada ou valor do tipo errado, ou `assigned_to` que não é usuário da organização.',
    },
    {
      status: 403,
      code: 'insufficient_scope',
      when: 'O corpo traz `status` mas o token não tem o escopo `pipeline:write`.',
    },
    NOT_ASSIGNABLE,
    LEAD_NOT_FOUND,
  ],
}

const deleteLead: ApiEndpointDoc = {
  id: 'leads-delete',
  method: 'DELETE',
  path: '/leads/:id',
  scope: 'leads:delete',
  rateClass: 'write',
  idempotency: 'none',
  summary: 'Exclui definitivamente um lead (devolve a vaga na base do plano)',
  description:
    'Apaga o lead de forma definitiva, igual ao botão de excluir da tela de Leads: não há lixeira nem como desfazer. A vaga volta para a base de leads do plano. Exige o escopo `leads:delete`, que só pode ser dado a tokens de usuários com a permissão "Excluir leads". A resposta confirma o ID removido.',
  successStatus: 200,
  params: [LEAD_ID_PARAM],
  responseExample: { id: LEAD_ID, deleted: true },
  errors: [
    { status: 400, code: 'invalid_request', when: 'O `id` da URL não é um UUID válido.' },
    LEAD_NOT_FOUND,
  ],
}

const addNote: ApiEndpointDoc = {
  id: 'leads-add-note',
  method: 'POST',
  path: '/leads/:id/notes',
  scope: 'leads:write',
  rateClass: 'write',
  idempotency: 'optional',
  summary: 'Acrescenta uma nota (com data e hora) ao lead, sem apagar as anteriores',
  description:
    'Adiciona uma linha ao fim das anotações do lead no formato `[02/10/2026, 14:30] texto` (horário de Brasília), mantendo as notas anteriores. Cada nota tem até 2.000 caracteres e o total de anotações do lead é limitado a 20.000. Como cada chamada acrescenta uma linha nova, use `Idempotency-Key` para que uma repetição automática não duplique a nota.',
  successStatus: 200,
  params: [
    LEAD_ID_PARAM,
    idempotencyHeader('sem acrescentar a nota de novo'),
    bodyParam('text', 'string', 'Texto da nota (1 a 2.000 caracteres). A data e a hora são colocadas na frente automaticamente.', true),
  ],
  requestExample: { text: 'Pediu proposta para o plano empresarial.' },
  responseExample: {
    ...googleLead,
    notes: '[01/10/2026, 09:12] Primeiro contato por WhatsApp.\n[02/10/2026, 14:30] Pediu proposta para o plano empresarial.',
  },
  errors: [
    { status: 400, code: 'invalid_request', when: '`id` inválido, `text` ausente, vazio ou com mais de 2.000 caracteres, ou campo desconhecido no corpo.' },
    LEAD_NOT_FOUND,
    { status: 422, code: 'unprocessable', when: 'As anotações do lead já atingiram o limite de 20.000 caracteres e esta nota não cabe.' },
  ],
}

const setScore: ApiEndpointDoc = {
  id: 'leads-set-score',
  method: 'POST',
  path: '/leads/:id/score',
  scope: 'leads:write',
  rateClass: 'write',
  idempotency: 'optional',
  summary: 'Ajusta o score do lead: define um valor, aumenta ou diminui (sempre entre 0 e 100)',
  description:
    'Com `operation` `set`, `delta` é o novo score; com `increment` ou `decrement`, é a quantidade somada ou subtraída (lead sem score parte de 50). O resultado sempre fica entre 0 e 100. A operação é atômica: dois ajustes simultâneos não se perdem. Atenção: o DizPara recalcula o score sozinho quando você altera dados que pesam na pontuação (e-mail, telefone, site, avaliação, categoria, tags, endereço, cidade, estado ou nome). O ajuste feito aqui **não se perde**: ele é guardado como uma diferença somada ao cálculo automático, então o score definido pela API acompanha o novo cálculo (por exemplo, preencher o e-mail do lead muda o resultado final) em vez de ficar fixo. Essa diferença é limitada a ±50 pontos em relação ao cálculo automático: um `set` que exija mais que isso vale na hora, mas é reduzido a esse limite no próximo sinal de engajamento (abertura de e-mail, resposta no WhatsApp). Ajustes de score não geram webhook. Em `increment`/`decrement`, use `Idempotency-Key` para uma repetição não somar duas vezes.',
  successStatus: 200,
  params: [
    LEAD_ID_PARAM,
    idempotencyHeader('sem aplicar o ajuste de novo'),
    bodyParam('operation', 'string', 'O que fazer: `set` (define o score), `increment` (soma) ou `decrement` (subtrai).', true),
    bodyParam('delta', 'integer', 'Número inteiro de 0 a 100. Em `set` é o novo score; em `increment`/`decrement` é a quantidade.', true),
  ],
  requestExample: { operation: 'increment', delta: 10 },
  responseExample: { ...googleLead, lead_score: 82 },
  errors: [
    { status: 400, code: 'invalid_request', when: '`id` inválido, `operation` diferente de `set`/`increment`/`decrement`, `delta` ausente, fracionado ou fora de 0 a 100, ou campo desconhecido no corpo.' },
    LEAD_NOT_FOUND,
  ],
}

const addTags: ApiEndpointDoc = {
  id: 'leads-add-tags',
  method: 'POST',
  path: '/leads/:id/tags',
  scope: 'leads:write',
  rateClass: 'write',
  idempotency: 'none',
  summary: 'Adiciona uma tag ({ "tag": "..." }) ou várias ({ "tags": [...] }) ao lead',
  description:
    'Adiciona só as tags que o lead ainda não tem, sem mexer nas outras. A comparação ignora maiúsculas e minúsculas: `VIP` não entra se já existe `vip`. Envie `tag` ou `tags` (ou os dois, que se somam). Cada tag realmente nova dispara a automação "tag adicionada" e gera um webhook `lead.updated` próprio (3 tags novas = 3 eventos, e cada um mostra o lead só até aquela tag; o último traz a lista completa); repetir a chamada é seguro, pois tags que já existem são ignoradas. Devolve o lead atualizado.',
  successStatus: 200,
  params: [
    LEAD_ID_PARAM,
    bodyParam('tag', 'string', 'Uma tag (1 a 50 caracteres, sem vírgula). Obrigatório enviar `tag` ou `tags`.'),
    bodyParam('tags', 'string[]', 'De 1 a 20 tags por chamada (cada uma com 1 a 50 caracteres, sem vírgula).'),
  ],
  requestExample: { tags: ['vip', 'proposta-enviada'] },
  responseExample: { ...googleLead, tags: ['dentista', 'recife', 'vip', 'proposta-enviada'] },
  errors: [
    { status: 400, code: 'invalid_request', when: '`id` inválido, nem `tag` nem `tags` enviados, tag vazia, com mais de 50 caracteres ou com vírgula, mais de 20 tags na chamada, ou campo desconhecido.' },
    LEAD_NOT_FOUND,
    { status: 422, code: 'unprocessable', when: 'O lead passaria de 50 tags com as novas.' },
  ],
}

const replaceTags: ApiEndpointDoc = {
  id: 'leads-replace-tags',
  method: 'PUT',
  path: '/leads/:id/tags',
  scope: 'leads:write',
  rateClass: 'write',
  idempotency: 'none',
  summary: 'Substitui TODAS as tags do lead pela lista enviada ({ "tags": [...] })',
  description:
    'Deixa o lead com exatamente as tags da lista: remove as que sobram e adiciona as que faltam; `[]` limpa todas. A comparação para decidir o que sai e o que entra é exata, então trocar `vip` por `VIP` remove uma e adiciona a outra. Duplicatas na lista (ignorando maiúsculas) são unificadas. Só as tags realmente novas disparam a automação "tag adicionada". O webhook `lead.updated` sai uma vez para cada tag removida ou adicionada (remover 3 e adicionar 1 gera 4 eventos). Devolve o lead atualizado.',
  successStatus: 200,
  params: [
    LEAD_ID_PARAM,
    bodyParam('tags', 'string[]', 'Lista final de tags (até 50; cada uma com 1 a 50 caracteres, sem vírgula). Lista vazia remove todas as tags.', true),
  ],
  requestExample: { tags: ['dentista', 'cliente-ativo'] },
  responseExample: { ...googleLead, tags: ['dentista', 'cliente-ativo'] },
  errors: [
    { status: 400, code: 'invalid_request', when: '`id` inválido, `tags` ausente ou que não é lista, mais de 50 tags, tag vazia, longa demais ou com vírgula, ou campo desconhecido.' },
    LEAD_NOT_FOUND,
  ],
}

const removeTag: ApiEndpointDoc = {
  id: 'leads-remove-tag',
  method: 'DELETE',
  path: '/leads/:id/tags/:tag',
  scope: 'leads:write',
  rateClass: 'write',
  idempotency: 'none',
  summary: 'Remove uma tag do lead',
  description:
    'Remove a tag do lead e devolve o lead atualizado. Procura primeiro a grafia exata e, se não achar, ignora a diferença de maiúsculas e minúsculas. Tag com espaço ou acento precisa ir codificada na URL (ex.: `cliente%20vip`). Tags que contêm `/` ou `\\` não cabem na URL; para elas use PUT /leads/:id/tags.',
  successStatus: 200,
  params: [
    LEAD_ID_PARAM,
    { name: 'tag', in: 'path', type: 'string', required: true, description: 'A tag a remover, codificada para URL (até 50 caracteres), ex.: `recife`.' },
  ],
  responseExample: { ...googleLead, tags: ['dentista'] },
  errors: [
    { status: 400, code: 'invalid_request', when: '`id` inválido ou `tag` com mais de 50 caracteres, vazia, ou com `/` ou `\\`.' },
    { status: 404, code: 'not_found', when: 'Lead não encontrado (inexistente, de outra organização, anonimizado ou em triagem do Radar) ou o lead não tem essa tag.' },
  ],
}

const moveStage: ApiEndpointDoc = {
  id: 'leads-move-stage',
  method: 'PUT',
  path: '/leads/:id/stage',
  scope: 'pipeline:write',
  rateClass: 'write',
  idempotency: 'none',
  summary: 'Move o lead para outra etapa do funil ({ "status": "..." }), como arrastar no Kanban',
  description:
    'Move o lead para a etapa informada, igual a arrastar o card no Kanban. Exige o escopo `pipeline:write` (e não `leads:write`). Dispara a automação "lead mudou de etapa" e o webhook `lead.status_changed`. Se o lead já está na etapa, responde 200 sem alterar nada e sem disparar eventos. Se outra pessoa (ou outra chamada) mover o mesmo lead no mesmo instante, a sua requisição responde 409 em vez de sobrescrever em silêncio: consulte o lead e tente de novo.',
  successStatus: 200,
  params: [
    LEAD_ID_PARAM,
    bodyParam(
      'status',
      'string',
      'Etapa de destino: `novo`, `em_contato`, `qualificado`, `descartado`, `vendido` (só se a coluna Vendido estiver ativa no Kanban) ou o código de uma etapa personalizada ativa da organização (veja GET /pipeline/stages).',
      true,
    ),
  ],
  requestExample: { status: 'qualificado' },
  responseExample: { ...googleLead, status: 'qualificado' },
  errors: [
    { status: 400, code: 'invalid_request', when: '`id` inválido, `status` ausente ou fora do formato, etapa que não existe (ou está desativada) na organização, ou campo desconhecido.' },
    LEAD_NOT_FOUND,
    { status: 409, code: 'conflict', when: 'O lead mudou de etapa enquanto a requisição era processada. Consulte o lead e repita.' },
  ],
}

export const leadsDoc: ApiResourceDoc = {
  id: 'leads',
  title: 'Leads',
  description:
    'Leads são as empresas e contatos da sua base. Estas rotas listam, leem, criam, editam e excluem leads e fazem as ações do dia a dia: anotar, ajustar o score, mexer em tags e mover de etapa do funil. Tudo segue as mesmas regras e limites da tela de Leads: criar lead ocupa espaço na base do plano, e leads anonimizados por LGPD ou ainda em triagem no Radar não aparecem pela API.',
  endpoints: [listLeads, getLead, createLead, updateLead, deleteLead, addNote, setScore, addTags, replaceTags, removeTag, moveStage],
}
