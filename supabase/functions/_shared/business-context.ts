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
  lines.push(
    'Isso descreve o que A ORGANIZAÇÃO faz — não o tipo de cliente que ela busca. ' +
    'NÃO trate a categoria do lead ser diferente do segmento acima como um sinal ' +
    'negativo por si só: a maioria dos negócios de serviço (desenvolvimento, ' +
    'contabilidade, advocacia, marketing, seguros, consultoria) atende clientes de ' +
    'qualquer categoria. Avalie se ESSE lead especificamente parece se beneficiar do ' +
    'que a organização oferece, com base nos dados concretos do lead — não pela ' +
    'categoria dele bater ou não com o segmento da organização.'
  )

  return `Contexto do negócio:\n${lines.join('\n\n')}\n\n`
}
