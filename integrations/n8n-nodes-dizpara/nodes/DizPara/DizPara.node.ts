import type { IDataObject, IExecuteFunctions, INodeExecutionData, INodeProperties, INodeType, INodeTypeDescription } from 'n8n-workflow'
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow'
import { DizParaApiError, DizParaInputError, buildRequest, collectPages, idempotencyKey, type Page } from '../../lib/api'
import { dizParaRequest, readBaseUrl } from '../../lib/http'

// Nó DizPara: leads, busca no Google Maps e campanhas, sobre a API pública (docs/api/). Toda a montagem das requisições e as validações de
// entrada vivem em lib/api.ts (pura e testada); aqui só há a descrição da interface do N8N e o laço de execução.

const show = (resource: string, operations?: string[]) => ({
  show: { resource: [resource], ...(operations ? { operation: operations } : {}) },
})

const operationProp = (
  resource: string,
  options: Array<{ name: string; value: string; action: string; description: string }>,
  def: string,
): INodeProperties => ({
  displayName: 'Operação',
  name: 'operation',
  type: 'options',
  noDataExpression: true,
  displayOptions: show(resource),
  options,
  default: def,
})

function leadFieldOptions(forUpdate: boolean): INodeProperties[] {
  // No update, tags e notas SUBSTITUEM o valor inteiro (PATCH /leads/:id); o aviso evita apagar tags/notas de outras automações sem querer.
  const tagsNotesHint = forUpdate ? ' ATENÇÃO: substitui todo o valor atual.' : ''
  return [
    ...(forUpdate ? [{ displayName: 'Nome', name: 'name', type: 'string', default: '' } as INodeProperties] : []),
    { displayName: 'Atribuído a (ID do Usuário)', name: 'assigned_to', type: 'string', default: '' },
    { displayName: 'Cidade', name: 'city', type: 'string', default: '' },
    {
      displayName: 'Campos Personalizados (JSON)',
      name: 'custom_fields',
      type: 'string',
      default: '',
      placeholder: '{"origem":"n8n"}',
      description: 'Objeto JSON. Na atualização, faz merge com o que já existe',
    },
    { displayName: 'Categoria', name: 'category', type: 'string', default: '' },
    { displayName: 'CNPJ', name: 'cnpj', type: 'string', default: '' },
    { displayName: 'E-mail', name: 'email', type: 'string', default: '' },
    { displayName: 'Endereço', name: 'address', type: 'string', default: '' },
    { displayName: 'Estado (UF)', name: 'state', type: 'string', default: '' },
    { displayName: 'Etapa do Funil', name: 'status', type: 'string', default: '', placeholder: 'novo' },
    ...(forUpdate ? [{ displayName: 'Favorito', name: 'is_favorite', type: 'boolean', default: true } as INodeProperties] : []),
    { displayName: 'Nota (Avaliação)', name: 'rating', type: 'string', default: '', placeholder: '4.5' },
    { displayName: 'Notas', name: 'notes', type: 'string', default: '', description: `Texto livre.${tagsNotesHint}` },
    { displayName: 'Tags', name: 'tags', type: 'string', default: '', placeholder: 'vip, olinda', description: `Separe por vírgula.${tagsNotesHint}` },
    { displayName: 'Telefone', name: 'phone', type: 'string', default: '' },
    { displayName: 'Site', name: 'website', type: 'string', default: '' },
  ]
}

