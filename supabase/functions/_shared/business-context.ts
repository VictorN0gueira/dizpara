// Monta o bloco "Contexto do negócio:" injetado no prompt das 3 Edge
// Functions de qualificação por IA (qualify-leads-manual,
// classify-lead-responses, trigger-processor). Retorna string vazia quando
// a organização não preencheu nada — é essa ausência que produz o
// fallback genérico (nenhum texto artificial tipo "negócio genérico").
// Ver docs/superpowers/specs/2026-09-02-business-context-ai-design.md e
// docs/superpowers/specs/2026-09-02-multi-specialty-tech-segment-design.md.
import { BUSINESS_SEGMENTS } from './business-segments.ts'

export interface OrgBusinessContext {
  business_segment: string | null
  business_segment_custom: string | null
  business_subsegments: string[] | null
  business_subsegment_custom: string | null
  business_description: string | null
}

export function resolveSegmentLabel(segment: string | null, custom: string | null): string | null {
  if (!segment) return null
  if (segment === 'outro') return custom?.trim() || null
  return BUSINESS_SEGMENTS.find(s => s.key === segment)?.label ?? null
}

// Resolve cada chave do array pro rótulo correspondente — 'outro' dentro do
// array usa o texto customizado (mesmo campo único de sempre; só um "Outro"
// livre por vez, mesmo com especialidades fixas marcadas junto). Chaves
// desconhecidas ou sem rótulo (ex: segmento mudou e a chave antiga não
// existe mais) são silenciosamente ignoradas.
export function resolveSubsegmentLabels(
  segment: string | null,
  subsegments: string[] | null,
  custom: string | null,
): string[] {
  if (!segment || !subsegments || subsegments.length === 0) return []
  const segmentDef = BUSINESS_SEGMENTS.find(s => s.key === segment)
  if (!segmentDef) return []

  const labels: string[] = []
  for (const key of subsegments) {
    if (key === 'outro') {
      const customLabel = custom?.trim()
      if (customLabel) labels.push(customLabel)
      continue
    }
    const label = segmentDef.subOptions.find(s => s.key === key)?.label
    if (label) labels.push(label)
  }
  return labels
}

export function buildBusinessContext(org: OrgBusinessContext): string {
  const segmentLabel = resolveSegmentLabel(org.business_segment, org.business_segment_custom)
  const subsegmentLabels = resolveSubsegmentLabels(org.business_segment, org.business_subsegments, org.business_subsegment_custom)
  const description = org.business_description?.trim() || null

  if (!segmentLabel && !description) return ''

  const lines: string[] = []
  if (segmentLabel) {
    const subsegmentPart = subsegmentLabels.length > 0 ? ` > ${subsegmentLabels.join(', ')}` : ''
    const multiHint = subsegmentLabels.length > 1 ? ' (considere TODAS as especialidades listadas, não só a primeira)' : ''
    lines.push(`Segmento: ${segmentLabel}${subsegmentPart}${multiHint}`)
  }
  if (description) lines.push(`Descrição: ${description}`)

  // Achado real em produção: a IA tratava "categoria do lead diferente do
  // segmento da organização" como sinal negativo por padrão — o que é
  // errado pra maioria dos negócios de serviço (ex: um desenvolvedor de
  // sites atende QUALQUER categoria de lead; a falta de site do lead é
  // oportunidade, não desalinhamento). Isso não depende de qual segmento
  // é — vale pra todos, por isso fica aqui (fonte única) e não em cada
  // função separadamente.
  //
  // Reforço (mesmo achado, 2ª rodada): a instrução original não foi forte o
  // bastante — testado ao vivo, a IA continuou citando "categoria não se
  // alinha" como ponto de atenção e listando "sem site cadastrado" como
  // fraqueza do lead, mesmo com website/e-mail já expostos no prompt. Faltava
  // (1) a proibição explícita e imperativa de citar a categoria como ponto de
  // atenção (o padrão "NUNCA cite X" já funcionou pro achado de CNPJ
  // desconhecido) e (2) a instrução de que a AUSÊNCIA de algo que a
  // organização vende é sinal de oportunidade, não de fraqueza do lead.
  //
  // Reforço (3ª rodada): (2) sozinha ainda não bastou — a IA parou de citar a
  // categoria, mas continuou listando "sem site cadastrado" em
  // pontos_atencao. Faltava dizer explicitamente EM QUAL campo do JSON isso
  // deveria entrar (pontos_fortes, não pontos_atencao), não só a ideia geral
  // de "é oportunidade".
  lines.push(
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
  )

  return `Contexto do negócio:\n${lines.join('\n\n')}\n\n`
}
