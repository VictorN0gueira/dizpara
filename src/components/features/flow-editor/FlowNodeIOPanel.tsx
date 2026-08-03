import { useState } from 'react'
import type { FlowNodeLog } from './types'

type Tab = 'input' | 'output' | 'error'

function JsonView({ value }: { value: unknown }) {
  if (value === undefined || value === null) {
    return <p className="text-[11px] text-slate-400 dark:text-slate-500 italic px-2 py-1.5">Sem dados</p>
  }
  return (
    <pre className="text-[10px] leading-relaxed font-mono bg-slate-900 text-slate-100 rounded-md p-2.5 overflow-x-auto max-h-64 overflow-y-auto whitespace-pre-wrap break-words">
      {JSON.stringify(value, null, 2)}
    </pre>
  )
}

export function FlowNodeIOPanel({ node }: { node: FlowNodeLog }) {
  const hasError = !!node.error
  const [tab, setTab] = useState<Tab>(hasError ? 'error' : 'input')

  const tabs: { id: Tab; label: string; show: boolean }[] = [
    { id: 'input', label: 'Input', show: true },
    { id: 'output', label: 'Output', show: true },
    { id: 'error', label: 'Erro', show: hasError },
  ]

  return (
    <div className="mt-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 overflow-hidden">
      <div className="flex items-center gap-0.5 border-b border-slate-100 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 px-1.5 pt-1">
        {tabs.filter(t => t.show).map(t => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-2.5 py-1 text-[11px] font-medium rounded-t transition-colors ${
              tab === t.id
                ? t.id === 'error'
                  ? 'bg-red-50 text-red-600 border border-b-0 border-red-200 dark:bg-red-950/30 dark:text-red-400 dark:border-red-800'
                  : 'bg-white text-slate-700 border border-b-0 border-slate-200 dark:bg-slate-900 dark:text-slate-200 dark:border-slate-700'
                : 'text-slate-400 hover:text-slate-600 border border-transparent dark:text-slate-500 dark:hover:text-slate-300'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="p-1.5">
        {tab === 'input' && <JsonView value={node.input} />}
        {tab === 'output' && <JsonView value={node.output} />}
        {tab === 'error' && (
          <pre className="text-[11px] text-red-600 bg-red-50 dark:text-red-400 dark:bg-red-950/30 rounded-md p-2.5 whitespace-pre-wrap break-words max-h-48 overflow-y-auto">
            {node.error}
          </pre>
        )}
      </div>
    </div>
  )
}
