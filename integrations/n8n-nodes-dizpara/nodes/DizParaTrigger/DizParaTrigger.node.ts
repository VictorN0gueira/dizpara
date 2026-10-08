import type {
  IDataObject,
  IHookFunctions,
  INodeType,
  INodeTypeDescription,
  IWebhookFunctions,
  IWebhookResponseData,
} from 'n8n-workflow'
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow'
import { DizParaApiError, DizParaInputError, safeId } from '../../lib/api'
import { dizParaRequest, readBaseUrl } from '../../lib/http'
import { verifyDizParaSignature } from '../../lib/signature'

// Gatilho de webhooks do DizPara. Ao ATIVAR o workflow cria um endpoint na conta (POST /webhooks/endpoints), guarda o segredo whsec_ e o id
// nos dados estáticos do workflow (nunca em item de saída nem em log); ao DESATIVAR, apaga o endpoint. Cada entrega só passa se a assinatura
// X-DizPara-Signature conferir — a chave do HMAC é a string inteira whsec_…, por isso o nó HMAC genérico do N8N não serve (lib/signature.ts).
//
// "Escutar evento de teste" (URL /webhook-test/) usa um endpoint SEPARADO do de produção: sem isso, parar o teste apagaria o endpoint da
// produção e o teste trocaria a URL dele. Os dois ocupam uma vaga do plano enquanto existirem.

const RECENT_EVENT_IDS_MAX = 200
const NAME_MAX = 100

type Slot = 'live' | 'test'

interface EndpointRow {
  id: string
  url?: string
  events?: string[]
  status?: string
}

// "Escutar evento de teste" roda os ganchos em modo 'manual'; a URL com /webhook-test/ é a segunda pista (o caminho pode ser customizado
// no n8n, por isso o modo vem primeiro). Na dúvida entre os dois sinais, vale o de TESTE: errar para o lado do teste nunca apaga a produção.
const slotOf = (mode: string, webhookUrl: string | undefined): Slot => (mode === 'manual' || (webhookUrl ?? '').includes('/webhook-test/') ? 'test' : 'live')

/** Nome do endpoint cortado por CODE POINTS: cortar por unidades UTF-16 pode deixar um surrogate solto e a API recusa (400). */
const truncateName = (name: string): string => Array.from(name).slice(0, NAME_MAX).join('')

const sameSet = (a: readonly string[] = [], b: readonly string[] = []): boolean => a.length === b.length && a.every((x) => b.includes(x))

function staticOf(ctx: IHookFunctions): IDataObject {
  return ctx.getWorkflowStaticData('node')
}

function fail(ctx: IHookFunctions, error: unknown): never {
  if (error instanceof DizParaInputError || error instanceof DizParaApiError) {
    const hint =
      error instanceof DizParaApiError && (error.status === 400 || error.code === 'invalid_request')
        ? 'A URL do webhook do N8N precisa ser https e pública (não localhost nem IP interno). Em desenvolvimento, use um túnel (WEBHOOK_URL).'
        : error instanceof DizParaApiError && error.status === 403
          ? 'O token precisa do escopo webhooks:manage (e leads:read para eventos com dados de pessoas).'
          : undefined
    throw new NodeOperationError(ctx.getNode(), error.message, { description: hint })
  }
  throw error
}

