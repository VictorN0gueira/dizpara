// Eventos de webhook de saída. Espelho de `api_webhook_event_types()` (migration
// 568) e de WEBHOOK_EVENTS no gateway -- teste de paridade em
// __tests__/parity.test.ts. Os exemplos de `data` seguem o que os emissores
// (migration 572 e submit-capture-form) realmente enfileiram; o lead usa o mesmo
// objeto público de GET /leads (api_lead_payload), aqui encurtado.

export interface ApiWebhookEventDef {
  readonly id: string
  readonly label: string
  readonly description: string
  /** Conteúdo do campo `data` do envelope, só com os campos mais úteis. */
  readonly exampleData: Readonly<Record<string, unknown>>
}

const LEAD_EXAMPLE = {
  id: '3f2a1c9e-7b64-4d0a-9a3e-0c5d1e8b2f47',
  name: 'Clínica Sorriso Pleno',
  email: 'contato@sorrisopleno.com.br',
  phone: '+5581999990000',
  city: 'Recife',
  state: 'PE',
  source: 'google_maps',
  status: 'new',
  tags: ['odontologia'],
  lead_score: 62,
  created_at: '2026-10-02T14:03:11.482Z',
}

export const API_WEBHOOK_EVENT_DEFS: readonly ApiWebhookEventDef[] = [
  {
    id: 'lead.created',
    label: 'Lead criado',
    description: 'Um lead novo entrou na base, de qualquer origem (busca, formulário, importação, API ou criação manual).',
    exampleData: { lead: LEAD_EXAMPLE },
  },
  {
    id: 'lead.updated',
    label: 'Lead atualizado',
    description: 'Dados de contato, tags, notas ou campos personalizados mudaram. `changed_fields` lista o que foi alterado.',
    exampleData: { lead: LEAD_EXAMPLE, changed_fields: ['email', 'tags'] },
  },
  {
    id: 'lead.status_changed',
    label: 'Lead mudou de etapa',
    description: 'O lead foi movido para outra etapa do funil. Traz a etapa anterior e a nova.',
    exampleData: { lead: LEAD_EXAMPLE, previous_status: 'new', status: 'contacted' },
  },
  {
    id: 'message.received',
    label: 'Mensagem recebida',
    description: 'Um lead respondeu pelo WhatsApp. Inclui o texto, a mídia (se houver) e o lead associado.',
    exampleData: {
      message: {
        id: 'b7d2f1c4-52a0-4a8e-8c1f-9d3e6a7b0c12',
        lead_id: LEAD_EXAMPLE.id,
        phone: '+5581999990000',
        body: 'Olá! Pode me mandar mais informações?',
        media_type: null,
        received_at: '2026-10-02T14:10:45.000Z',
      },
      lead: { id: LEAD_EXAMPLE.id, name: LEAD_EXAMPLE.name, status: 'contacted' },
    },
  },
  {
    id: 'campaign.completed',
    label: 'Campanha concluída',
    description: 'Uma campanha terminou o envio. Traz os totais de enviados, falhas, aberturas e cliques.',
    exampleData: {
      campaign: {
        id: 'c91d0a3b-6e5f-4f6a-8d21-4b7a9e0f1c33',
        name: 'Reativação outubro',
        channel: 'whatsapp',
        status: 'completed',
        total_recipients: 120,
        sent_count: 117,
        failed_count: 3,
        completed_at: '2026-10-02T16:45:00.000Z',
      },
    },
  },
  {
    id: 'form.submitted',
    label: 'Formulário enviado',
    description: 'Alguém enviou um formulário de captura. Traz o formulário, o lead e as respostas.',
    exampleData: {
      form: { id: 'a14e6b2d-0c3f-4b8a-9e71-5d2c8f0a6b19', title: 'Peça um orçamento', slug: 'orcamento' },
      lead: { id: LEAD_EXAMPLE.id, name: LEAD_EXAMPLE.name, email: LEAD_EXAMPLE.email, phone: LEAD_EXAMPLE.phone },
      lead_created: true,
      answers: { empresa: 'Clínica Sorriso Pleno', interesse: 'Implantes' },
      consent_given: true,
    },
  },
]

export const API_WEBHOOK_EVENT_IDS: readonly string[] = API_WEBHOOK_EVENT_DEFS.map((e) => e.id)

const EVENT_BY_ID: ReadonlyMap<string, ApiWebhookEventDef> = new Map(API_WEBHOOK_EVENT_DEFS.map((e) => [e.id, e]))

/** Evento de teste (botão "Enviar teste"): fora do catálogo de assinatura, mas aparece nas entregas. */
export const PING_EVENT_ID = 'webhook.ping'

export function eventLabel(id: string): string {
  if (id === PING_EVENT_ID) return 'Teste (ping)'
  return EVENT_BY_ID.get(id)?.label ?? id
}

/** Envelope completo de exemplo, como o endpoint do cliente recebe no POST. */
export function buildEnvelopeExample(event: ApiWebhookEventDef): Record<string, unknown> {
  return {
    id: 'evt_9f8e7d6c5b4a39281706f5e4d3c2b1a0',
    api_version: 'v1',
    event: event.id,
    created_at: '2026-10-02T14:03:12.100Z',
    organization_id: '7c1e4a2b-9d3f-4e58-b0a6-2f8d5c1e9a40',
    data: event.exampleData,
  }
}
