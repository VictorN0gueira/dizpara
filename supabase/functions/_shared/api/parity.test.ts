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

Deno.test('escopos: API_SCOPES (TS) == api_token_allowed_scopes() (migration 627)', async () => {
  const sql = await readMigration('627_api_email_configs_read_scope.sql')
  assertEquals([...API_SCOPES].sort(), arrayLiteralItems(sql, 'api_token_allowed_scopes()').sort())
})

Deno.test('escopos: todo escopo tem regra em api_profile_can_scope (nenhum cai no ELSE false)', async () => {
  const sql = await readMigration('627_api_email_configs_read_scope.sql')
  const fn = sql.slice(sql.lastIndexOf('CREATE OR REPLACE FUNCTION public.api_profile_can_scope'))
  for (const scope of API_SCOPES) {
    if (!fn.includes(`WHEN '${scope}'`)) throw new Error(`escopo ${scope} sem regra em api_profile_can_scope`)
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