const properties: INodeProperties[] = [
  {
    displayName: 'Recurso',
    name: 'resource',
    type: 'options',
    noDataExpression: true,
    options: [
      { name: 'Conta', value: 'account' },
      { name: 'Lead', value: 'lead' },
      { name: 'Busca de Leads (Google Maps)', value: 'leadSearch' },
      { name: 'Campanha', value: 'campaign' },
    ],
    default: 'lead',
  },

  operationProp('account', [{ name: 'Ver Dados da Conta', value: 'get', action: 'Ver dados da conta', description: 'Organização, cotas restantes e limites de uso do token' }], 'get'),
  operationProp(
    'lead',
    [
      { name: 'Adicionar Tags', value: 'addTags', action: 'Adicionar tags a um lead', description: 'Acrescenta tags sem apagar as existentes' },
      { name: 'Atualizar', value: 'update', action: 'Atualizar um lead', description: 'Muda só os campos preenchidos. Atenção: Tags e Notas SUBSTITUEM o valor inteiro (para acrescentar tags use "Adicionar Tags")' },
      { name: 'Buscar', value: 'get', action: 'Buscar um lead', description: 'Detalhe de um lead pelo ID' },
      { name: 'Buscar Todos', value: 'getAll', action: 'Buscar todos os leads', description: 'Lista com filtros. Exige a permissão de exportar leads' },
      { name: 'Criar', value: 'create', action: 'Criar um lead', description: 'Ocupa uma vaga na base de leads do plano' },
      { name: 'Excluir', value: 'delete', action: 'Excluir um lead', description: 'Remove definitivamente e devolve a vaga' },
      { name: 'Mover de Etapa', value: 'moveStage', action: 'Mover um lead de etapa', description: 'Como arrastar no Kanban' },
    ],
    'getAll',
  ),
  operationProp(
    'leadSearch',
    [{ name: 'Buscar no Google Maps', value: 'search', action: 'Buscar leads no Google Maps', description: 'Salva os resultados na base e GASTA a cota mensal de captura' }],
    'search',
  ),
  operationProp(
    'campaign',
    [
      { name: 'Buscar Todas', value: 'getAll', action: 'Buscar todas as campanhas', description: 'Lista as campanhas, com filtros' },
      { name: 'Disparar', value: 'dispatch', action: 'Disparar uma campanha', description: 'Dispara uma campanha em rascunho e GASTA 1 vaga da cota de campanhas' },
      { name: 'Pausar', value: 'pause', action: 'Pausar uma campanha', description: 'Pausa uma campanha em envio ou agendada' },
      { name: 'Retomar', value: 'resume', action: 'Retomar uma campanha', description: 'Retoma uma campanha pausada de onde parou' },
    ],
    'getAll',
  ),

  // ── identificadores ──────────────────────────────────────────────────────────────────────────────────────────────────────
  {
    displayName: 'ID do Lead',
    name: 'leadId',
    type: 'string',
    required: true,
    default: '',
    displayOptions: show('lead', ['get', 'delete', 'update', 'moveStage', 'addTags']),
  },
  {
    displayName: 'ID da Campanha',
    name: 'campaignId',
    type: 'string',
    required: true,
    default: '',
    displayOptions: show('campaign', ['dispatch', 'pause', 'resume']),
  },

  // ── lead: criar / atualizar ──────────────────────────────────────────────────────────────────────────────────────────────
  { displayName: 'Nome', name: 'name', type: 'string', required: true, default: '', displayOptions: show('lead', ['create']) },
  {
    displayName: 'Campos Adicionais',
    name: 'createFields',
    type: 'collection',
    placeholder: 'Adicionar campo',
    default: {},
    displayOptions: show('lead', ['create']),
    options: leadFieldOptions(false),
  },
  {
    displayName: 'Campos para Atualizar',
    name: 'updateFields',
    type: 'collection',
    placeholder: 'Adicionar campo',
    default: {},
    displayOptions: show('lead', ['update']),
    options: leadFieldOptions(true),
  },
  {
    displayName: 'Etapa do Funil',
    name: 'stage',
    type: 'string',
    required: true,
    default: '',
    placeholder: 'qualificado',
    description: 'novo, em_contato, qualificado, descartado, vendido ou o código de uma etapa personalizada',
    displayOptions: show('lead', ['moveStage']),
  },
  {
    displayName: 'Tags',
    name: 'tags',
    type: 'string',
    required: true,
    default: '',
    placeholder: 'vip, olinda',
    description: 'Separe por vírgula',
    displayOptions: show('lead', ['addTags']),
  },

  // ── listagens ────────────────────────────────────────────────────────────────────────────────────────────────────────────
  {
    displayName: 'Filtros',
    name: 'filters',
    type: 'collection',
    placeholder: 'Adicionar filtro',
    default: {},
    displayOptions: show('lead', ['getAll']),
    options: [
      { displayName: 'Atribuído a (ID do Usuário)', name: 'assigned_to', type: 'string', default: '' },
      { displayName: 'Criado Antes de', name: 'created_before', type: 'string', default: '', placeholder: '2026-10-31T23:59:59Z' },
      { displayName: 'Criado Depois de', name: 'created_after', type: 'string', default: '', placeholder: '2026-10-01T00:00:00Z' },
      { displayName: 'Etapa do Funil', name: 'status', type: 'string', default: '', placeholder: 'novo' },
      { displayName: 'Favorito', name: 'is_favorite', type: 'boolean', default: true },
      { displayName: 'Origem', name: 'source', type: 'string', default: '', placeholder: 'google_maps' },
      { displayName: 'Tag', name: 'tag', type: 'string', default: '' },
      { displayName: 'Texto (Nome, E-mail…)', name: 'q', type: 'string', default: '' },
      { displayName: 'WhatsApp Válido', name: 'whatsapp_valid', type: 'boolean', default: true },
    ],
  },
  {
    displayName: 'Filtros',
    name: 'campaignFilters',
    type: 'collection',
    placeholder: 'Adicionar filtro',
    default: {},
    displayOptions: show('campaign', ['getAll']),
    options: [
      { displayName: 'Canal', name: 'channel', type: 'string', default: '', placeholder: 'whatsapp' },
      { displayName: 'Status', name: 'status', type: 'string', default: '' },
      { displayName: 'Tipo', name: 'campaign_type', type: 'string', default: '' },
    ],
  },
  {
    displayName: 'Retornar Todos',
    name: 'returnAll',
    type: 'boolean',
    default: false,
    description: 'Whether to percorrer todas as páginas. Cuidado com bases grandes: use filtros',
    displayOptions: { show: { resource: ['lead', 'campaign'], operation: ['getAll'] } },
  },
  {
    displayName: 'Limite',
    name: 'limit',
    type: 'number',
    typeOptions: { minValue: 1 },
    default: 50,
    description: 'Máximo de resultados a devolver',
    displayOptions: { show: { resource: ['lead', 'campaign'], operation: ['getAll'], returnAll: [false] } },
  },

  // ── busca no Google Maps ─────────────────────────────────────────────────────────────────────────────────────────────────
  {
    displayName: 'O que Buscar',
    name: 'query',
    type: 'string',
    required: true,
    default: '',
    placeholder: 'Dentista',
    description: 'Para vários nichos, separe por vírgula (até 10)',
    displayOptions: show('leadSearch', ['search']),
  },
  {
    displayName: 'Onde Buscar',
    name: 'location',
    type: 'string',
    required: true,
    default: '',
    placeholder: 'Recife - PE',
    description: 'Vários locais separados por vírgula (até 10)',
    displayOptions: show('leadSearch', ['search']),
  },
  {
    displayName: 'Máximo de Resultados',
    name: 'maxResults',
    type: 'number',
    typeOptions: { minValue: 1, maxValue: 500 },
    default: 20,
    description: 'É também o teto de cota que a busca pode gastar. Resultados duplicados também contam',
    displayOptions: show('leadSearch', ['search']),
  },

  // ── avançado ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
  {
    displayName: 'Opções',
    name: 'additionalOptions',
    type: 'collection',
    placeholder: 'Adicionar opção',
    default: {},
    displayOptions: { show: { resource: ['leadSearch', 'campaign', 'lead'], operation: ['search', 'dispatch', 'create'] } },
    options: [
      {
        displayName: 'Idempotency-Key',
        name: 'idempotencyKey',
        type: 'string',
        default: '',
        description:
          'Avançado. Por padrão o nó gera uma chave ESTÁVEL por execução e item, então um retry do N8N NÃO cobra a cota de novo. Só informe a sua se precisar controlar isso.',
      },
    ],
  },
]

