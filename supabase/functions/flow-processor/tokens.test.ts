import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { resolveTokens } from './tokens.ts'

const lead = {
  name: 'Maria', email: 'maria@x.com', phone: '11999999999',
  status: 'novo', lead_score: 80, tags: ['vip', 'quente'],
  created_at: '2026-03-15T12:00:00.000Z',
  ai_response: 'Olá, tudo bem?', ai_model: 'gpt-4o',
}

Deno.test('resolveTokens - mantém os 9 tokens de lead funcionando', () => {
  const text = '{nome} <{email}> {telefone} {status} {score} {tags} {criado_em} | {ai_response} / {ai_model}'
  const result = resolveTokens(text, lead, [], [])
  assertEquals(result, 'Maria <maria@x.com> 11999999999 novo 80 vip, quente 15/03/2026 | Olá, tudo bem? / gpt-4o')
})

Deno.test('resolveTokens - {criado_em} vira string vazia quando lead não tem created_at', () => {
  const leadSemData = { ...lead, created_at: undefined }
  assertEquals(resolveTokens('{criado_em}', leadSemData, [], []), '')
})

Deno.test('resolveTokens - achado HIGH H4 2026-10-02: escapeHtml=true escapa valores do lead em HTML de e-mail', () => {
  const leadMalicioso = { ...lead, name: '<img src=x onerror=alert(1)>', tags: ['<b>vip</b>'] }
  const result = resolveTokens('Olá {nome}, tags: {tags}', leadMalicioso, [], [], true)
  assertEquals(result, 'Olá &lt;img src=x onerror=alert(1)&gt;, tags: &lt;b&gt;vip&lt;/b&gt;')
})

Deno.test('resolveTokens - escapeHtml=false (padrão) preserva comportamento antigo (WhatsApp/texto puro)', () => {
  const leadComAspas = { ...lead, name: "O'Brien & Cia" }
  assertEquals(resolveTokens('{nome}', leadComAspas, [], []), "O'Brien & Cia")
})

Deno.test('resolveTokens - resolve {no:alias.campo} simples via nodesLog', () => {
  const nodes = [{ id: 'n1', data: { alias: 'http1' } }]
  const nodesLog = [{ node_id: 'n1', output: { status: 200, body: 'ok' } }]
  assertEquals(resolveTokens('Status: {no:http1.status}', lead, nodes, nodesLog), 'Status: 200')
})

Deno.test('resolveTokens - resolve campo aninhado dentro de body JSON (string)', () => {
  const nodes = [{ id: 'n1', data: { alias: 'http1' } }]
  const nodesLog = [{ node_id: 'n1', output: { status: 200, body: '{"cliente":{"nome":"Ana"}}' } }]
  assertEquals(resolveTokens('{no:http1.body.cliente.nome}', lead, nodes, nodesLog), 'Ana')
})

Deno.test('resolveTokens - alias sem node correspondente mantém token literal', () => {
  assertEquals(resolveTokens('{no:inexistente.campo}', lead, [], []), '{no:inexistente.campo}')
})

Deno.test('resolveTokens - alias existe mas nó ainda não rodou (sem log) mantém token literal', () => {
  const nodes = [{ id: 'n1', data: { alias: 'http1' } }]
  assertEquals(resolveTokens('{no:http1.status}', lead, nodes, []), '{no:http1.status}')
})

Deno.test('resolveTokens - nó rodou mas campo pedido não existe no output vira string vazia', () => {
  const nodes = [{ id: 'n1', data: { alias: 'http1' } }]
  const nodesLog = [{ node_id: 'n1', output: { status: 200 } }]
  assertEquals(resolveTokens('[{no:http1.body}]', lead, nodes, nodesLog), '[]')
})

Deno.test('resolveTokens - resposta do agente de IA via alias', () => {
  const nodes = [{ id: 'a1', data: { alias: 'agente1' } }]
  const nodesLog = [{ node_id: 'a1', output: { model: 'gpt-4o', tokens_used: 12, ai_response: 'Resposta gerada' } }]
  assertEquals(resolveTokens('{no:agente1.ai_response}', lead, nodes, nodesLog), 'Resposta gerada')
})
