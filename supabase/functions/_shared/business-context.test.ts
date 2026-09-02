import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { buildBusinessContext, resolveSegmentLabel, resolveSubsegmentLabel } from './business-context.ts'

Deno.test('resolveSegmentLabel - segmento fixo', () => {
  assertEquals(resolveSegmentLabel('advogado', null), 'Advogado')
})

Deno.test('resolveSegmentLabel - segmento outro usa texto customizado', () => {
  assertEquals(resolveSegmentLabel('outro', 'Fabricante de móveis planejados'), 'Fabricante de móveis planejados')
})

Deno.test('resolveSegmentLabel - chave desconhecida vira null', () => {
  assertEquals(resolveSegmentLabel('inexistente', null), null)
})

Deno.test('resolveSegmentLabel - nulo vira null', () => {
  assertEquals(resolveSegmentLabel(null, null), null)
})

Deno.test('resolveSubsegmentLabel - sub-opcao fixa', () => {
  assertEquals(resolveSubsegmentLabel('advogado', 'trabalhista', null), 'Trabalhista')
})

Deno.test('resolveSubsegmentLabel - sub-opcao outro usa texto customizado', () => {
  assertEquals(resolveSubsegmentLabel('advogado', 'outro', 'Direito Digital'), 'Direito Digital')
})

Deno.test('resolveSubsegmentLabel - sem sub-segmento vira null', () => {
  assertEquals(resolveSubsegmentLabel('advogado', null, null), null)
})

Deno.test('buildBusinessContext - segmento fixo com sub-opcao', () => {
  const result = buildBusinessContext({
    business_segment: 'advogado', business_segment_custom: null,
    business_subsegment: 'trabalhista', business_subsegment_custom: null,
    business_description: null,
  })
  assertEquals(result, 'Contexto do negócio:\nSegmento: Advogado > Trabalhista\n\n')
})

Deno.test('buildBusinessContext - segmento outro', () => {
  const result = buildBusinessContext({
    business_segment: 'outro', business_segment_custom: 'Fabricante de móveis planejados',
    business_subsegment: null, business_subsegment_custom: null,
    business_description: null,
  })
  assertEquals(result, 'Contexto do negócio:\nSegmento: Fabricante de móveis planejados\n\n')
})

Deno.test('buildBusinessContext - so descricao, sem segmento', () => {
  const result = buildBusinessContext({
    business_segment: null, business_segment_custom: null,
    business_subsegment: null, business_subsegment_custom: null,
    business_description: 'Escritório de advocacia trabalhista, atendimento remoto.',
  })
  assertEquals(result, 'Contexto do negócio:\nDescrição: Escritório de advocacia trabalhista, atendimento remoto.\n\n')
})

Deno.test('buildBusinessContext - tudo vazio retorna string vazia', () => {
  const result = buildBusinessContext({
    business_segment: null, business_segment_custom: null,
    business_subsegment: null, business_subsegment_custom: null,
    business_description: null,
  })
  assertEquals(result, '')
})

Deno.test('buildBusinessContext - segmento e descricao juntos', () => {
  const result = buildBusinessContext({
    business_segment: 'dentista', business_segment_custom: null,
    business_subsegment: null, business_subsegment_custom: null,
    business_description: 'Clínica com foco em ortodontia infantil.',
  })
  assertEquals(result, 'Contexto do negócio:\nSegmento: Dentista/Clínica Odontológica\n\nDescrição: Clínica com foco em ortodontia infantil.\n\n')
})