/** Lê do nó só os parâmetros da operação (os outros nem existem na tela). */
function readParams(ctx: IExecuteFunctions, resource: string, operation: string, i: number): Record<string, unknown> {
  const get = (name: string, fallback?: unknown) => ctx.getNodeParameter(name, i, fallback)
  switch (`${resource}.${operation}`) {
    case 'lead.getAll':
      return { filters: get('filters', {}) }
    case 'lead.get':
    case 'lead.delete':
      return { leadId: get('leadId') }
    case 'lead.create':
      return { name: get('name'), fields: get('createFields', {}) }
    case 'lead.update':
      return { leadId: get('leadId'), fields: get('updateFields', {}) }
    case 'lead.moveStage':
      return { leadId: get('leadId'), status: get('stage') }
    case 'lead.addTags':
      return { leadId: get('leadId'), tags: get('tags') }
    case 'leadSearch.search':
      return { query: get('query'), location: get('location'), maxResults: get('maxResults', 20) }
    case 'campaign.getAll':
      return { filters: get('campaignFilters', {}) }
    case 'campaign.dispatch':
    case 'campaign.pause':
    case 'campaign.resume':
      return { campaignId: get('campaignId') }
    default:
      return {}
  }
}

export class DizPara implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'DizPara',
    name: 'dizPara',
    icon: 'file:dizpara.svg',
    group: ['transform'],
    version: 1,
    subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
    description: 'Leads, busca no Google Maps e campanhas do DizPara pela API pública',
    defaults: { name: 'DizPara' },
    inputs: [NodeConnectionTypes.Main],
    outputs: [NodeConnectionTypes.Main],
    credentials: [{ name: 'dizParaApi', required: true }],
    properties,
  }

  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    const items = this.getInputData()
    const out: INodeExecutionData[] = []
    const node = this.getNode()

    let baseUrl: string
    try {
      baseUrl = await readBaseUrl(this)
    } catch (e) {
      throw new NodeOperationError(node, e instanceof Error ? e.message : 'URL base inválida na credencial.')
    }

    for (let i = 0; i < items.length; i++) {
      try {
        const resource = this.getNodeParameter('resource', i) as string
        const operation = this.getNodeParameter('operation', i) as string
        const spec = buildRequest(resource, operation, readParams(this, resource, operation, i))

        // Rotas que gastam cota: chave ESTÁVEL por execução+item (o retry do N8N reenvia a mesma e a API não cobra de novo).
        const idemKey = spec.idempotent
          ? idempotencyKey({
              executionId: this.getExecutionId(),
              nodeId: node.id,
              itemIndex: i,
              // passada do nó na execução (Loop Over Items roda o mesmo nó várias vezes com itemIndex 0)
              runIndex: Number(this.evaluateExpression('{{ $runIndex }}', i)) || 0,
              operation: `${resource}.${operation}`,
              override: this.getNodeParameter('additionalOptions.idempotencyKey', i, '') as string,
            })
          : undefined

        if (spec.paginated) {
          const returnAll = this.getNodeParameter('returnAll', i, false) as boolean
          const limit = this.getNodeParameter('limit', i, 50) as number
          const fetchPage = async (cursor: string | undefined, pageSize: number): Promise<Page> => {
            const r = await dizParaRequest(this, baseUrl, spec, { qs: { limit: pageSize, ...(cursor ? { cursor } : {}) } })
            return {
              items: Array.isArray(r.data) ? r.data : [],
              hasMore: r.meta.has_more === true,
              nextCursor: typeof r.meta.next_cursor === 'string' ? r.meta.next_cursor : null,
            }
          }
          for (const row of await collectPages(fetchPage, { returnAll, limit })) out.push({ json: row as IDataObject, pairedItem: { item: i } })
          continue
        }

        const result = await dizParaRequest(this, baseUrl, spec, { idempotencyKey: idemKey })
        if (Array.isArray(result.data)) {
          for (const row of result.data) out.push({ json: row as IDataObject, pairedItem: { item: i } })
        } else if (result.data && typeof result.data === 'object') {
          // 202 "processing": a operação continua em segundo plano e a chave fica gravada — NÃO repita (README da API, Idempotência)
          out.push({ json: result.data as IDataObject, pairedItem: { item: i } })
        } else {
          out.push({ json: { success: true }, pairedItem: { item: i } })
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Erro desconhecido.'
        if (this.continueOnFail()) {
          out.push({ json: { error: message, code: error instanceof DizParaApiError ? error.code : undefined }, pairedItem: { item: i } })
          continue
        }
        if (error instanceof DizParaInputError || error instanceof DizParaApiError) {
          throw new NodeOperationError(node, message, {
            itemIndex: i,
            description: error instanceof DizParaApiError ? `Código: ${error.code}${error.status ? ` · HTTP ${error.status}` : ''}` : undefined,
          })
        }
        throw error
      }
    }
    return [out]
  }
}
