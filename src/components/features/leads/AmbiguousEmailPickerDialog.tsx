import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import type { AmbiguousEmailItem } from '@/hooks/useLeadEnrichmentActions'

// Extraído de Leads.tsx (Fase 4.1) — modal "Escolher e-mail (N)" que aparece
// quando o RDAP encontra 2+ e-mails plausíveis pro mesmo domínio. Reusado
// pelo Radar de Oportunidades (mesmo hook useLeadEnrichmentActions alimenta
// a fila nas duas telas).
interface AmbiguousEmailPickerDialogProps {
  queue: AmbiguousEmailItem[]
  onChange: (queue: AmbiguousEmailItem[]) => void
  onApply: () => void
  onClose: () => void
}

export function AmbiguousEmailPickerDialog({ queue, onChange, onApply, onClose }: AmbiguousEmailPickerDialogProps) {
  if (queue.length === 0) return null

  return (
    <Dialog open onOpenChange={v => !v && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Escolher e-mail ({queue.length})</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground -mt-2">
          O RDAP encontrou mais de um e-mail plausível pra estes domínios — escolha o
          certo pra cada lead, ou deixe em branco pra pular.
        </p>
        <div className="max-h-96 overflow-y-auto space-y-3 pr-1">
          {queue.map((item, idx) => (
            <div key={item.lead.id} className="border rounded-xl p-3 space-y-1.5">
              <p className="text-sm font-semibold">{item.lead.name}</p>
              <p className="text-[11px] text-muted-foreground">{item.lead.website}</p>
              <div className="space-y-1">
                {item.candidates.map(c => (
                  <label key={c.address} className="flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="radio"
                      name={`email-pick-${item.lead.id}`}
                      checked={item.chosen === c.address}
                      onChange={() => onChange(queue.map((x, i) => i === idx ? { ...x, chosen: c.address } : x))}
                    />
                    <span className="font-mono">{c.address}</span>
                    <span className="text-muted-foreground/60">({c.role})</span>
                  </label>
                ))}
                <label className="flex items-center gap-2 text-xs cursor-pointer text-muted-foreground">
                  <input
                    type="radio"
                    name={`email-pick-${item.lead.id}`}
                    checked={item.chosen === null}
                    onChange={() => onChange(queue.map((x, i) => i === idx ? { ...x, chosen: null } : x))}
                  />
                  Pular este lead
                </label>
              </div>
            </div>
          ))}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Fechar sem aplicar</Button>
          <Button onClick={onApply}>
            Aplicar {queue.filter(i => i.chosen).length} escolhido{queue.filter(i => i.chosen).length !== 1 ? 's' : ''}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
