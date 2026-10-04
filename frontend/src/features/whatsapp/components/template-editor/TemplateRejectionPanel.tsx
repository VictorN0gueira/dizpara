// src/features/whatsapp/components/template-editor/TemplateRejectionPanel.tsx
import { useState } from 'react'
import { translateRejectionReason } from '@/shared/lib/whatsappTemplate/rejection'
import { AppealGuideDialog } from './AppealGuideDialog'

export function TemplateRejectionPanel({
  templateId, templateName, rejectionReason, rejectionRecommendation, appealRequestedAt, onAppealRequested,
}: {
  templateId: string
  templateName: string
  rejectionReason: string | null
  rejectionRecommendation: string | null
  appealRequestedAt: string | null
  onAppealRequested: () => void
}) {
  const [guideOpen, setGuideOpen] = useState(false)
  const { label, hint } = translateRejectionReason(rejectionReason)

  return (
    <div className="rounded-lg border border-red-300/70 bg-red-50 dark:bg-red-950/30 dark:border-red-900/50 px-3 py-2 space-y-1.5">
      <p className="text-[11px] text-red-700 dark:text-red-400">
        <strong>Rejeitado pela Meta: {label}.</strong> {rejectionRecommendation ?? hint}
      </p>
      {appealRequestedAt ? (
        <p className="text-[11px] text-red-600 dark:text-red-500 font-medium">
          Contestação em andamento desde {new Date(appealRequestedAt).toLocaleDateString('pt-BR')} -- acompanhe no WhatsApp Manager.
        </p>
      ) : (
        <button type="button" onClick={() => setGuideOpen(true)} className="text-[11px] font-medium text-red-700 dark:text-red-400 underline">
          Contestar decisão na Meta →
        </button>
      )}
      <AppealGuideDialog open={guideOpen} onClose={() => setGuideOpen(false)} templateId={templateId} templateName={templateName} onAppealRequested={onAppealRequested} />
    </div>
  )
}
