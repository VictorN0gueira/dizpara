// Monta o bloco "Contexto do negócio:" injetado no prompt das 3 Edge
// Functions de qualificação por IA (qualify-leads-manual,
// classify-lead-responses, trigger-processor). Retorna string vazia quando
// a organização não preencheu nada — é essa ausência que produz o
// fallback genérico (nenhum texto artificial tipo "negócio genérico").
// Ver docs/superpowers/specs/2026-09-02-business-context-ai-design.md.
import { BUSINESS_SEGMENTS } from './business-segments.ts'

export interface OrgBusinessContext {
  business_segment: string | null
  business_segment_custom: string | null
  business_subsegment: string | null
  business_subsegment_custom: string | null
  business_description: string | null
}

export function resolveSegmentLabel(segment: string | null, custom: string | null): string | null {
  if (!segment) return null
  if (segment === 'outro') return custom?.trim() || null
  return BUSINESS_SEGMENTS.find(s => s.key === segment)?.label ?? null
}

export function resolveSubsegmentLabel(
  segment: string | null,
  subsegment: string | null,
  custom: string | null,
): string | null {
  if (!segment || !subsegment) return null
  if (subsegment === 'outro') return custom?.trim() || null
  const segmentDef = BUSINESS_SEGMENTS.find(s => s.key === segment)
  return segmentDef?.subOptions.find(s => s.key === subsegment)?.label ?? null
}

export function buildBusinessContext(org: OrgBusinessContext): string {
  const segmentLabel = resolveSegmentLabel(org.business_segment, org.business_segment_custom)
  const subsegmentLabel = resolveSubsegmentLabel(org.business_segment, org.business_subsegment, org.business_subsegment_custom)
  const description = org.business_description?.trim() || null

  if (!segmentLabel && !description) return ''

  const lines: string[] = []
  if (segmentLabel) lines.push(`Segmento: ${segmentLabel}${subsegmentLabel ? ` > ${subsegmentLabel}` : ''}`)
  if (description) lines.push(`Descrição: ${description}`)

  return `Contexto do negócio:\n${lines.join('\n\n')}\n\n`
}
