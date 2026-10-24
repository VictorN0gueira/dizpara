import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PLAN_FEATURE_MATRIX } from '@/shared/lib/planFeatures'
import { API_RATE_LIMITS, API_TOKEN_LIMITS, API_WEBHOOK_ENDPOINT_LIMITS, PLAN_ORDER } from '../apiLimits'
import { API_SCOPE_IDS } from '../apiScopes'
import { API_WEBHOOK_EVENT_IDS } from '../apiWebhookEvents'

// Paridade banco <-> frontend. Os escopos, os eventos de webhook e os limites por
// plano existem DOS DOIS lados; como o CLAUDE.md documenta (error_kind, PermissionKey,
// preço duplicado em 6 lugares), espelho manual sem teste vira divergência silenciosa.
// Equivalente em Deno: supabase/functions/_shared/api/parity.test.ts.

/** Raiz do repo: sobe a partir do cwd até achar supabase/migrations (o vitest roda da raiz, mas isto não depende disso). */
function repoRoot(): string {
  let dir = process.cwd()
  for (let level = 0; level < 6; level++) {
    if (existsSync(join(dir, 'supabase', 'migrations'))) return dir
    dir = dirname(dir)
  }
  throw new Error('Raiz do repositório (supabase/migrations) não encontrada a partir de ' + process.cwd())
}

function readMigration(name: string): string {
  return readFileSync(join(repoRoot(), 'supabase', 'migrations', name), 'utf8')
}

/** Itens string do primeiro `ARRAY[...]` depois do ÚLTIMO CREATE OR REPLACE da função (não do REVOKE). */
function arrayLiteralItems(sql: string, fnName: string): string[] {
  const start = sql.lastIndexOf(`CREATE OR REPLACE FUNCTION public.${fnName}`)
  expect(start, `função ${fnName} não encontrada`).toBeGreaterThanOrEqual(0)
  const rest = sql.slice(start)
  const open = rest.indexOf('ARRAY[')
  const close = rest.indexOf(']', open)
  return Array.from(rest.slice(open + 'ARRAY['.length, close).matchAll(/'([^']+)'/g), (m) => m[1])
}

/**
 * A permissão (`can_access_...`) que o WHEN de um escopo exige dentro de
 * api_profile_can_scope, via api_profile_has_permission(p_role, p_permissions, '<permissão>').
 * `null` se o WHEN não usa api_profile_has_permission (ex.: `true` ou `p_role IN (...)`).
 */
function permissionForScope(fn: string, scope: string): string | null {
  const start = fn.indexOf(`WHEN '${scope}'`)
  expect(start, `escopo ${scope} sem regra em api_profile_can_scope`).toBeGreaterThanOrEqual(0)
  const lineEnd = fn.indexOf('\n', start)
  const line = fn.slice(start, lineEnd < 0 ? fn.length : lineEnd)
  const match = line.match(/api_profile_has_permission\(p_role,\s*p_permissions,\s*'([a-z_]+)'\)/)
  return match ? match[1] : null
}

/** `WHEN 'basico' THEN 1 WHEN 'inicial' THEN 2 ...` (em qualquer quebra de linha) -> valores por plano. */
function planValues(block: string): number[] {
  return PLAN_ORDER.map((plan) => {
    const match = new RegExp(`WHEN '${plan}'\\s+THEN\\s+(\\d+)`).exec(block)
    expect(match, `plano ${plan} ausente no bloco`).not.toBeNull()
    return Number(match![1])
  })
}

