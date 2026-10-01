import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { isAllowedLeadStatus } from './pipeline-stages.ts'

// deno-lint-ignore no-explicit-any
function fakeSupabase(result: { data: unknown; error: { message: string } | null }): any {
  const chain = {
    select: () => chain,
    eq: () => chain,
    is: () => chain,
    maybeSingle: () => Promise.resolve(result),
  }
  return { from: () => chain }
}

Deno.test('isAllowedLeadStatus - estagios de sistema sao sempre validos sem consultar o banco', async () => {
  const supabase = fakeSupabase({ data: null, error: { message: 'nunca deveria ser chamado' } })
  for (const status of ['novo', 'em_contato', 'qualificado', 'descartado', 'vendido']) {
    assertEquals(await isAllowedLeadStatus(supabase, 'org-1', status), true)
  }
})

Deno.test('isAllowedLeadStatus - estagio customizado ativo da org retorna true', async () => {
  const supabase = fakeSupabase({ data: { status: 'custom_abc123' }, error: null })
  assertEquals(await isAllowedLeadStatus(supabase, 'org-1', 'custom_abc123'), true)
})

Deno.test('isAllowedLeadStatus - estagio inexistente/de outra org retorna false', async () => {
  const supabase = fakeSupabase({ data: null, error: null })
  assertEquals(await isAllowedLeadStatus(supabase, 'org-1', 'custom_abc123'), false)
})

Deno.test('isAllowedLeadStatus - falha de consulta eh fail-closed (nunca mais permissivo que antes)', async () => {
  const supabase = fakeSupabase({ data: null, error: { message: 'timeout' } })
  assertEquals(await isAllowedLeadStatus(supabase, 'org-1', 'custom_abc123'), false)
})
