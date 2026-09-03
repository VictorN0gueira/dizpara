import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { buildBusinessContext, resolveSegmentLabel, resolveSubsegmentLabels } from './business-context.ts'

// Paragrafo de reenquadramento que buildBusinessContext sempre anexa quando ha
// segmento ou descricao (achado real: IA tratava categoria do lead diferente
// do segmento como sinal negativo por padrao — errado pra negocios de servico).
const REFRAME =
  'Isso descreve o que A ORGANIZAÇÃO faz — não o tipo de cliente que ela busca. ' +
  'NÃO trate a categoria do lead ser diferente do segmento acima como um sinal ' +
  'negativo por si só, e NUNCA cite essa diferença de categoria como ponto de ' +
  'atenção: a maioria dos negócios de serviço (desenvolvimento, contabilidade, ' +
  'advocacia, marketing, seguros, consultoria) atende clientes de qualquer ' +
  'categoria. Avalie se ESSE lead especificamente parece se beneficiar do que a ' +
  'organização oferece, com base nos dados concretos do lead — não pela ' +
  'categoria dele bater ou não com o segmento da organização. Além disso: quando ' +
  'um dado do lead mostrar a AUSÊNCIA de algo que a organização vende (ex: campo ' +
  'Site como "sem site cadastrado" e a organização desenvolve sites; falta de ' +
  'presença digital e a organização faz marketing digital), isso é um sinal de ' +
  'OPORTUNIDADE de venda — coloque em "pontos_fortes" (nunca em ' +
  '"pontos_atencao"), descrito como oportunidade concreta (ex: "Sem site ' +
  'cadastrado — pode precisar do serviço da organização"), porque é exatamente ' +
  'esse tipo de lead que mais se beneficia do que a organização oferece.'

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

Deno.test('resolveSubsegmentLabels - array vazio', () => {
  assertEquals(resolveSubsegmentLabels('advogado', [], null), [])
})

Deno.test('resolveSubsegmentLabels - null vira array vazio', () => {
  assertEquals(resolveSubsegmentLabels('advogado', null, null), [])
})

Deno.test('resolveSubsegmentLabels - uma especialidade fixa', () => {
  assertEquals(resolveSubsegmentLabels('advogado', ['trabalhista'], null), ['Trabalhista'])
})

Deno.test('resolveSubsegmentLabels - multiplas especialidades fixas, na ordem marcada', () => {
  assertEquals(
    resolveSubsegmentLabels('desenvolvedor', ['frontend', 'backend', 'automacao_ia'], null),
    ['Frontend', 'Backend', 'Automação/IA'],
  )
})

Deno.test('resolveSubsegmentLabels - outro misturado com fixas usa texto customizado', () => {
  assertEquals(
    resolveSubsegmentLabels('desenvolvedor', ['frontend', 'outro'], 'Blockchain'),
    ['Frontend', 'Blockchain'],
  )
})

Deno.test('resolveSubsegmentLabels - so outro', () => {
  assertEquals(resolveSubsegmentLabels('advogado', ['outro'], 'Direito Digital'), ['Direito Digital'])
})

Deno.test('resolveSubsegmentLabels - chave desconhecida e ignorada, mantendo as validas', () => {
  assertEquals(resolveSubsegmentLabels('advogado', ['trabalhista', 'inexistente'], null), ['Trabalhista'])
})

Deno.test('buildBusinessContext - segmento fixo com uma especialidade', () => {
  const result = buildBusinessContext({
    business_segment: 'advogado', business_segment_custom: null,
    business_subsegments: ['trabalhista'], business_subsegment_custom: null,
    business_description: null,
  })
  assertEquals(result, `Contexto do negócio:\nSegmento: Advogado > Trabalhista\n\n${REFRAME}\n\n`)
})

Deno.test('buildBusinessContext - multiplas especialidades adiciona dica de considerar todas', () => {
  const result = buildBusinessContext({
    business_segment: 'desenvolvedor', business_segment_custom: null,
    business_subsegments: ['frontend', 'backend'], business_subsegment_custom: null,
    business_description: null,
  })
  assertEquals(
    result,
    `Contexto do negócio:\nSegmento: Desenvolvedor/Tecnologia > Frontend, Backend (considere TODAS as especialidades listadas, não só a primeira)\n\n${REFRAME}\n\n`,
  )
})

Deno.test('buildBusinessContext - segmento outro', () => {
  const result = buildBusinessContext({
    business_segment: 'outro', business_segment_custom: 'Fabricante de móveis planejados',
    business_subsegments: null, business_subsegment_custom: null,
    business_description: null,
  })
  assertEquals(result, `Contexto do negócio:\nSegmento: Fabricante de móveis planejados\n\n${REFRAME}\n\n`)
})

Deno.test('buildBusinessContext - so descricao, sem segmento', () => {
  const result = buildBusinessContext({
    business_segment: null, business_segment_custom: null,
    business_subsegments: null, business_subsegment_custom: null,
    business_description: 'Escritório de advocacia trabalhista, atendimento remoto.',
  })
  assertEquals(result, `Contexto do negócio:\nDescrição: Escritório de advocacia trabalhista, atendimento remoto.\n\n${REFRAME}\n\n`)
})

Deno.test('buildBusinessContext - tudo vazio retorna string vazia', () => {
  const result = buildBusinessContext({
    business_segment: null, business_segment_custom: null,
    business_subsegments: null, business_subsegment_custom: null,
    business_description: null,
  })
  assertEquals(result, '')
})

Deno.test('buildBusinessContext - segmento e descricao juntos', () => {
  const result = buildBusinessContext({
    business_segment: 'dentista', business_segment_custom: null,
    business_subsegments: null, business_subsegment_custom: null,
    business_description: 'Clínica com foco em ortodontia infantil.',
  })
  assertEquals(
    result,
    `Contexto do negócio:\nSegmento: Dentista/Clínica Odontológica\n\nDescrição: Clínica com foco em ortodontia infantil.\n\n${REFRAME}\n\n`,
  )
})
