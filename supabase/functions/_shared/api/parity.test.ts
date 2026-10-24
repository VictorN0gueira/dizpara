// Paridade SQL <-> TypeScript. Os escopos, os eventos de webhook e as colunas
// públicas de lead existem DOS DOIS lados (banco e gateway); como o CLAUDE.md
// documenta (error_kind, PermissionKey...), espelho manual sem teste vira
// divergência silenciosa. Estes testes leem as migrations e falham se
// divergirem.
//
// Rodar com: deno test --allow-read --allow-env _shared/api/parity.test.ts

import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { API_SCOPES } from './types.ts'
import { LEAD_PUBLIC_COLUMNS } from './lead-fields.ts'
import { WEBHOOK_EVENTS } from './routes/webhooks.ts'

async function readMigration(name: string): Promise<string> {
  return await Deno.readTextFile(new URL(`../../../migrations/${name}`, import.meta.url))
}

/** Itens string de um `SELECT ARRAY[ ... ]` dentro do corpo de uma função. */
function arrayLiteralItems(sql: string, fnName: string): string[] {
  const start = sql.lastIndexOf(`CREATE OR REPLACE FUNCTION public.${fnName}`)
  if (start < 0) throw new Error(`função ${fnName} não encontrada`)
  const rest = sql.slice(start)
  const open = rest.indexOf('ARRAY[')
  const close = rest.indexOf(']', open)
  const body = rest.slice(open + 'ARRAY['.length, close)
  return Array.from(body.matchAll(/'([^']+)'/g), (m) => m[1])
}

Deno.test('escopos: API_SCOPES (TS) == api_token_allowed_scopes() (migration 631, a mais recente a tocar as 2 funções)', async () => {
  const sql = await readMigration('631_api_automations_scopes.sql')
  assertEquals([...API_SCOPES].sort(), arrayLiteralItems(sql, 'api_token_allowed_scopes()').sort())
})

Deno.test('escopos: todo escopo tem regra em api_profile_can_scope (nenhum cai no ELSE false)', async () => {
  const sql = await readMigration('631_api_automations_scopes.sql')
  const fn = sql.slice(sql.lastIndexOf('CREATE OR REPLACE FUNCTION public.api_profile_can_scope'))
  for (const scope of API_SCOPES) {
    if (!fn.includes(`WHEN '${scope}'`)) throw new Error(`escopo ${scope} sem regra em api_profile_can_scope`)
  }
})

/**
 * A permissão (`can_access_...`) que o WHEN de um escopo exige dentro de
 * api_profile_can_scope, via api_profile_has_permission(p_role, p_permissions, '<permissão>').
 * `null` se o WHEN não usa api_profile_has_permission (ex.: `true` ou `p_role IN (...)`).
 */
function permissionForScope(fn: string, scope: string): string | null {
  const start = fn.indexOf(`WHEN '${scope}'`)
  if (start < 0) throw new Error(`escopo ${scope} sem regra em api_profile_can_scope`)
  const lineEnd = fn.indexOf('\n', start)
  const line = fn.slice(start, lineEnd < 0 ? fn.length : lineEnd)
  const match = line.match(/api_profile_has_permission\(p_role,\s*p_permissions,\s*'([a-z_]+)'\)/)
  return match ? match[1] : null
}

// Cada escopo NOVO precisa do PRÓPRIO teste provando a permissão exata que ele exige
// -- "nenhum escopo cai no ELSE/false" (teste acima) passaria igual se `email:read`
// estivesse mapeado pra `true` incondicional ou pra uma permissão errada.
Deno.test('escopos: smartlists:write exige can_access_smart_lists e email:read exige can_access_connections (não herdam por suposição)', async () => {
  const sql = await readMigration('631_api_automations_scopes.sql')
  const fn = sql.slice(sql.lastIndexOf('CREATE OR REPLACE FUNCTION public.api_profile_can_scope'))
  assertEquals(permissionForScope(fn, 'smartlists:write'), 'can_access_smart_lists')
  assertEquals(permissionForScope(fn, 'email:read'), 'can_access_connections')
})

