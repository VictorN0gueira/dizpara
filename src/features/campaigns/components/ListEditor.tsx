import { Plus, Trash, ListBullets } from '@phosphor-icons/react'
import { INTERACTIVE_LIMITS, type InteractiveMessage, type ListRow, type ListSection } from '@/shared/lib/interactive/types'

function codePointLength(s: string): number {
  return [...s].length
}

let genCounter = 0
function genRowId(): string {
  genCounter += 1
  return `row_${Date.now()}_${genCounter}`
}

function totalRows(sections: ListSection[]): number {
  return sections.reduce((sum, s) => sum + s.rows.length, 0)
}

/**
 * Editor de lista de opções (kind: 'list') — Fase 10 da feature de
 * interativas. Sem intenção declarada por linha (só reply tem — ver
 * ReplyButton.intent em interactive/types.ts); um clique numa linha sempre
 * segue pro contexto de IA sem qualificação automática.
 */
export function ListEditor({
  value,
  onChange,
}: {
  value: InteractiveMessage
  onChange: (next: InteractiveMessage) => void
}) {
  const limits = INTERACTIVE_LIMITS.list
  const list = value.list ?? { buttonText: 'Ver opções', sections: [{ title: 'Opções', rows: [] }] }
  const rowsTotal = totalRows(list.sections)

  function updateList(patch: Partial<typeof list>) {
    onChange({ ...value, list: { ...list, ...patch } })
  }

  function updateSection(sIdx: number, patch: Partial<ListSection>) {
    updateList({ sections: list.sections.map((s, i) => (i === sIdx ? { ...s, ...patch } : s)) })
  }

  function addSection() {
    if (list.sections.length >= limits.maxSections) return
    updateList({ sections: [...list.sections, { title: 'Seção', rows: [] }] })
  }

  function removeSection(sIdx: number) {
    if (list.sections.length <= limits.minSections) return
    updateList({ sections: list.sections.filter((_, i) => i !== sIdx) })
  }

  function addRow(sIdx: number) {
    if (rowsTotal >= limits.maxRowsPerSection * limits.maxSections) return
    const row: ListRow = { title: 'Opção', rowId: genRowId() }
    updateSection(sIdx, { rows: [...list.sections[sIdx].rows, row] })
  }

  function updateRow(sIdx: number, rIdx: number, patch: Partial<ListRow>) {
    const rows = list.sections[sIdx].rows.map((r, i) => (i === rIdx ? { ...r, ...patch } : r))
    updateSection(sIdx, { rows })
  }

  function removeRow(sIdx: number, rIdx: number) {
    if (rowsTotal <= limits.minRowsTotal) return
    updateSection(sIdx, { rows: list.sections[sIdx].rows.filter((_, i) => i !== rIdx) })
  }

  const buttonTextLen = codePointLength(list.buttonText)

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1.5">
        <label className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1.5 flex-shrink-0">
          <ListBullets size={12} /> Texto do botão
        </label>
        <input
          type="text"
          value={list.buttonText}
          onChange={e => updateList({ buttonText: e.target.value })}
          className="flex-1 border border-input rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
        />
        <span className="text-[10px] text-muted-foreground flex-shrink-0">{buttonTextLen}/{limits.buttonTextChars}</span>
      </div>

      {list.sections.map((section, sIdx) => (
        <div key={sIdx} className="p-2.5 rounded-xl border bg-muted/20 space-y-2">
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={section.title}
              onChange={e => updateSection(sIdx, { title: e.target.value })}
              placeholder="Nome da seção"
              className="flex-1 border border-input rounded-lg px-2.5 py-1.5 text-xs font-semibold bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
            />
            {list.sections.length > limits.minSections && (
              <button
                type="button"
                onClick={() => removeSection(sIdx)}
                className="p-1.5 rounded-lg hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors flex-shrink-0"
                title="Remover seção"
              >
                <Trash size={12} />
              </button>
            )}
          </div>

          <div className="space-y-1.5 pl-1">
            {section.rows.map((row, rIdx) => (
              <div key={row.rowId} className="flex items-start gap-1.5">
                <div className="flex-1 space-y-1">
                  <input
                    type="text"
                    value={row.title}
                    onChange={e => updateRow(sIdx, rIdx, { title: e.target.value })}
                    placeholder="Título da linha"
                    className="w-full border border-input rounded-lg px-2 py-1 text-[11px] bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
                  />
                  <input
                    type="text"
                    value={row.description ?? ''}
                    onChange={e => updateRow(sIdx, rIdx, { description: e.target.value || undefined })}
                    placeholder="Descrição (opcional)"
                    className="w-full border border-input rounded-lg px-2 py-1 text-[10px] bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
                  />
                </div>
                {rowsTotal > limits.minRowsTotal && (
                  <button
                    type="button"
                    onClick={() => removeRow(sIdx, rIdx)}
                    className="p-1 rounded-lg hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors flex-shrink-0 mt-0.5"
                    title="Remover linha"
                  >
                    <Trash size={11} />
                  </button>
                )}
              </div>
            ))}
            {section.rows.length < limits.maxRowsPerSection && (
              <button
                type="button"
                onClick={() => addRow(sIdx)}
                className="flex items-center gap-1 text-[10px] font-semibold text-brand-blue hover:text-brand-blue/80 transition-colors"
              >
                <Plus size={9} /> Linha
              </button>
            )}
          </div>
        </div>
      ))}

      {list.sections.length < limits.maxSections && (
        <button
          type="button"
          onClick={addSection}
          className="flex items-center gap-1 text-[11px] font-semibold text-brand-blue hover:text-brand-blue/80 transition-colors"
        >
          <Plus size={11} /> Adicionar seção
        </button>
      )}
    </div>
  )
}
