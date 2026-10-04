// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { API_EVENT_LABELS, apiEventDetail, apiEventLabel, isViaApi } from '../activityEventLabels'

// Paridade backend -> tela: todo evento `api_*` que o backend grava tem rótulo no Histórico de
// Atividades. A VERDADE é o código: `ctx.audit({ action })` das rotas (o gateway prefixa `api_`) e
// `log_org_event(..., 'api_token_*' | 'api_webhook_*')` das migrations de tokens/webhooks.

const ROUTES_DIR = new URL('../../../../../../supabase/functions/_shared/api/routes/', import.meta.url)
const MIGRATIONS_DIR = new URL('../../../../../../supabase/migrations/', import.meta.url)

function routeActions(): string[] {
  const found = new Set<string>()
  for (const file of readdirSync(ROUTES_DIR)) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts') || file.includes('test-helpers')) continue
    const text = readFileSync(new URL(file, ROUTES_DIR), 'utf-8')
    for (const match of text.matchAll(/action:\s*'([a-z_]+)'/g)) found.add(`api_${match[1]}`)
  }
  return [...found].sort()
}

function sqlEvents(): string[] {
  const found = new Set<string>()
  for (const file of readdirSync(MIGRATIONS_DIR)) {
    if (!/^(56[5-9]|57\d|58\d)_/.test(file)) continue
    const text = readFileSync(new URL(file, MIGRATIONS_DIR), 'utf-8')
    // só o 3º argumento de log_org_event (p_event_type) -- `'api_webhook_endpoints'` também aparece como nome de tabela
    for (const match of text.matchAll(/log_org_event\(\s*[^,]+,\s*[^,]+,\s*'(api_(?:token|webhook)_[a-z_]+)'/g)) found.add(match[1])
  }
  return [...found].sort()
}

describe('rótulos dos eventos api_* no Histórico de Atividades', () => {
  it('toda ação auditada pelas rotas da API tem rótulo', () => {
    const actions = routeActions()
    expect(actions.length).toBeGreaterThan(20)
    expect(actions.filter((type) => !(type in API_EVENT_LABELS))).toEqual([])
  })

  it('todo evento de token/webhook gravado pelas RPCs tem rótulo', () => {
    const events = sqlEvents()
    expect(events).toContain('api_token_created')
    expect(events.filter((type) => !(type in API_EVENT_LABELS))).toEqual([])
  })

  it('não existe rótulo órfão (de um evento que o backend não grava mais)', () => {
    const real = new Set([...routeActions(), ...sqlEvents()])
    expect(Object.keys(API_EVENT_LABELS).filter((type) => !real.has(type))).toEqual([])
  })

  it('tipo api_* novo ainda sem rótulo vira texto legível, nunca o nome cru; não-api devolve null', () => {
    expect(apiEventLabel('api_lead_created')).toBe('Lead criado pela API')
    expect(apiEventLabel('api_coisa_nova_futura')).toBe('coisa nova futura (API)')
    expect(apiEventLabel('campaign_sent')).toBeNull()
  })

  it('isViaApi só é verdadeiro para metadata.via = "api"', () => {
    expect(isViaApi({ via: 'api' })).toBe(true)
    expect(isViaApi({})).toBe(false)
    expect(isViaApi(null)).toBe(false)
  })

  it('detalhe curto com os metadados reais e vazio sem eles', () => {
    expect(apiEventDetail('api_campaign_dispatched', { channel: 'whatsapp', previous_status: 'rascunho' })).toBe('whatsapp · estava rascunho')
    expect(apiEventDetail('api_group_member_added', { lead_ids: ['a', 'b'] })).toBe('2 lead(s)')
    expect(apiEventDetail('api_token_created', { token_prefix: 'dzp_live_ab12cd34' })).toBe('Token dzp_live_ab12cd34…')
    expect(apiEventDetail('api_webhook_registered', { host: 'n8n.exemplo.com' })).toBe('n8n.exemplo.com')
    expect(apiEventDetail('api_lead_created', {})).toBe('')
  })
})