// Cada escopo NOVO precisa do PRÓPRIO teste provando a condição exata -- sem este,
// `analytics:read` cair em `true` incondicional (correto, /dashboard não tem
// PermissionRoute) ou numa permissão qualquer passaria igual no teste genérico
// acima ("nenhum escopo cai no ELSE/false"). O regex descarta a outra hipótese
// possível pro `null` de permissionForScope (`p_role IN (...)`, usada por
// tags:write/webhooks:manage).
Deno.test('escopos: analytics:read é liberado incondicionalmente (true), não herda permissão de outro escopo', async () => {
  const sql = await readMigration('631_api_automations_scopes.sql')
  const fn = sql.slice(sql.lastIndexOf('CREATE OR REPLACE FUNCTION public.api_profile_can_scope'))
  assertEquals(permissionForScope(fn, 'analytics:read'), null)
  if (!/WHEN 'analytics:read'\s+THEN\s+true/.test(fn)) {
    throw new Error("analytics:read deveria ser 'WHEN 'analytics:read' THEN true'")
  }
})

// automations:read/write são o PRIMEIRO par de escopos com piso de papel (owner/admin) E
// permissão ao mesmo tempo (task-0-findings.md §7 -- triggers só tem UMA policy PERMISSIVE,
// owner/admin-only; sem o piso, um token de member com can_access_automations concedido
// teria MAIS acesso pela API do que o member tem na tela real). permissionForScope's regex
// extrai a permissão independente do prefixo `p_role IN (...) AND` na mesma linha (confirmado
// lendo a regex: ela só casa `api_profile_has_permission(p_role, p_permissions, '...')`,
// não ancora no início da linha) -- mas isso por si só não pegaria uma regressão que
// removesse o piso de papel mantendo a permissão, por isso a 2ª asserção abaixo confere o
// literal exato do piso.
Deno.test('escopos: automations:write exige can_access_automations E o piso de papel owner/admin (regressão não pega só pela permissão)', async () => {
  const sql = await readMigration('631_api_automations_scopes.sql')
  const fn = sql.slice(sql.lastIndexOf('CREATE OR REPLACE FUNCTION public.api_profile_can_scope'))
  assertEquals(permissionForScope(fn, 'automations:write'), 'can_access_automations')
  const start = fn.indexOf(`WHEN 'automations:write'`)
  const lineEnd = fn.indexOf('\n', start)
  const line = fn.slice(start, lineEnd < 0 ? fn.length : lineEnd)
  if (!line.includes(`p_role IN ('owner', 'admin')`)) {
    throw new Error('automations:write perdeu o piso de papel owner/admin (p_role IN (\'owner\', \'admin\'))')
  }
})

Deno.test('eventos de webhook: WEBHOOK_EVENTS (TS) == api_webhook_event_types() (migration 568)', async () => {
  const sql = await readMigration('568_api_webhook_schema.sql')
  assertEquals([...WEBHOOK_EVENTS].sort(), arrayLiteralItems(sql, 'api_webhook_event_types()').sort())
})

Deno.test('lead público: LEAD_PUBLIC_COLUMNS (TS) == chaves de api_lead_payload() (migration 576, a definição vigente), na mesma ordem', async () => {
  // A definição VIGENTE é a da 576 (a 572 ainda tinha is_favorite).
  const sql = await readMigration('576_api_lead_payload_no_favorite.sql')
  const start = sql.indexOf('CREATE OR REPLACE FUNCTION public.api_lead_payload')
  const end = sql.indexOf('$$;', sql.indexOf('AS $$', start))
  const body = sql.slice(start, end)
  const pairs = Array.from(body.matchAll(/'([a-z_]+)',\s*(?:to_jsonb\(coalesce\()?(?:coalesce\()?l\.([a-z_]+)/g), (m) => [m[1], m[2]])
  for (const [key, column] of pairs) assertEquals(key, column)
  assertEquals(pairs.map(([key]) => key), [...LEAD_PUBLIC_COLUMNS])
})

Deno.test('lead público: nenhum campo interno/sensível vaza', () => {
  const proibidos = [
    'score_factors', 'base_score', 'behavioral_score_delta', 'ai_notes',
    'consent_ip', 'consent_user_agent', 'consent_notice_version',
    'photo_url', 'photo_reference', 'lgpd_erased_at', 'radar_status', 'radar_monitor_id',
    'processing_at', 'phone_digits', 'email_source', 'contact_pause_at', 'contact_flag_at',
  ]
  for (const campo of proibidos) {
    if ((LEAD_PUBLIC_COLUMNS as readonly string[]).includes(campo)) throw new Error(`campo sensível exposto: ${campo}`)
  }
})
