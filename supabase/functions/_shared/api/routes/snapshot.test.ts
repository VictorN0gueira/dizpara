// Snapshot das rotas -> docs/api/routes.snapshot.json
//
// POR QUÊ: a documentação (src/features/api/lib/reference/*) e o OpenAPI vivem em
// outro runtime (Vite/vitest) e não conseguem importar o código das rotas (Deno,
// imports com extensão). Este arquivo é a PONTE: o código das rotas é a verdade;
// o snapshot é a sua foto commitada; o teste de paridade do frontend compara a
// documentação com a foto. Mudou uma rota sem regenerar a foto -> este teste
// falha; regenerou a foto sem documentar -> o teste do frontend falha.
//
// Verificar:     deno test --allow-env --allow-read _shared/api/routes/snapshot.test.ts
// Regenerar:     UPDATE_API_SNAPSHOT=1 deno test --allow-env --allow-read --allow-write _shared/api/routes/snapshot.test.ts

import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { allRoutes } from './index.ts'

const SNAPSHOT_URL = new URL('../../../../../docs/api/routes.snapshot.json', import.meta.url)

function currentSnapshot(): string {
  const rows = allRoutes
    .map((r) => ({
      method: r.method,
      path: r.path,
      scope: r.scope,
      rateClass: r.rateClass,
      idempotency: r.idempotency,
      summary: r.summary,
    }))
    .sort((a, b) => (a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path)))
  return JSON.stringify(rows, null, 2) + '\n'
}

Deno.test('snapshot: docs/api/routes.snapshot.json reflete exatamente as rotas do código', async () => {
  const expected = currentSnapshot()
  if (Deno.env.get('UPDATE_API_SNAPSHOT') === '1') {
    await Deno.mkdir(new URL('./', SNAPSHOT_URL), { recursive: true })
    await Deno.writeTextFile(SNAPSHOT_URL, expected)
    return
  }
  const onDisk = (await Deno.readTextFile(SNAPSHOT_URL)).replace(/\r\n/g, '\n')
  assertEquals(
    onDisk,
    expected,
    'docs/api/routes.snapshot.json está desatualizado: regenere com UPDATE_API_SNAPSHOT=1 (veja o cabeçalho deste arquivo) e atualize a documentação das rotas alteradas.',
  )
})
