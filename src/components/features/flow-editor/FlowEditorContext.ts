import { createContext, useContext } from 'react'

export type PortType = 'model' | 'memory' | 'tools'

interface FlowEditorCtx {
  onPortClick: (nodeId: string, portType: PortType) => void
}

export const FlowEditorContext = createContext<FlowEditorCtx>({
  onPortClick: () => {},
})

export function useFlowEditorCtx() {
  return useContext(FlowEditorContext)
}
