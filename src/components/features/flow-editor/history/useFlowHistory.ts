import { useRef } from 'react'
import { HistoryManager } from './HistoryManager'

export function useFlowHistory(): HistoryManager {
  const managerRef = useRef<HistoryManager | null>(null)
  if (!managerRef.current) managerRef.current = new HistoryManager()
  return managerRef.current
}
