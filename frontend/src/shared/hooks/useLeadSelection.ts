import { useState, useCallback } from 'react'

export function useLeadSelection() {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [lastSelectedId, setLastSelectedId] = useState<string | null>(null)

  const toggle = useCallback((id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    setLastSelectedId(id)
  }, [])

  // shiftKey + um clique anterior na mesma coluna seleciona o intervalo entre
  // eles (orderedIds = leads da coluna, na ordem em que aparecem na tela).
  const selectWithRange = useCallback((id: string, shiftKey: boolean, orderedIds: string[]) => {
    if (shiftKey && lastSelectedId && orderedIds.includes(lastSelectedId)) {
      const a = orderedIds.indexOf(lastSelectedId)
      const b = orderedIds.indexOf(id)
      const [start, end] = a < b ? [a, b] : [b, a]
      const rangeIds = orderedIds.slice(start, end + 1)
      setSelectedIds(prev => {
        const next = new Set(prev)
        rangeIds.forEach(rid => next.add(rid))
        return next
      })
      setLastSelectedId(id)
    } else {
      toggle(id)
    }
  }, [lastSelectedId, toggle])

  const clear = useCallback(() => {
    setSelectedIds(new Set())
    setLastSelectedId(null)
  }, [])

  // Substitui a seleção inteira por um conjunto arbitrário de ids — usado por
  // "selecionar todos os visíveis" e atalhos tipo "selecionar todos os quentes"
  // (Leads.tsx), que não são um toggle de um item só.
  const selectAll = useCallback((ids: string[]) => {
    setSelectedIds(new Set(ids))
    setLastSelectedId(ids.length > 0 ? ids[ids.length - 1] : null)
  }, [])

  return { selectedIds, toggle, selectWithRange, selectAll, clear }
}
