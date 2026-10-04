import { createContext, useContext } from 'react'

export type NodeRunStatus = 'running' | 'success' | 'error' | 'skipped' | 'pending'

type FlowRunContextValue = {
  nodeStatuses: Record<string, NodeRunStatus>
}

const FlowRunContext = createContext<FlowRunContextValue>({ nodeStatuses: {} })

export const FlowRunProvider = FlowRunContext.Provider
export const useFlowRun = () => useContext(FlowRunContext)

export function nodeRunRing(status: NodeRunStatus | undefined): string {
  if (!status) return ''
  if (status === 'running') return 'ring-2 ring-amber-400 ring-offset-1 animate-pulse'
  if (status === 'success') return 'ring-2 ring-green-400 ring-offset-1'
  if (status === 'error') return 'ring-2 ring-red-400 ring-offset-1'
  return 'ring-1 ring-slate-300 ring-offset-1 opacity-60'
}
