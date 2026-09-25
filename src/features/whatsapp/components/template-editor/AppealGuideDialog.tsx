// src/features/whatsapp/components/template-editor/AppealGuideDialog.tsx
import { useState } from 'react'
import { toast } from 'sonner'
import { Copy, ArrowSquareOut, CircleNotch } from '@phosphor-icons/react'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/shared/ui/dialog'
import { Button } from '@/shared/ui/button'
import { callTemplatesEdge } from '../../lib/templatesEdgeClient'

export function AppealGuideDialog({
  open, onClose, templateId, templateName, onAppealRequested,
}: {
  open: boolean
  onClose: () => void
  templateId: string
  templateName: string
  onAppealRequested: () => void
}) {
  const [confirming, setConfirming] = useState(false)

  function copyName() {
    navigator.clipboard.writeText(templateName)
    toast.success('Nome copiado')
  }

  async function handleConfirm() {
    setConfirming(true)
    try {
      await callTemplatesEdge({ action: 'request_appeal', template_id: templateId })
      toast.success('Contestação registrada -- acompanhe o status no WhatsApp Manager')
      onAppealRequested()
      onClose()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao registrar contestação')
    } finally {
      setConfirming(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) onClose() }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Contestar rejeição na Meta</DialogTitle></DialogHeader>
        <ol className="space-y-3 text-xs">
          <li className="flex items-start gap-2">
            <span className="font-bold text-brand-blue flex-shrink-0">1.</span>
            <span>
              Copie o nome do template: <strong>{templateName}</strong>{' '}
              <button type="button" onClick={copyName} className="inline-flex items-center gap-1 text-brand-blue underline"><Copy size={11} /> copiar</button>
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="font-bold text-brand-blue flex-shrink-0">2.</span>
            <span>
              Abra o WhatsApp Manager, encontre o template pelo nome e clique em "Solicitar revisão", justificando o motivo.{' '}
              <a href="https://business.facebook.com/wa/manage/message-templates/" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-brand-blue underline">
                Abrir <ArrowSquareOut size={11} />
              </a>
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="font-bold text-brand-blue flex-shrink-0">3.</span>
            <span>A resposta da Meta costuma levar 24-48h, sem prazo garantido. Clique em "Já solicitei a revisão" abaixo pra marcar como em andamento aqui no DizPara.</span>
          </li>
        </ol>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={confirming}>Cancelar</Button>
          <Button onClick={handleConfirm} disabled={confirming}>
            {confirming && <CircleNotch size={14} className="animate-spin" />} Já solicitei a revisão
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
