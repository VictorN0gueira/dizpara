import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { appendAiNote, buildAiNoteEntry, sentimentFor } from './ai-notes.ts'

Deno.test('sentimentFor - mapeia classificacoes das 3 origens', () => {
  assertEquals(sentimentFor('promissor'), 'positivo')
  assertEquals(sentimentFor('interessado'), 'positivo')
  assertEquals(sentimentFor('interesse'), 'positivo')
  assertEquals(sentimentFor('fraco'), 'negativo')
  assertEquals(sentimentFor('sem_interesse'), 'negativo')
  assertEquals(sentimentFor('negativo'), 'negativo')
  assertEquals(sentimentFor('bot'), 'negativo')
  assertEquals(sentimentFor('suspeito'), 'negativo')
  assertEquals(sentimentFor('neutro'), 'neutro')
  assertEquals(sentimentFor('duvida'), 'neutro')
  assertEquals(sentimentFor('valor-desconhecido'), 'neutro')
})

Deno.test('buildAiNoteEntry - corta pontos_fortes em 4 e pontos_atencao em 3', () => {
  const entry = buildAiNoteEntry({
    origem: 'perfil',
    classification: 'promissor',
    confidence: 0.9,
    pontosFortesRaw: ['a', 'b', 'c', 'd', 'e'],
    pontosAtencaoRaw: ['x', 'y', 'z', 'w'],
    recomendacao: 'Ligar hoje',
  })
  assertEquals(entry.pontos_fortes.length, 4)
  assertEquals(entry.pontos_atencao.length, 3)
  assertEquals(entry.sentimento, 'positivo')
  assertEquals(entry.altera_pipeline, false)
})

Deno.test('buildAiNoteEntry - campos invalidos da IA viram fallback seguro', () => {
  const entry = buildAiNoteEntry({
    origem: 'gatilho',
    classification: 'interesse',
    confidence: 0.85,
    pontosFortesRaw: 'não é array',
    pontosAtencaoRaw: null,
    recomendacao: 123,
    alteraPipeline: true,
  })
  assertEquals(entry.pontos_fortes, [])
  assertEquals(entry.pontos_atencao, [])
  assertEquals(entry.recomendacao, null)
  assertEquals(entry.altera_pipeline, true)
})

Deno.test('appendAiNote - mantem so as 10 entradas mais recentes', () => {
  const existing = Array.from({ length: 10 }, (_, i) =>
    buildAiNoteEntry({ origem: 'perfil', classification: 'neutro', confidence: 0.5, pontosFortesRaw: [], pontosAtencaoRaw: [], recomendacao: `nota ${i}` }))
  const newEntry = buildAiNoteEntry({ origem: 'perfil', classification: 'promissor', confidence: 0.9, pontosFortesRaw: [], pontosAtencaoRaw: [], recomendacao: 'nova' })
  const result = appendAiNote(existing, newEntry)
  assertEquals(result.length, 10)
  assertEquals(result[9].recomendacao, 'nova')
  assertEquals(result[0].recomendacao, 'nota 1') // a mais antiga (nota 0) caiu fora
})