export class DizParaTrigger implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'DizPara Trigger',
    name: 'dizParaTrigger',
    icon: 'file:dizpara.svg',
    group: ['trigger'],
    version: 1,
    subtitle: '={{$parameter["events"].join(", ")}}',
    description: 'Inicia o workflow quando algo acontece no DizPara (lead criado, mensagem recebida, campanha concluída…)',
    defaults: { name: 'DizPara Trigger' },
    inputs: [],
    outputs: [NodeConnectionTypes.Main],
    credentials: [{ name: 'dizParaApi', required: true }],
    webhooks: [{ name: 'default', httpMethod: 'POST', responseMode: 'onReceived', path: 'webhook' }],
    properties: [
      {
        displayName: 'Eventos',
        name: 'events',
        type: 'multiOptions',
        required: true,
        default: ['lead.created'],
        options: [
          { name: 'Campanha Concluída', value: 'campaign.completed', description: 'Uma campanha termina' },
          { name: 'Formulário Enviado', value: 'form.submitted', description: 'Alguém envia um formulário de captura' },
          { name: 'Lead Atualizado', value: 'lead.updated', description: 'Qualquer campo de um lead muda' },
          { name: 'Lead Criado', value: 'lead.created', description: 'Um lead entra na base (tela, API, importação ou automação)' },
          { name: 'Lead Mudou de Etapa', value: 'lead.status_changed', description: 'O status do funil de um lead muda' },
          { name: 'Mensagem Recebida', value: 'message.received', description: 'Chega uma mensagem de WhatsApp de um lead' },
        ],
        description: 'Eventos com dados de pessoas exigem que o token tenha o escopo leads:read',
      },
      {
        displayName: 'Ignorar Eventos Repetidos',
        name: 'ignoreRepeated',
        type: 'boolean',
        default: true,
        description:
          'Whether to descartar um evento cujo id já chegou (o DizPara entrega "pelo menos uma vez" e pode repetir). Desligue para que o "Reenviar" do DizPara reprocesse um evento que falhou no workflow.',
      },
    ],
  }

  webhookMethods = {
    default: {
      // O workflow já tem endpoint? Confere na conta (não só na memória do N8N): endpoint apagado à mão ou com eventos diferentes é refeito.
      async checkExists(this: IHookFunctions): Promise<boolean> {
        const url = this.getNodeWebhookUrl('default')
        if (!url) return false
        const slot = slotOf(this.getMode(), url)
        const data = staticOf(this)
        const storedId = data[`${slot}EndpointId`]
        if (typeof storedId !== 'string' || storedId === '') return false

        try {
          const endpointId = safeId(storedId, 'ID do endpoint')
          const baseUrl = await readBaseUrl(this)
          const list = await dizParaRequest(this, baseUrl, { method: 'GET', path: '/webhooks/endpoints' })
          const row = (Array.isArray(list.data) ? (list.data as EndpointRow[]) : []).find((e) => e.id === endpointId)
          if (!row) {
            delete data[`${slot}EndpointId`]
            delete data[`${slot}Secret`]
            return false
          }
          const events = this.getNodeParameter('events', []) as string[]
          if (row.url !== url || !sameSet(row.events, events) || row.status !== 'active') {
            await dizParaRequest(this, baseUrl, { method: 'PATCH', path: `/webhooks/endpoints/${endpointId}`, body: { url, events, status: 'active' } })
          }
          if (typeof data[`${slot}Secret`] !== 'string' || data[`${slot}Secret`] === '') {
            // Segredo perdido: o DizPara só o mostra uma vez, então a única saída é girar.
            const rotated = await dizParaRequest(this, baseUrl, { method: 'POST', path: `/webhooks/endpoints/${endpointId}/rotate-secret` })
            const secret = (rotated.data as { secret?: unknown } | null)?.secret
            if (typeof secret !== 'string' || !secret) throw new NodeOperationError(this.getNode(), 'O DizPara não devolveu o segredo novo.')
            data[`${slot}Secret`] = secret
          }
          return true
        } catch (error) {
          return fail(this, error)
        }
      },

      async create(this: IHookFunctions): Promise<boolean> {
        const url = this.getNodeWebhookUrl('default')
        if (!url) throw new NodeOperationError(this.getNode(), 'Não consegui descobrir a URL do webhook deste workflow.')
        const slot = slotOf(this.getMode(), url)
        const events = this.getNodeParameter('events', []) as string[]
        if (events.length === 0) throw new NodeOperationError(this.getNode(), 'Escolha pelo menos um evento.')

        try {
          const baseUrl = await readBaseUrl(this)
          const label = slot === 'test' ? 'teste' : 'produção'
          const name = truncateName(`n8n · ${this.getWorkflow().name ?? 'workflow'} (${label})`)
          const created = await dizParaRequest(this, baseUrl, { method: 'POST', path: '/webhooks/endpoints', body: { name, url, events } })
          const row = created.data as { id?: unknown; secret?: unknown } | null
          if (typeof row?.id !== 'string' || typeof row.secret !== 'string' || !row.secret) {
            throw new NodeOperationError(this.getNode(), 'O DizPara criou o endpoint, mas a resposta veio sem id ou segredo. Remova-o em API e Integrações → Webhooks e ative de novo.')
          }
          const data = staticOf(this)
          data[`${slot}EndpointId`] = row.id
          data[`${slot}Secret`] = row.secret
          return true
        } catch (error) {
          return fail(this, error)
        }
      },

      async delete(this: IHookFunctions): Promise<boolean> {
        // O slot vem do MODO do n8n (e da URL, se houver): sem nenhum dos dois sinais confiáveis o teardown de um teste jamais pode cair
        // no slot de produção — o pior erro aqui seria apagar o endpoint que está recebendo eventos de verdade.
        const slot = slotOf(this.getMode(), this.getNodeWebhookUrl('default'))
        const data = staticOf(this)
        const storedId = data[`${slot}EndpointId`]
        if (typeof storedId !== 'string' || storedId === '') return true

        try {
          const endpointId = safeId(storedId, 'ID do endpoint')
          const baseUrl = await readBaseUrl(this)
          await dizParaRequest(this, baseUrl, { method: 'DELETE', path: `/webhooks/endpoints/${endpointId}` })
        } catch (error) {
          // 404 = já foi apagado (à mão, ou pela tela): o objetivo é o mesmo. Qualquer outro erro mantém o id para tentar de novo.
          if (!(error instanceof DizParaApiError && error.status === 404)) return fail(this, error)
        }
        delete data[`${slot}EndpointId`]
        delete data[`${slot}Secret`]
        delete data[`${slot}Recent`]
        return true
      },
    },
  }

  async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
    const req = this.getRequestObject()
    const res = this.getResponseObject()
    const slot = slotOf(this.getMode(), this.getNodeWebhookUrl('default'))
    const data = this.getWorkflowStaticData('node')
    const secret = typeof data[`${slot}Secret`] === 'string' ? (data[`${slot}Secret`] as string) : undefined

    const rawBody = (req as unknown as { rawBody?: Buffer | string }).rawBody
    const header = this.getHeaderData()['x-dizpara-signature']
    const signature = Array.isArray(header) ? header[0] : header

    // Falha fechada: sem corpo bruto, sem segredo ou com assinatura que não confere, nada entra no workflow.
    const check = rawBody === undefined ? ({ ok: false, reason: 'missing_body' } as const) : verifyDizParaSignature(rawBody, signature, secret)
    if (!check.ok) {
      // O motivo (assinatura velha, não confere, sem segredo) NÃO volta ao chamador: dá pista a quem não tem a assinatura.
      res.status(401).json({ error: 'invalid_signature' })
      return { noWebhookResponse: true }
    }

    const body = this.getBodyData()
    // Entrega "pelo menos uma vez": o mesmo evento pode chegar de novo (retentativa, reenvio manual). O id do evento é estável.
    // O "Reenviar" do DizPara reusa o MESMO id: quem precisa reprocessar um evento que falhou desliga "Ignorar eventos repetidos".
    const ignoreRepeated = this.getNodeParameter('ignoreRepeated', true) as boolean
    const eventId = typeof body.id === 'string' ? body.id : undefined
    if (ignoreRepeated && eventId) {
      const recent = Array.isArray(data[`${slot}Recent`]) ? (data[`${slot}Recent`] as string[]) : []
      if (recent.includes(eventId)) return { webhookResponse: { duplicate: true } }
      data[`${slot}Recent`] = [...recent, eventId].slice(-RECENT_EVENT_IDS_MAX)
    }

    return { workflowData: [this.helpers.returnJsonArray(body)] }
  }
}
