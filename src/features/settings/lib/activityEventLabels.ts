// Rótulos do Histórico de Atividades para os eventos gravados pela API pública (`api_*`) e pelas
// RPCs de tokens/webhooks. A VERDADE é o backend: o gateway grava `api_${ação}` em
// `supabase/functions/_shared/api/effects.ts` (ações de `routes/*.ts`) e as RPCs das migrations
// 567/569/580 gravam api_token_* / api_webhook_*. Sem o rótulo, o evento aparecia com o nome cru
// ("api_lead_created") e sumia dos filtros por categoria (o teste confere que nenhum fica de fora).

export const API_EVENT_LABELS: Readonly<Record<string, string>> = {
  // leads
  api_lead_created: 'Lead criado pela API',
  api_lead_updated: 'Lead alterado pela API',
  api_lead_deleted: 'Lead excluído pela API',
  api_lead_note_added: 'Nota adicionada pela API',
  api_lead_score_changed: 'Score alterado pela API',
  api_lead_tag_added: 'Tag adicionada pela API',
  api_lead_tags_replaced: 'Tags substituídas pela API',
  api_lead_tag_removed: 'Tag removida pela API',
  api_lead_stage_changed: 'Etapa alterada pela API',
  api_lead_search_executed: 'Busca de leads pela API',
  // tags
  api_tag_created: 'Tag criada pela API',
  api_tag_deleted: 'Tag excluída pela API',
  // grupos
  api_group_created: 'Grupo criado pela API',
  api_group_updated: 'Grupo alterado pela API',
  api_group_deleted: 'Grupo excluído pela API',
  api_group_member_added: 'Leads adicionados a grupo pela API',
  api_group_member_removed: 'Lead removido de grupo pela API',
  // listas inteligentes
  api_smart_list_created: 'Lista inteligente criada pela API',
  api_smart_list_updated: 'Lista inteligente alterada pela API',
  api_smart_list_deleted: 'Lista inteligente excluída pela API',
  // automações (gatilho clássico)
  api_automation_created: 'Automação criada pela API',
  api_automation_updated: 'Automação alterada pela API',
  api_automation_deleted: 'Automação excluída pela API',
  // formulários
  api_form_created: 'Formulário criado pela API',
  api_form_updated: 'Formulário alterado pela API',
  api_form_deleted: 'Formulário excluído pela API',
  api_form_submitted: 'Formulário preenchido pela API',
  // campanhas
  api_campaign_created: 'Campanha criada pela API',
  api_campaign_dispatched: 'Campanha disparada pela API',
  api_campaign_paused: 'Campanha pausada pela API',
  api_campaign_resumed: 'Campanha retomada pela API',
  api_campaign_restarted: 'Campanha reiniciada pela API',
  // tokens e webhooks (também gravados por ações feitas na tela)
  api_token_created: 'Token de API criado',
  api_token_revoked: 'Token de API revogado',
  api_webhook_registered: 'Webhook registrado',
  api_webhook_updated: 'Webhook alterado',
  api_webhook_secret_rotated: 'Segredo do webhook girado',
  api_webhook_deleted: 'Webhook excluído',
  api_webhook_auto_disabled: 'Webhook desativado automaticamente',
}

/** Rótulo de um evento `api_*`; um tipo novo ainda sem rótulo vira "<ação> (API)" em vez do nome cru. Null se não for `api_*`. */
export function apiEventLabel(eventType: string): string | null {
  if (!eventType.startsWith('api_')) return null
  const known = API_EVENT_LABELS[eventType]
  if (known) return known
  return `${eventType.slice(4).replace(/_/g, ' ')} (API)`
}

/** Eventos feitos por token entram no log com `metadata.via = 'api'`. */
export function isViaApi(metadata: Record<string, unknown> | null | undefined): boolean {
  return metadata?.via === 'api'
}

/** Detalhe curto (texto) de um evento `api_*`, a partir dos metadados que o backend grava. */
export function apiEventDetail(eventType: string, metadata: Record<string, unknown>): string {
  const m = metadata ?? {}
  switch (eventType) {
    case 'api_lead_search_executed': {
      const parts = [m.location, m.quota_consumed != null ? `${m.quota_consumed} da cota de captura` : m.requested != null ? `${m.requested} pedidos` : null]
      return parts.filter((p) => typeof p === 'string' && p !== '').join(' · ')
    }
    case 'api_campaign_dispatched':
      return [m.channel, m.previous_status ? `estava ${m.previous_status}` : null].filter(Boolean).join(' · ')
    case 'api_campaign_restarted':
      return m.reset_recipients != null ? `${m.reset_recipients} destinatário(s) voltaram a pendente` : ''
    case 'api_group_member_added':
      return Array.isArray(m.lead_ids) ? `${m.lead_ids.length} lead(s)` : ''
    case 'api_token_created':
    case 'api_token_revoked':
      return typeof m.token_prefix === 'string' ? `Token ${m.token_prefix}…` : ''
    case 'api_webhook_registered':
    case 'api_webhook_updated':
      return typeof m.host === 'string' ? m.host : ''
    default:
      return ''
  }
}
