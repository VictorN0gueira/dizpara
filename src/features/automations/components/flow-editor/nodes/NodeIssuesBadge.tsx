import { Warning } from '@phosphor-icons/react'
import { useFlowValidation } from '../FlowValidationContext'

export function NodeIssuesBadge({ nodeId }: { nodeId: string }) {
  const { nodeIssues } = useFlowValidation()
  const issues = nodeIssues[nodeId]
  if (!issues || issues.length === 0) return null

  return (
    <div
      className="absolute -top-2.5 -right-2.5 w-5 h-5 rounded-full bg-amber-400 border-2 border-white dark:border-slate-900 shadow-sm flex items-center justify-center z-10"
      title={issues.join('; ')}
    >
      <Warning size={11} weight="fill" className="text-white" />
    </div>
  )
}
