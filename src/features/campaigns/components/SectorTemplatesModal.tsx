import { useState } from 'react'
import { createPortal } from 'react-dom'
import { X, Lock } from '@phosphor-icons/react'
import { CAMPAIGN_TEMPLATES, TEMPLATE_CATEGORIES } from '@/shared/data/campaignTemplates'
import type { CampaignTemplate } from '@/shared/data/campaignTemplates'
import type { CampaignChannel } from '@/shared/types/database'

// ── Modal de templates por setor ─────────────────────────────────────────────
// Extraído verbatim de CampaignCreateModal.tsx (Fase 9 da feature de
// interativas) — zero mudança de comportamento na extração original.
// `interactiveLocked` é novo (Fase 11): quando true, um template com botões
// prontos ainda pode ser usado (aplica o texto normalmente), mas mostra um
// selo de cadeado avisando que os botões não vão funcionar até o chip
// maturar — mesmo padrão do rail de tipos (nunca esconde, só avisa).
export function SectorTemplatesModal({
  channel,
  onSelect,
  onClose,
  interactiveLocked,
}: {
  channel: CampaignChannel
  onSelect: (tpl: CampaignTemplate) => void
  onClose: () => void
  interactiveLocked?: boolean
}) {
  const [activeCategory, setActiveCategory] = useState<string>('Todos')
  const filtered = CAMPAIGN_TEMPLATES.filter(
    t => t.channel === channel && (activeCategory === 'Todos' || t.category === activeCategory),
  )
  const categories = ['Todos', ...TEMPLATE_CATEGORIES]

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-[calc(100%-2rem)] max-w-[680px] max-h-[90dvh] rounded-2xl bg-background shadow-2xl flex flex-col overflow-hidden animate-scale-in">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b flex-shrink-0">
          <div>
            <p className="font-bold text-sm">Templates por Setor</p>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              {channel === 'email' ? 'Email' : 'WhatsApp'} · clique para usar
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground transition-colors">
            <X size={18} />
          </button>
        </div>

        {/* Category tabs */}
        <div className="flex gap-1.5 px-5 py-3 border-b flex-shrink-0 overflow-x-auto">
          {categories.map(cat => (
            <button
              key={cat}
              type="button"
              onClick={() => setActiveCategory(cat)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-all ${
                activeCategory === cat
                  ? 'bg-brand-navy text-white shadow-sm'
                  : 'bg-muted text-muted-foreground hover:bg-muted/80'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        {/* Template list */}
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {filtered.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">
              Nenhum template disponível para {channel === 'email' ? 'email' : 'WhatsApp'} nesta categoria.
            </p>
          ) : (
            filtered.map(tpl => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => onSelect(tpl)}
                className="w-full text-left p-4 rounded-xl border bg-muted/20 hover:bg-muted/40 hover:border-brand-blue/40 transition-all group"
              >
                <div className="flex items-start justify-between gap-3 mb-2">
                  <div>
                    <p className="text-sm font-semibold group-hover:text-brand-blue transition-colors flex items-center gap-1.5">
                      {tpl.name}
                      {tpl.interactive && interactiveLocked && (
                        <span title="Botões liberam quando o número terminar o aquecimento" className="inline-flex items-center gap-0.5 text-[9px] font-normal text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30 border border-amber-300/50 dark:border-amber-800/50 rounded-full px-1.5 py-0.5">
                          <Lock size={8} /> botões bloqueados
                        </span>
                      )}
                      {tpl.interactive && !interactiveLocked && (
                        <span className="text-[9px] font-normal text-brand-blue bg-brand-blue/10 rounded-full px-1.5 py-0.5">
                          com botões
                        </span>
                      )}
                    </p>
                    <p className="text-[11px] text-muted-foreground">{tpl.category}</p>
                  </div>
                  {tpl.subject && (
                    <p className="text-[11px] text-muted-foreground italic truncate max-w-[200px] flex-shrink-0">
                      {tpl.subject}
                    </p>
                  )}
                </div>
                <p className="text-[11px] text-muted-foreground line-clamp-2 whitespace-pre-line">
                  {tpl.body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()}
                </p>
              </button>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
