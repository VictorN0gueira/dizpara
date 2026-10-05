// Testes dos invariantes do dicionário de opt-out. Lição 2026-10-05 (bug Erica):
// `text.includes('chega')` casou 'chegada' numa resposta de clínica — todo item
// de 1 palavra tem que ser 'exact-word'.

import { assert, assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { DICTIONARY } from './dictionary.ts'

Deno.test('dicionário: cobertura ampla (>= 50 entradas)', () => {
  assert(DICTIONARY.length >= 50, `tem ${DICTIONARY.length}, mínimo 50`)
})

Deno.test('dicionário: entrada de 1 palavra é SEMPRE exact-word (evita bug Erica)', () => {
  for (const e of DICTIONARY) {
    if (!e.phrase.includes(' ')) {
      assertEquals(e.kind, 'exact-word', `"${e.phrase}" é curta mas é ${e.kind}`)
    }
  }
})

Deno.test('dicionário: todas as phrases trim-adas, não vazias', () => {
  for (const e of DICTIONARY) {
    assertEquals(e.phrase, e.phrase.trim(), `"${e.phrase}" tem espaços nas pontas`)
    assert(e.phrase.length > 0)
  }
})

Deno.test('dicionário: phrases normalizadas (minúsculas, sem acento)', () => {
  for (const e of DICTIONARY) {
    assertEquals(e.phrase, e.phrase.toLowerCase(), `"${e.phrase}" tem maiúscula`)
    assertEquals(
      e.phrase.normalize('NFD').replace(/[̀-ͯ]/g, ''),
      e.phrase,
      `"${e.phrase}" tem acento`,
    )
  }
})

Deno.test('dicionário: ameaça legal com verbo de ação é optout; termos ambíguos (que também são profissões) ficam em pause', () => {
  const ameacas = DICTIONARY.filter(e => e.category === 'ameaca_legal')
  assert(ameacas.length >= 5, `só ${ameacas.length} entradas de ameaça legal (mínimo 5)`)
  // Ameaças com verbo claro de ação → optout
  for (const must of ['vou denunciar', 'vou processar', 'procon', 'advogado']) {
    const e = DICTIONARY.find(d => d.phrase === must)
    assert(e, `ameaça "${must}" sumiu do dicionário`)
    assertEquals(e!.level, 'optout', `ameaça "${must}" deveria ser optout, é ${e!.level}`)
  }
  // Termos que também são profissões → pause (reversível), nunca optout automático
  for (const prof of ['direito do consumidor', 'orgao de defesa', 'ministerio publico']) {
    const e = DICTIONARY.find(d => d.phrase === prof)
    if (e) assertEquals(e.level, 'pause', `termo profissional "${prof}" não pode ser ${e.level} (ambíguo com ocupação)`)
  }
})

Deno.test('dicionário: "basta" e "chega", quando presentes, são FLAG (ambíguos em pt-BR)', () => {
  for (const amb of ['basta', 'chega']) {
    const e = DICTIONARY.find(d => d.phrase === amb)
    if (e) assertEquals(e.level, 'flag', `"${amb}" não pode pausar: é ambíguo em pt-BR`)
  }
})

Deno.test('dicionário: "parar" existe, exact-word e optout', () => {
  const parar = DICTIONARY.find(d => d.phrase === 'parar')
  assert(parar, '"parar" tem que estar no dicionário (opt-out exato do regex antigo)')
  assertEquals(parar!.kind, 'exact-word')
  assertEquals(parar!.level, 'optout')
})

Deno.test('dicionário: as palavras do regex antigo OPT_OUT continuam presentes', () => {
  // Fonte única: antes elas moravam no regex em whatsapp-webhook/index.ts.
  const antigas = ['sair', 'stop', 'parar', 'descadastrar', 'cancelar', 'unsubscribe', 'remover']
  for (const w of antigas) {
    const e = DICTIONARY.find(d => d.phrase === w)
    assert(e, `palavra do regex antigo "${w}" sumiu do dicionário`)
    assertEquals(e!.level, 'optout', `"${w}" era descadastro no regex antigo`)
  }
})

Deno.test('dicionário: sem duplicatas (phrase+kind únicos)', () => {
  const chaves = new Set<string>()
  for (const e of DICTIONARY) {
    const k = `${e.phrase}|${e.kind}`
    assert(!chaves.has(k), `entrada duplicada: "${e.phrase}" (${e.kind})`)
    chaves.add(k)
  }
})

Deno.test('dicionário: categorias são do enum fechado', () => {
  const ok = new Set(['pedido_direto', 'ameaca_legal', 'bloqueio_anunciado', 'acusacao_spam', 'sem_interesse', 'irritacao'])
  for (const e of DICTIONARY) assert(ok.has(e.category), `categoria inválida: ${e.category}`)
})

Deno.test('dicionário: níveis são do enum fechado', () => {
  const ok = new Set(['optout', 'pause', 'flag'])
  for (const e of DICTIONARY) assert(ok.has(e.level), `nível inválido: ${e.level}`)
})
