// src/features/whatsapp/components/template-editor/TemplateIssuesSummary.tsx
import { Warning } from '@phosphor-icons/react'
import type { TemplateValidationIssue } from '@/shared/lib/whatsappTemplate/validate'

export function TemplateIssuesSummary({ issues }: { issues: TemplateValidationIssue[] }) {
  if (issues.length === 0) return null
  return (
    <div className="rounded-lg border border-amber-300/70 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-900/50 px-3 py-2 space-y-1">
      <p className="text-[11px] font-semibold text-amber-800 dark:text-amber-400 flex items-center gap-1">
        <Warning size={12} /> {issues.length} {issues.length === 1 ? 'pendência' : 'pendências'} antes de enviar
      </p>
      <ul className="text-[11px] text-amber-700 dark:text-amber-400 list-disc list-inside space-y-0.5">
        {issues.map((issue, i) => <li key={i}>{issue.message}</li>)}
      </ul>
    </div>
  )
}
