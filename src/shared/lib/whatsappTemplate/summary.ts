// src/shared/lib/whatsappTemplate/summary.ts
// Espelho frontend de supabase/functions/_shared/whatsapp/template-summary.ts.
import type { ParsedTemplate } from './types'

export interface TemplateSummary {
  hasMediaHeader: boolean
  hasTextHeader: boolean
  hasFooter: boolean
  buttonCount: number
  isCarousel: boolean
  cardCount: number
}

export function summarizeTemplate(tpl: ParsedTemplate): TemplateSummary {
  return {
    hasMediaHeader: tpl.header !== null && tpl.header.format !== 'TEXT',
    hasTextHeader: tpl.header?.format === 'TEXT',
    hasFooter: tpl.footer !== null && tpl.footer.length > 0,
    buttonCount: tpl.isCarousel ? tpl.cards.reduce((sum, c) => sum + c.buttons.length, 0) : tpl.buttons.length,
    isCarousel: tpl.isCarousel,
    cardCount: tpl.cards.length,
  }
}
