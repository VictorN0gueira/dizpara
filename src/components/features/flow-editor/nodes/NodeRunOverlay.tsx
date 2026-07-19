import { CheckCircle, XCircle } from '@phosphor-icons/react'
import { useFlowRun, type NodeRunStatus } from '../FlowRunContext'

function Badge({ status }: { status: NodeRunStatus }) {
  if (status === 'running') {
    return (
      <div className="absolute -bottom-2.5 -right-2.5 w-5 h-5 rounded-full bg-amber-400 border-2 border-white shadow-sm flex items-center justify-center z-10">
        <div className="w-2.5 h-2.5 border-[2px] border-white border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }
  if (status === 'success') {
    return (
      <div className="absolute -bottom-2.5 -right-2.5 w-5 h-5 rounded-full bg-green-500 border-2 border-white shadow-sm flex items-center justify-center z-10">
        <CheckCircle size={13} weight="fill" className="text-white" />
      </div>
    )
  }
  if (status === 'error') {
    return (
      <div className="absolute -bottom-2.5 -right-2.5 w-5 h-5 rounded-full bg-red-500 border-2 border-white shadow-sm flex items-center justify-center z-10">
        <XCircle size={13} weight="fill" className="text-white" />
      </div>
    )
  }
  if (status === 'skipped') {
    return (
      <div className="absolute -bottom-2.5 -right-2.5 w-5 h-5 rounded-full bg-yellow-400 border-2 border-white shadow-sm flex items-center justify-center z-10">
        <span className="text-[9px] text-white font-bold leading-none">⊘</span>
      </div>
    )
  }
  if (status === 'pending') {
    return (
      <div className="absolute -bottom-2.5 -right-2.5 w-5 h-5 rounded-full bg-blue-400 border-2 border-white shadow-sm flex items-center justify-center z-10">
        <span className="text-[9px] text-white font-bold leading-none">⋯</span>
      </div>
    )
  }
  return (
    <div className="absolute -bottom-2.5 -right-2.5 w-5 h-5 rounded-full bg-slate-400 border-2 border-white shadow-sm flex items-center justify-center z-10">
      <span className="text-[9px] text-white font-bold leading-none">—</span>
    </div>
  )
}

export function NodeRunOverlay({ nodeId }: { nodeId: string }) {
  const { nodeStatuses } = useFlowRun()
  const status = nodeStatuses[nodeId]
  if (!status) return null
  return <Badge status={status} />
}
