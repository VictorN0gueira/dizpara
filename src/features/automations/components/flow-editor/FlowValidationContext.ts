import { createContext, useContext } from 'react'

type FlowValidationContextValue = {
  nodeIssues: Record<string, string[]>
}

const FlowValidationContext = createContext<FlowValidationContextValue>({ nodeIssues: {} })

export const FlowValidationProvider = FlowValidationContext.Provider
export const useFlowValidation = () => useContext(FlowValidationContext)
