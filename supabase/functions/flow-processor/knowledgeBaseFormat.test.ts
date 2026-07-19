import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { formatKnowledgeBaseMatches } from './ai-agent-handler.ts'

Deno.test('formatKnowledgeBaseMatches - lista vazia retorna mensagem de nenhum resultado', () => {
  assertEquals(formatKnowledgeBaseMatches([]), 'Nenhum conteúdo relevante encontrado na base de conhecimento.')
})

Deno.test('formatKnowledgeBaseMatches - um trecho', () => {
  const result = formatKnowledgeBaseMatches([{ chunk_text: 'Política de trocas: 30 dias.', similarity: 0.92 }])
  assertEquals(result, '[Trecho 1]\nPolítica de trocas: 30 dias.')
})

Deno.test('formatKnowledgeBaseMatches - múltiplos trechos numerados em ordem', () => {
  const result = formatKnowledgeBaseMatches([
    { chunk_text: 'Primeiro trecho.', similarity: 0.95 },
    { chunk_text: 'Segundo trecho.', similarity: 0.81 },
  ])
  assertEquals(result, '[Trecho 1]\nPrimeiro trecho.\n\n[Trecho 2]\nSegundo trecho.')
})