describe('paridade com o banco', () => {
  it('escopos: apiScopes.ts == api_token_allowed_scopes() (migration 631, a mais recente a tocar as 2 funções)', () => {
    const sql = readMigration('631_api_automations_scopes.sql')
    expect([...API_SCOPE_IDS].sort()).toEqual(arrayLiteralItems(sql, 'api_token_allowed_scopes()').sort())
  })

  it('escopos: não há id repetido no catálogo', () => {
    expect(new Set(API_SCOPE_IDS).size).toBe(API_SCOPE_IDS.length)
  })

  it('escopos: smartlists:write exige can_access_smart_lists e email:read exige can_access_connections (não herdam por suposição)', () => {
    // Cada escopo NOVO precisa do PRÓPRIO teste provando a permissão exata que ele
    // exige -- um teste genérico de "nenhum escopo cai no ELSE/false" passaria igual
    // se `email:read` estivesse mapeado pra `true` incondicional ou pra outra permissão.
    const sql = readMigration('631_api_automations_scopes.sql')
    const fn = sql.slice(sql.lastIndexOf('CREATE OR REPLACE FUNCTION public.api_profile_can_scope'))
    expect(permissionForScope(fn, 'smartlists:write')).toBe('can_access_smart_lists')
    expect(permissionForScope(fn, 'email:read')).toBe('can_access_connections')
  })

  it('escopos: analytics:read é liberado incondicionalmente (true), não herda permissão de outro escopo (/dashboard não tem PermissionRoute)', () => {
    // Mesma lógica do teste acima: sem este teste específico, `analytics:read` cair
    // em `true` incondicional (correto, igual a org:read/leads:read) ou numa
    // permissão qualquer passaria igual no teste genérico "nenhum escopo cai na
    // ELSE/false". `permissionForScope` só descarta a hipótese "exige uma
    // permissão `can_*`" -- o regex de `THEN\s+true` descarta a outra hipótese
    // possível pro valor `null` (`p_role IN (...)`, usada por tags:write/webhooks:manage).
    const sql = readMigration('631_api_automations_scopes.sql')
    const fn = sql.slice(sql.lastIndexOf('CREATE OR REPLACE FUNCTION public.api_profile_can_scope'))
    expect(permissionForScope(fn, 'analytics:read')).toBeNull()
    expect(fn).toMatch(/WHEN 'analytics:read'\s+THEN\s+true/)
  })

  it('escopos: automations:write exige can_access_automations E o piso de papel owner/admin (regressão não pega só pela permissão)', () => {
    // automations:read/write são o PRIMEIRO par de escopos com piso de papel (owner/admin) E
    // permissão ao mesmo tempo (task-0-findings.md §7 -- triggers só tem UMA policy
    // PERMISSIVE, owner/admin-only; sem o piso, um token de member com can_access_automations
    // concedido teria MAIS acesso pela API do que o member tem na tela real).
    const sql = readMigration('631_api_automations_scopes.sql')
    const fn = sql.slice(sql.lastIndexOf('CREATE OR REPLACE FUNCTION public.api_profile_can_scope'))
    expect(permissionForScope(fn, 'automations:write')).toBe('can_access_automations')
    const start = fn.indexOf(`WHEN 'automations:write'`)
    expect(start, 'escopo automations:write sem regra em api_profile_can_scope').toBeGreaterThanOrEqual(0)
    const lineEnd = fn.indexOf('\n', start)
    const line = fn.slice(start, lineEnd < 0 ? fn.length : lineEnd)
    expect(line, 'automations:write perdeu o piso de papel owner/admin').toContain(`p_role IN ('owner', 'admin')`)
  })

  it('eventos: apiWebhookEvents.ts == api_webhook_event_types() (migration 568)', () => {
    const sql = readMigration('568_api_webhook_schema.sql')
    expect([...API_WEBHOOK_EVENT_IDS].sort()).toEqual(arrayLiteralItems(sql, 'api_webhook_event_types()').sort())
  })

  it('limites de plano: tokens e endpoints == plan_resource_limit (migration 566)', () => {
    const sql = readMigration('566_api_tokens_plan_limit.sql')
    const fn = sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION public.plan_resource_limit'))
    const tokens = fn.slice(fn.indexOf("p_resource = 'api_tokens'"), fn.indexOf("p_resource = 'api_webhook_endpoints'"))
    const endpoints = fn.slice(fn.indexOf("p_resource = 'api_webhook_endpoints'"), fn.indexOf('ELSE 0\n  END', fn.indexOf("p_resource = 'api_webhook_endpoints'")))
    expect(PLAN_ORDER.map((p) => API_TOKEN_LIMITS[p])).toEqual(planValues(tokens))
    expect(PLAN_ORDER.map((p) => API_WEBHOOK_ENDPOINT_LIMITS[p])).toEqual(planValues(endpoints))
  })

  it('rate limit por minuto: apiLimits.ts == api_rate_limit_per_minute (migration 567)', () => {
    const sql = readMigration('567_api_token_rpcs.sql')
    const fn = sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION public.api_rate_limit_per_minute'))
    const classes = ['read', 'write', 'send', 'org'] as const
    for (const cls of classes) {
      const start = fn.indexOf(`WHEN '${cls}' THEN CASE p_plan`)
      expect(start, `classe ${cls} ausente`).toBeGreaterThanOrEqual(0)
      const block = fn.slice(start, fn.indexOf('END', start))
      expect(PLAN_ORDER.map((p) => API_RATE_LIMITS[cls][p]), `classe ${cls}`).toEqual(planValues(block))
    }
  })

  it('matriz de planos (planFeatures.ts) mostra os mesmos limites de token e webhook', () => {
    const tokens = PLAN_FEATURE_MATRIX.find((row) => row.label.startsWith('Tokens de API'))
    const endpoints = PLAN_FEATURE_MATRIX.find((row) => row.label.startsWith('Webhooks de saída'))
    expect(tokens).toBeDefined()
    expect(endpoints).toBeDefined()
    expect(PLAN_ORDER.map((p) => tokens![p])).toEqual(PLAN_ORDER.map((p) => String(API_TOKEN_LIMITS[p])))
    expect(PLAN_ORDER.map((p) => endpoints![p])).toEqual(PLAN_ORDER.map((p) => String(API_WEBHOOK_ENDPOINT_LIMITS[p])))
  })
})
